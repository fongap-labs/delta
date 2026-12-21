//! HTTP/SSE transport for the headless control plane.
//!
//! This is a transport, not a second authority: every operation delegates to
//! [`CoreControlPlane`], and the SSE feed only relays runtime event frames. The
//! server binds where the caller says (the CLI defaults to loopback) and every
//! request must carry the configured bearer token.

use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

use crate::a2a_protocol::{self, A2aService};
use crate::CoreControlPlane;

const MAX_REQUEST_BODY: usize = 64 * 1024;
const MAX_RETAINED_EVENTS: usize = 512;
const MAX_CONNECTIONS: usize = 32;
const SSE_KEEPALIVE: Duration = Duration::from_secs(15);
/// A2A streams also re-check the task state this often, so a missed terminal frame ends them.
const A2A_POLL: Duration = Duration::from_secs(1);
const ACCEPT_TIMEOUT: Duration = Duration::from_millis(200);

/// Compare two secrets without an early exit on the first differing byte.
///
/// The length is not secret (tokens are generated, not guessed byte by byte),
/// but equal-length values are compared in full.
pub fn secrets_match(expected: &str, provided: &str) -> bool {
    let expected = expected.as_bytes();
    let provided = provided.as_bytes();
    if expected.len() != provided.len() {
        return false;
    }
    let mut difference = 0_u8;
    for (left, right) in expected.iter().zip(provided) {
        difference |= left ^ right;
    }
    difference == 0
}

#[derive(Default)]
struct HubState {
    next_seq: u64,
    events: VecDeque<(u64, Value)>,
    closed: bool,
}

/// Bounded fan-out of runtime event frames to SSE subscribers.
///
/// Each frame gets a monotonically increasing id. Old frames are dropped once
/// the retained window is full, so a subscriber that never reads cannot grow
/// memory without limit; it can still resume from a `Last-Event-ID` that is
/// inside the window.
#[derive(Default)]
pub struct EventHub {
    state: Mutex<HubState>,
    ready: Condvar,
}

impl EventHub {
    pub fn publish(&self, event: Value) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.closed {
            return;
        }
        let seq = state.next_seq;
        state.next_seq += 1;
        state.events.push_back((seq, event));
        while state.events.len() > MAX_RETAINED_EVENTS {
            state.events.pop_front();
        }
        self.ready.notify_all();
    }

    /// End the feed: waiting subscribers return immediately.
    pub fn close(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.closed = true;
        self.ready.notify_all();
    }

    /// The id the next published event will get.
    fn head(&self) -> u64 {
        self.state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .next_seq
    }

    /// Events with an id at or after `next`, waiting up to `timeout` for any.
    fn events_from(&self, next: u64, timeout: Duration) -> (Vec<(u64, Value)>, bool) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let deadline = Instant::now() + timeout;
        loop {
            let available: Vec<(u64, Value)> = state
                .events
                .iter()
                .filter(|(seq, _)| *seq >= next)
                .cloned()
                .collect();
            if !available.is_empty() || state.closed {
                return (available, state.closed);
            }
            let now = Instant::now();
            if now >= deadline {
                return (Vec::new(), false);
            }
            let (guard, _) = self
                .ready
                .wait_timeout(state, deadline - now)
                .unwrap_or_else(PoisonError::into_inner);
            state = guard;
        }
    }
}

/// Blocking SSE body: turns the shared event hub into a byte stream.
struct SseStream {
    hub: Arc<EventHub>,
    shutdown: Arc<AtomicBool>,
    next: u64,
    pending: Vec<u8>,
}

impl SseStream {
    fn new(hub: Arc<EventHub>, shutdown: Arc<AtomicBool>, last_event_id: Option<u64>) -> Self {
        let next = match last_event_id {
            Some(id) => id.saturating_add(1),
            None => hub.head(),
        };
        Self {
            hub,
            shutdown,
            next,
            // An immediate comment gives the client its response headers even
            // before the first runtime event, and reconnects quickly on failure.
            pending: b"retry: 1000\n: connected\n\n".to_vec(),
        }
    }
}

impl Read for SseStream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        loop {
            if !self.pending.is_empty() {
                let count = buffer.len().min(self.pending.len());
                buffer[..count].copy_from_slice(&self.pending[..count]);
                self.pending.drain(..count);
                return Ok(count);
            }
            if self.shutdown.load(Ordering::Relaxed) {
                return Ok(0);
            }
            let (events, closed) = self.hub.events_from(self.next, SSE_KEEPALIVE);
            if events.is_empty() {
                if closed || self.shutdown.load(Ordering::Relaxed) {
                    return Ok(0);
                }
                self.pending.extend_from_slice(b": keep-alive\n\n");
                continue;
            }
            let mut text = String::new();
            for (seq, event) in events {
                self.next = seq + 1;
                text.push_str(&format!("id: {seq}\ndata: {event}\n\n"));
            }
            self.pending.extend_from_slice(text.as_bytes());
        }
    }
}

fn with_ok(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        object.entry("ok").or_insert(json!(true));
    }
    value
}

/// A runtime port that answers with `ok` on success and `error` on failure.
fn authority(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) => with_ok(value),
        Err(error) => json!({"ok": false, "error": error}),
    }
}

/// The one operation dispatcher shared by the TCP and HTTP transports.
///
/// It is a thin transport over [`CoreControlPlane`] ports: no policy or state
/// lives here. Starting a run is the one operation that needs a sink for its
/// events, so it lives in [`control_operation_with_hub`].
pub fn control_operation(plane: &CoreControlPlane, request: &Value) -> Value {
    let text = |name: &str| request.get(name).and_then(Value::as_str);
    match text("op") {
        Some("inbox.list") => {
            let listed = plane.list_inbox(text("session"), text("state"));
            json!({
                "ok": true,
                "items": listed.get("items").cloned().unwrap_or_else(|| json!([])),
            })
        }
        Some("inbox.resolve") => match (text("id"), text("resolution")) {
            (Some(id), Some(resolution)) => plane.resolve_inbox(id, resolution),
            (None, _) => json!({"ok": false, "error": "id is required"}),
            _ => json!({"ok": false, "error": "resolution is required"}),
        },
        Some("sessions.list") => authority(plane.list_sessions(text("workspace"))),
        Some("session.messages") => match text("session") {
            Some(session) => authority(plane.session_messages(session)),
            None => json!({"ok": false, "error": "session is required"}),
        },
        Some("session.rename") => match (text("session"), text("title")) {
            (Some(session), Some(title)) => authority(plane.rename_session(session, title)),
            _ => json!({"ok": false, "error": "session and title are required"}),
        },
        Some("session.flags") => match text("session") {
            Some(session) => authority(plane.set_session_flags(
                session,
                request.get("pinned").and_then(Value::as_bool),
                request.get("archived").and_then(Value::as_bool),
            )),
            None => json!({"ok": false, "error": "session is required"}),
        },
        Some("session.delete") => match text("session") {
            Some(session) => authority(plane.delete_session(session)),
            None => json!({"ok": false, "error": "session is required"}),
        },
        Some("models.settings") => authority(
            plane
                .models()
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .settings(),
        ),
        Some("models.providers") => authority(
            plane
                .models()
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .providers(),
        ),
        Some("models.protocols") => plane
            .models()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .protocols(),
        Some("egress.settings") => authority(plane.egress_settings()),
        Some("skills.list") => match plane.skills().list(text("workspace")) {
            Ok(skills) => json!({"ok": true, "skills": skills}),
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        },
        Some("mcp.list") => with_ok(plane.mcp_list_runtime()),
        Some("automations.list") => match plane
            .automations()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .list()
        {
            Ok(tasks) => json!({"ok": true, "tasks": tasks}),
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        },
        Some("projects.list") => authority(plane.projects().list()),
        Some("session.usage") => match text("session") {
            Some(session) => with_ok(plane.session_usage(session)),
            None => json!({"ok": false, "error": "session is required"}),
        },
        Some("a2aAgents.list") => match plane.a2a_agents().list() {
            Ok(value) => with_ok(value),
            Err(error) => json!({"ok": false, "error": error}),
        },
        Some("a2aAgents.register") => {
            match plane.a2a_agents().register(
                text("id").unwrap_or_default(),
                text("title").unwrap_or_default(),
                text("url").unwrap_or_default(),
                text("token").unwrap_or_default(),
            ) {
                Ok(value) => with_ok(value),
                Err(error) => json!({"ok": false, "error": error}),
            }
        }
        Some("a2aAgents.remove") => match text("id") {
            Some(id) => match plane.a2a_agents().remove(id) {
                Ok(value) => with_ok(value),
                Err(error) => json!({"ok": false, "error": error}),
            },
            None => json!({"ok": false, "error": "id is required"}),
        },
        Some("a2aAgents.setEnabled") => match text("id") {
            Some(id) => {
                let enabled = request
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                match plane.a2a_agents().set_enabled(id, enabled) {
                    Ok(value) => with_ok(value),
                    Err(error) => json!({"ok": false, "error": error}),
                }
            }
            None => json!({"ok": false, "error": "id is required"}),
        },
        Some("runtime.state") => match text("session") {
            Some(session) => plane.runtime_state(session),
            None => json!({"ok": false, "error": "session is required"}),
        },
        Some("runtime.cancel") => match text("session") {
            Some(session) => plane.runtime_cancel(session),
            None => json!({"ok": false, "error": "session is required"}),
        },
        Some("runtime.steer") => match (text("session"), text("text")) {
            (Some(session), Some(message)) => plane.runtime_steer(session, message, None),
            _ => json!({"ok": false, "error": "session and text are required"}),
        },
        Some("runtime.followUp") => match (text("session"), text("text")) {
            (Some(session), Some(message)) => plane.runtime_follow_up(session, message, None),
            _ => json!({"ok": false, "error": "session and text are required"}),
        },
        Some(other) => json!({"ok": false, "error": format!("unknown operation: {other}")}),
        None => json!({"ok": false, "error": "op is required"}),
    }
}

/// The HTTP dispatcher: [`control_operation`] plus `runtime.run`, whose events go to the SSE hub.
pub fn control_operation_with_hub(
    plane: &CoreControlPlane,
    hub: &Arc<EventHub>,
    request: &Value,
) -> Value {
    if request.get("op").and_then(Value::as_str) == Some("runtime.run") {
        return start_run_over_http(plane, hub, request);
    }
    control_operation(plane, request)
}

struct HubSink {
    hub: Arc<EventHub>,
}

impl crate::EventSink for HubSink {
    fn emit(&self, frame: Value) -> Result<(), String> {
        self.hub.publish(frame);
        Ok(())
    }
}

/// Start one prompt turn whose events reach SSE subscribers. The run itself is owned by the
/// Runtime; this is the same `start_runtime` port the desktop and CLI use.
fn start_run_over_http(plane: &CoreControlPlane, hub: &Arc<EventHub>, request: &Value) -> Value {
    let Some(input) = request
        .get("input")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    else {
        return json!({"ok": false, "error": "input is required"});
    };
    let model = match request.get("model").and_then(Value::as_str) {
        Some(model) => model.to_string(),
        None => match plane.default_model_id() {
            Ok(model) => model,
            Err(error) => return json!({"ok": false, "error": error}),
        },
    };
    let session = request
        .get("session")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("headless-{}", uuid::Uuid::new_v4().simple()));
    let workspace = request
        .get("workspace")
        .and_then(Value::as_str)
        .map(str::to_string);
    if let Err(error) = plane.ensure_session(&session, workspace.as_deref(), &model) {
        return json!({"ok": false, "error": error});
    }
    let mut started = plane.start_runtime(
        crate::RuntimeStartRequest {
            session_id: session.clone(),
            model_id: model,
            user_input: input.to_string(),
            workspace,
            attachments: None,
            skill: request
                .get("skill")
                .and_then(Value::as_str)
                .map(str::to_string),
            mode: request
                .get("mode")
                .and_then(Value::as_str)
                .map(str::to_string),
            max_iterations: request
                .get("maxIterations")
                .and_then(Value::as_u64)
                .map(|value| value as usize),
            max_retries: request
                .get("maxRetries")
                .and_then(Value::as_u64)
                .map(|value| value as u32),
            source: Some(json!({"transport": "http"})),
            // A delegate run may reopen an agent session at a point it returned earlier.
            resume: request
                .get("resume")
                .and_then(|value| serde_json::from_value(value.clone()).ok()),
        },
        Arc::new(HubSink { hub: hub.clone() }),
    );
    if let Some(object) = started.as_object_mut() {
        object.insert("session".to_string(), json!(session));
    }
    started
}

/// A loopback-first HTTP/SSE front over [`CoreControlPlane`].
pub struct HeadlessHttpServer {
    address: SocketAddr,
    shutdown: Arc<AtomicBool>,
    hub: Arc<EventHub>,
    server: Arc<Server>,
    join: Option<JoinHandle<()>>,
}

impl HeadlessHttpServer {
    pub fn start(
        plane: Arc<CoreControlPlane>,
        hub: Arc<EventHub>,
        address: &str,
        token: String,
    ) -> Result<Self, String> {
        if token.is_empty() {
            return Err("HTTP control requires a non-empty bearer token".to_string());
        }
        let server = Arc::new(
            Server::http(address)
                .map_err(|error| format!("could not bind HTTP control {address}: {error}"))?,
        );
        let address = server
            .server_addr()
            .to_ip()
            .ok_or_else(|| "HTTP control must listen on a TCP address".to_string())?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let token = Arc::new(token);
        let active = Arc::new(AtomicUsize::new(0));
        let a2a = Arc::new(
            A2aService::open(plane.clone(), {
                let hub = hub.clone();
                Arc::new(move |frame: Value| hub.publish(frame))
            })
            .map_err(|error| format!("A2A service: {error}"))?,
        );
        let join = {
            let server = server.clone();
            let hub = hub.clone();
            let shutdown = shutdown.clone();
            let active = active.clone();
            thread::Builder::new()
                .name("delta-headless-http".to_string())
                .spawn(move || {
                    while !shutdown.load(Ordering::Relaxed) {
                        match server.recv_timeout(ACCEPT_TIMEOUT) {
                            Ok(Some(request)) => {
                                if active.fetch_add(1, Ordering::Relaxed) >= MAX_CONNECTIONS {
                                    active.fetch_sub(1, Ordering::Relaxed);
                                    respond_json(
                                        request,
                                        503,
                                        json!({"ok": false, "error": "too many connections"}),
                                    );
                                    continue;
                                }
                                let plane = plane.clone();
                                let hub = hub.clone();
                                let a2a = a2a.clone();
                                let token = token.clone();
                                let shutdown = shutdown.clone();
                                let request_active = active.clone();
                                let spawned = thread::Builder::new()
                                    .name("delta-headless-http-request".to_string())
                                    .spawn(move || {
                                        handle_request(
                                            request, &plane, &hub, &a2a, &token, &shutdown, address,
                                        );
                                        request_active.fetch_sub(1, Ordering::Relaxed);
                                    });
                                if spawned.is_err() {
                                    // The request was dropped with the failed thread; free its slot.
                                    active.fetch_sub(1, Ordering::Relaxed);
                                }
                            }
                            Ok(None) => {}
                            Err(_) => break,
                        }
                    }
                })
                .map_err(|error| format!("could not start HTTP control thread: {error}"))?
        };
        Ok(Self {
            address,
            shutdown,
            hub,
            server,
            join: Some(join),
        })
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }
}

impl Drop for HeadlessHttpServer {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        // Closing the hub ends SSE bodies at once instead of waiting out their keep-alive.
        self.hub.close();
        self.server.unblock();
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn handle_request(
    mut request: Request,
    plane: &CoreControlPlane,
    hub: &Arc<EventHub>,
    a2a: &Arc<A2aService>,
    token: &str,
    shutdown: &Arc<AtomicBool>,
    address: SocketAddr,
) {
    let method = request.method().clone();
    // A loopback service must not answer a name it was not reached by; that is the
    // DNS-rebinding case. Remote binds still require a Host, but any name is theirs.
    if !host_is_allowed(&request, address) {
        respond_json(
            request,
            400,
            json!({"ok": false, "error": "unexpected Host header"}),
        );
        return;
    }
    if matches!(
        method,
        Method::Get | Method::Head | Method::Delete | Method::Options
    ) && request.body_length().unwrap_or(0) > 0
    {
        respond_json(
            request,
            400,
            json!({"ok": false, "error": "this method takes no body"}),
        );
        return;
    }
    let url = format!("http://localhost{}", request.url());
    let parsed = match url::Url::parse(&url) {
        Ok(parsed) => parsed,
        Err(_) => {
            respond_json(
                request,
                400,
                json!({"ok": false, "error": "invalid request URL"}),
            );
            return;
        }
    };
    let path = parsed.path().to_string();
    // The Agent Card is the public discovery document; every other path needs the token.
    if path != a2a_protocol::AGENT_CARD_PATH && !is_authorized(&request, token) {
        let body = br#"{"ok":false,"error":"unauthorized"}"#.to_vec();
        let length = body.len();
        let mut headers = json_headers();
        headers.push(header("WWW-Authenticate", "Bearer"));
        let response = Response::new(
            StatusCode(401),
            headers,
            io::Cursor::new(body),
            Some(length),
            None,
        );
        let _ = request.respond(response);
        return;
    }
    match (&method, path.as_str()) {
        (Method::Get, a2a_protocol::AGENT_CARD_PATH) => {
            let host = host_header(&request).unwrap_or_else(|| address.to_string());
            let url = format!("http://{host}{}", a2a_protocol::RPC_PATH);
            let card = a2a.agent_card_for(&url, false);
            respond_json(
                request,
                200,
                serde_json::to_value(card).unwrap_or(Value::Null),
            );
        }
        (Method::Post, a2a_protocol::RPC_PATH) => {
            let version = header_value(&request, "a2a-version");
            if let Err(error) = a2a_protocol::check_version(version.as_deref()) {
                respond_json(request, 200, a2a_protocol::error_value(error));
                return;
            }
            match read_json_body(&mut request) {
                Ok(body) => match a2a_protocol::parse_request(body) {
                    Ok(call) => match call.method.as_str() {
                        a2a_protocol::METHOD_SEND_STREAMING_MESSAGE => {
                            // Subscribe before the run starts so no event is missed.
                            let from = hub.head();
                            match a2a.start_task(call.params.as_ref()) {
                                Ok((task, _context)) => respond_a2a_stream(
                                    request, hub, shutdown, a2a, task, call.id, from,
                                ),
                                Err(error) => {
                                    respond_json(request, 200, a2a_protocol::error_value(error))
                                }
                            }
                        }
                        a2a_protocol::METHOD_SUBSCRIBE_TO_TASK => {
                            let id = call
                                .params
                                .as_ref()
                                .and_then(|params| params.get("id"))
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string();
                            match a2a.task(&id) {
                                Ok(Some(task)) => respond_a2a_stream(
                                    request,
                                    hub,
                                    shutdown,
                                    a2a,
                                    task,
                                    call.id,
                                    hub.head(),
                                ),
                                Ok(None) => respond_json(
                                    request,
                                    200,
                                    a2a_protocol::error_value(a2a::A2AError::task_not_found(&id)),
                                ),
                                Err(error) => {
                                    respond_json(request, 200, a2a_protocol::error_value(error))
                                }
                            }
                        }
                        _ => {
                            let response = a2a.handle(&call);
                            respond_json(request, 200, a2a_protocol::response_value(&response));
                        }
                    },
                    Err(error) => respond_json(request, 200, a2a_protocol::error_value(error)),
                },
                Err(error) => respond_json(
                    request,
                    200,
                    a2a_protocol::error_value(a2a::A2AError::parse_error(error)),
                ),
            }
        }
        (Method::Get, "/healthz") => respond_json(
            request,
            200,
            json!({
                "ok": true,
                "service": "delta-headless",
                "version": env!("CARGO_PKG_VERSION"),
            }),
        ),
        (Method::Get, "/events") => {
            let last_event_id = request
                .headers()
                .iter()
                .find(|item| {
                    item.field
                        .as_str()
                        .as_str()
                        .eq_ignore_ascii_case("last-event-id")
                })
                .and_then(|item| item.value.as_str().trim().parse::<u64>().ok());
            respond_sse(request, hub, shutdown, last_event_id);
        }
        (Method::Get, "/inbox") => {
            let session = query_value(&parsed, "session");
            let state = query_value(&parsed, "state");
            let response = control_operation(
                plane,
                &json!({"op": "inbox.list", "session": session, "state": state}),
            );
            respond_json(request, 200, response);
        }
        (Method::Post, "/control") => match read_json_body(&mut request) {
            Ok(body) => {
                let response = control_operation_with_hub(plane, hub, &body);
                respond_json(request, 200, response);
            }
            Err(error) => respond_json(request, 400, json!({"ok": false, "error": error})),
        },
        (Method::Post, path) if path.starts_with("/inbox/") && path.ends_with("/resolve") => {
            let id = &path["/inbox/".len()..path.len() - "/resolve".len()];
            match read_json_body(&mut request) {
                Ok(body) => {
                    let resolution = body.get("resolution").and_then(Value::as_str);
                    let response = match resolution {
                        Some(resolution) => control_operation(
                            plane,
                            &json!({"op": "inbox.resolve", "id": id, "resolution": resolution}),
                        ),
                        None => json!({"ok": false, "error": "resolution is required"}),
                    };
                    respond_json(request, 200, response);
                }
                Err(error) => respond_json(request, 400, json!({"ok": false, "error": error})),
            }
        }
        _ => respond_json(request, 404, json!({"ok": false, "error": "not found"})),
    }
}

fn respond_sse(
    request: Request,
    hub: &Arc<EventHub>,
    shutdown: &Arc<AtomicBool>,
    last_event_id: Option<u64>,
) {
    let mut stream = SseStream::new(hub.clone(), shutdown.clone(), last_event_id);
    // tiny_http's response writer is buffered, which would hold small SSE frames
    // back until the buffer fills. Take the raw writer instead and flush per frame.
    let mut writer = request.into_writer();
    if writer
        .write_all(
            b"HTTP/1.1 200 OK\r\n\
              Content-Type: text/event-stream\r\n\
              Cache-Control: no-cache\r\n\
              Connection: close\r\n\
              X-Content-Type-Options: nosniff\r\n\
              X-Accel-Buffering: no\r\n\r\n",
        )
        .and_then(|()| writer.flush())
        .is_err()
    {
        return;
    }
    let mut buffer = [0_u8; 8192];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if writer
                    .write_all(&buffer[..count])
                    .and_then(|()| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let _ = writer.flush();
}

/// Stream one A2A task as Server-Sent Events of JSON-RPC responses.
///
/// The first event is always the current Task (A2A requires it for
/// `SubscribeToTask`), then every Runtime frame of that session is converted to
/// a `StreamResponse` until the task reaches a terminal state.
#[allow(clippy::too_many_arguments)]
fn respond_a2a_stream(
    request: Request,
    hub: &Arc<EventHub>,
    shutdown: &Arc<AtomicBool>,
    a2a: &Arc<A2aService>,
    task: a2a::Task,
    request_id: a2a::JsonRpcId,
    from: u64,
) {
    let mut writer = request.into_writer();
    if writer
        .write_all(
            b"HTTP/1.1 200 OK\r\n\
              Content-Type: text/event-stream\r\n\
              Cache-Control: no-cache\r\n\
              Transfer-Encoding: chunked\r\n\
              Connection: close\r\n\
              X-Content-Type-Options: nosniff\r\n\
              X-Accel-Buffering: no\r\n\r\n",
        )
        .and_then(|()| writer.flush())
        .is_ok()
    {
        stream_task_body(&mut *writer, hub, shutdown, a2a, task, request_id, from);
    }
    // Chunked framing gives the client a clean end of body even if the socket is kept alive.
    let _ = writer.write_all(b"0\r\n\r\n").and_then(|()| writer.flush());
}

fn stream_task_body(
    writer: &mut dyn Write,
    hub: &Arc<EventHub>,
    shutdown: &Arc<AtomicBool>,
    a2a: &Arc<A2aService>,
    task: a2a::Task,
    request_id: a2a::JsonRpcId,
    from: u64,
) {
    let task_id = task.id.clone();
    // The A2A context id is the Delta session id.
    let session = task.context_id.clone();
    let terminal = |state: a2a::TaskState| {
        matches!(
            state,
            a2a::TaskState::Completed
                | a2a::TaskState::Failed
                | a2a::TaskState::Canceled
                | a2a::TaskState::Rejected
        )
    };
    let write_block = |writer: &mut dyn Write, text: &str| -> std::io::Result<()> {
        write!(writer, "{:x}\r\n{text}\r\n", text.len())?;
        writer.flush()
    };
    let initial = json!({
        "jsonrpc": "2.0",
        "id": request_id.clone(),
        "result": {"task": task.clone()},
    });
    if write_block(writer, &format!("data: {initial}\n\n")).is_err() {
        return;
    }
    if terminal(task.status.state) {
        return;
    }
    let mut next = from;
    // A run may finish between the task read and the subscription; do not wait
    // for an event that already happened.
    if let Ok(Some(current)) = a2a.task(&task_id) {
        if terminal(current.status.state.clone()) {
            let final_frame = json!({
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {"statusUpdate": {
                    "taskId": task_id, "contextId": session,
                    "status": {"state": current.status.state},
                }},
            });
            let _ = write_block(writer, &format!("data: {final_frame}\n\n"));
            return;
        }
    }
    loop {
        if shutdown.load(Ordering::Relaxed) {
            break;
        }
        let (events, closed) = hub.events_from(next, A2A_POLL);
        if events.is_empty() {
            if closed {
                break;
            }
            // A run may end without a frame this stream could map; the task is
            // the authority, so re-read it before waiting again.
            if let Ok(Some(current)) = a2a.task(&task_id) {
                let state = current.status.state;
                if terminal(state.clone()) {
                    let frame = json!({
                        "jsonrpc": "2.0", "id": request_id.clone(),
                        "result": {"statusUpdate": {
                            "taskId": task_id.clone(), "contextId": session.clone(),
                            "status": {"state": state},
                        }},
                    });
                    let _ = write_block(writer, &format!("data: {frame}\n\n"));
                    break;
                }
            }
            if write_block(writer, ": keep-alive\n\n").is_err() {
                break;
            }
            continue;
        }
        let mut finished = false;
        for (seq, event) in events {
            next = seq + 1;
            if event.get("sessionId").and_then(Value::as_str) != Some(session.as_str()) {
                continue;
            }
            let Some((response, is_terminal)) =
                a2a_protocol::stream_event(&event, &task_id, &session)
            else {
                continue;
            };
            if is_terminal {
                // The final task snapshot carries the registered artifacts, which have no
                // stream event of their own; it must arrive before the terminal status.
                if let Ok(Some(current)) = a2a.task(&task_id) {
                    let snapshot = json!({
                        "jsonrpc": "2.0", "id": request_id.clone(),
                        "result": {"task": current},
                    });
                    if write_block(writer, &format!("data: {snapshot}\n\n")).is_err() {
                        return;
                    }
                }
            }
            let frame = json!({"jsonrpc": "2.0", "id": request_id.clone(), "result": response});
            if write_block(writer, &format!("id: {seq}\ndata: {frame}\n\n")).is_err() {
                return;
            }
            if is_terminal {
                finished = true;
                break;
            }
        }
        if finished {
            break;
        }
    }
}

fn query_value(url: &url::Url, key: &str) -> Option<String> {
    url.query_pairs()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.into_owned())
}

fn is_authorized(request: &Request, token: &str) -> bool {
    let provided = request
        .headers()
        .iter()
        .find(|item| {
            item.field
                .as_str()
                .as_str()
                .eq_ignore_ascii_case("authorization")
        })
        .and_then(|item| {
            let value = item.value.as_str();
            let (scheme, token) = value.split_once(' ')?;
            scheme.eq_ignore_ascii_case("bearer").then_some(token)
        });
    provided.is_some_and(|provided| secrets_match(token, provided))
}

fn read_json_body(request: &mut Request) -> Result<Value, String> {
    let mut text = String::new();
    request
        .as_reader()
        .take(MAX_REQUEST_BODY as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|error| format!("could not read the request body: {error}"))?;
    if text.len() > MAX_REQUEST_BODY {
        return Err("request body is too large".to_string());
    }
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(&text).map_err(|_| "invalid JSON body".to_string())
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("static header")
}

/// Headers every JSON answer carries: no sniffing, no caching, no referrer.
fn json_headers() -> Vec<Header> {
    vec![
        header("Content-Type", "application/json"),
        header("X-Content-Type-Options", "nosniff"),
        header("Cache-Control", "no-store"),
        header("Referrer-Policy", "no-referrer"),
    ]
}

fn header_value(request: &Request, name: &str) -> Option<String> {
    request
        .headers()
        .iter()
        .find(|item| item.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|item| item.value.as_str().to_string())
}

fn host_header(request: &Request) -> Option<String> {
    header_value(request, "host")
}

/// The host part of a `Host` value, without an optional port or IPv6 brackets.
fn host_name(host: &str) -> &str {
    let host = host.trim();
    if let Some(rest) = host.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    host.split(':').next().unwrap_or(host)
}

/// A loopback bind only answers loopback names. A remote bind requires a Host
/// but cannot know every name it will be reached by.
fn host_is_allowed(request: &Request, address: SocketAddr) -> bool {
    let Some(host) = host_header(request) else {
        return false;
    };
    let name = host_name(&host).to_ascii_lowercase();
    if name.is_empty() {
        return false;
    }
    if !address.ip().is_loopback() {
        return true;
    }
    matches!(name.as_str(), "localhost" | "127.0.0.1" | "::1") || name == address.ip().to_string()
}

fn respond_json(request: Request, status: u16, value: Value) {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
    let length = body.len();
    let response = Response::new(
        StatusCode(status),
        json_headers(),
        io::Cursor::new(body),
        Some(length),
        None,
    );
    let _ = request.respond(response);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, Write};
    use std::net::TcpStream;

    fn start() -> (HeadlessHttpServer, Arc<EventHub>, tempfile::TempDir) {
        let temp = tempfile::tempdir().unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane, hub.clone(), "127.0.0.1:0", "secret".to_string())
                .unwrap();
        (server, hub, temp)
    }

    fn raw_exchange(server: &HeadlessHttpServer, request: &str) -> (u16, String, String) {
        let mut stream = TcpStream::connect(server.address()).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        stream.flush().unwrap();

        let mut reader = std::io::BufReader::new(stream);
        let mut status = String::new();
        reader.read_line(&mut status).unwrap();
        let code = status
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let mut headers = String::new();
        let mut content_length = None;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" || line.is_empty() {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                content_length = value.trim().parse::<usize>().ok();
            }
            headers.push_str(&line.to_ascii_lowercase());
        }
        let mut text = String::new();
        match content_length {
            Some(length) => {
                let mut bytes = vec![0_u8; length];
                reader.read_exact(&mut bytes).unwrap();
                text = String::from_utf8_lossy(&bytes).into_owned();
            }
            None => {
                reader.read_to_string(&mut text).unwrap();
            }
        }
        (code, headers, text)
    }

    fn http_request(
        server: &HeadlessHttpServer,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<&str>,
    ) -> (u16, Value) {
        let mut request =
            format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n");
        if let Some(token) = token {
            request.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        if let Some(body) = body {
            request.push_str("Content-Type: application/json\r\n");
            request.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        request.push_str("\r\n");
        request.push_str(body.unwrap_or_default());
        let (code, _headers, text) = raw_exchange(server, &request);
        let value = if text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).unwrap()
        };
        (code, value)
    }

    #[test]
    fn a_foreign_host_header_is_refused() {
        let (server, _, _temp) = start();
        let (code, _, _) = raw_exchange(
            &server,
            "GET /healthz HTTP/1.1\r\nHost: evil.example\r\nAuthorization: Bearer secret\r\nConnection: close\r\n\r\n",
        );
        assert_eq!(code, 400);
    }

    #[test]
    fn a_get_with_a_body_is_refused() {
        let (server, _, _temp) = start();
        let (code, _, _) = raw_exchange(
            &server,
            "GET /healthz HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc",
        );
        assert_eq!(code, 400);
    }

    #[test]
    fn json_answers_carry_security_headers() {
        let (server, _, _temp) = start();
        let (code, headers, _) = raw_exchange(
            &server,
            "GET /healthz HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nConnection: close\r\n\r\n",
        );
        assert_eq!(code, 200);
        assert!(
            headers.contains("x-content-type-options: nosniff"),
            "{headers}"
        );
        assert!(headers.contains("cache-control: no-store"), "{headers}");
        assert!(
            headers.contains("referrer-policy: no-referrer"),
            "{headers}"
        );
    }

    fn http_get(server: &HeadlessHttpServer, path: &str, token: Option<&str>) -> (u16, Value) {
        http_request(server, "GET", path, token, None)
    }

    #[test]
    fn bearer_token_guards_every_endpoint() {
        let (server, _, _temp) = start();
        assert_eq!(http_get(&server, "/healthz", None).0, 401);
        assert_eq!(http_get(&server, "/healthz", Some("wrong")).0, 401);
        let (status, body) = http_get(&server, "/healthz", Some("secret"));
        assert_eq!(status, 200);
        assert_eq!(body["ok"], true);
        assert_eq!(body["service"], "delta-headless");
    }

    #[test]
    fn inbox_operations_go_through_the_core_control_plane() {
        let (server, _, _temp) = start();
        let (status, body) = http_get(&server, "/inbox?state=pending", Some("secret"));
        assert_eq!(status, 200);
        assert_eq!(body["ok"], true);
        assert!(body["items"].as_array().unwrap().is_empty());

        let (status, body) = http_request(
            &server,
            "POST",
            "/inbox/missing/resolve",
            Some("secret"),
            Some(r#"{"resolution":"allow"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], false);
        assert!(body["error"].as_str().unwrap().contains("not found"));
    }

    #[test]
    fn control_operations_reach_runtime_ports() {
        let (server, _, _temp) = start();
        let post =
            |body: &str| http_request(&server, "POST", "/control", Some("secret"), Some(body));

        let (status, body) = post(r#"{"op":"sessions.list"}"#);
        assert_eq!(status, 200);
        assert_eq!(body["ok"], true, "{body}");
        assert!(body["sessions"].is_array(), "{body}");

        for op in ["models.settings", "egress.settings"] {
            let (_, body) = post(&format!(r#"{{"op":"{op}"}}"#));
            assert_eq!(body["ok"], true, "{op}: {body}");
        }
        // Provider rows and protocols keep the array shape the desktop transport expects.
        let (_, body) = post(r#"{"op":"models.providers"}"#);
        assert!(body.is_array(), "{body}");
        let (_, body) = post(r#"{"op":"models.protocols"}"#);
        assert!(body.is_array(), "{body}");
        let (_, body) = post(r#"{"op":"skills.list"}"#);
        assert!(body["skills"].is_array(), "{body}");
        let (_, body) = post(r#"{"op":"mcp.list"}"#);
        assert!(body["servers"].is_array(), "{body}");
        let (_, body) = post(r#"{"op":"automations.list"}"#);
        assert!(body["tasks"].is_array(), "{body}");
        let (_, body) = post(r#"{"op":"projects.list"}"#);
        assert!(body["projects"].is_array(), "{body}");

        let (_, body) = post(r#"{"op":"runtime.state","session":"missing"}"#);
        assert_eq!(body["ok"], true, "{body}");
        assert_eq!(body["active"], false);

        let (_, body) = post(r#"{"op":"runtime.cancel","session":"missing"}"#);
        assert_eq!(body["ok"], false, "{body}");

        let (_, body) = post(r#"{"op":"session.messages"}"#);
        assert_eq!(body["ok"], false, "{body}");

        let (_, body) = post(r#"{"op":"nope"}"#);
        assert_eq!(body["ok"], false, "{body}");
        assert!(body["error"]
            .as_str()
            .unwrap()
            .contains("unknown operation"));

        let (status, _) = post("not json");
        assert_eq!(status, 400);
    }

    #[test]
    fn the_agent_card_is_public_and_the_rpc_needs_the_token() {
        let (server, _, _temp) = start();
        let (code, _, text) = raw_exchange(
            &server,
            "GET /.well-known/agent-card.json HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        );
        assert_eq!(code, 200);
        let card: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(card["name"], "Delta");
        assert_eq!(card["supportedInterfaces"][0]["protocolBinding"], "JSONRPC");
        assert_eq!(card["supportedInterfaces"][0]["protocolVersion"], "1.0");
        assert!(card["securitySchemes"]["bearer"].is_object(), "{card}");

        let (code, _, _) = raw_exchange(
            &server,
            "POST /a2a HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        );
        assert_eq!(code, 401);
    }

    #[test]
    fn an_incompatible_a2a_version_is_refused_with_the_protocol_error() {
        let (server, _, _temp) = start();
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"GetTask","params":{"id":"x"}}"#;
        let request = format!(
            "POST /a2a HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nA2A-Version: 2.0\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let (code, _, text) = raw_exchange(&server, &request);
        assert_eq!(code, 200);
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["error"]["code"], -32009, "{value}");
    }

    #[test]
    fn a_message_starts_a_task_and_get_task_follows_it() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("the answer")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();
        let rpc = |body: &Value| {
            let text = body.to_string();
            http_request(&server, "POST", "/a2a", Some("secret"), Some(text.as_str())).1
        };

        let message = a2a::Message::new(a2a::Role::User, vec![a2a::Part::text("hello")]);
        let params = a2a::SendMessageRequest {
            message,
            configuration: None,
            metadata: None,
            tenant: None,
        };
        let sent = rpc(&json!({
            "jsonrpc": "2.0", "id": 7, "method": "SendMessage",
            "params": serde_json::to_value(params).unwrap(),
        }));
        assert_eq!(sent["jsonrpc"], "2.0", "{sent}");
        assert_eq!(sent["id"], 7, "{sent}");
        let task_id = sent["result"]["task"]["id"]
            .as_str()
            .expect("task id")
            .to_string();
        let context = sent["result"]["task"]["contextId"]
            .as_str()
            .expect("context id")
            .to_string();
        assert!(
            sent["result"]["task"]["status"]["state"]
                .as_str()
                .unwrap()
                .starts_with("TASK_STATE_"),
            "{sent}"
        );

        wait_until(
            || plane.runtime_state(&context)["active"] == false,
            "the A2A task run to finish",
        );
        let got = rpc(
            &json!({"jsonrpc": "2.0", "id": 8, "method": "GetTask", "params": {"id": task_id}}),
        );
        assert_eq!(
            got["result"]["status"]["state"], "TASK_STATE_COMPLETED",
            "{got}"
        );
        assert!(
            got["result"]["status"]["message"]["parts"][0]["text"]
                .as_str()
                .unwrap()
                .contains("the answer"),
            "{got}"
        );

        let missing =
            rpc(&json!({"jsonrpc": "2.0", "id": 9, "method": "GetTask", "params": {"id": "nope"}}));
        assert_eq!(missing["error"]["code"], -32001, "{missing}");

        let listed = rpc(&json!({"jsonrpc": "2.0", "id": 11, "method": "ListTasks", "params": {}}));
        assert!(
            listed["result"]["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|task| task["id"] == task_id),
            "{listed}"
        );
        let filtered = rpc(
            &json!({"jsonrpc": "2.0", "id": 12, "method": "ListTasks", "params": {"contextId": "no-such-context"}}),
        );
        assert_eq!(filtered["result"]["tasks"], json!([]), "{filtered}");

        let cancel = rpc(
            &json!({"jsonrpc": "2.0", "id": 10, "method": "CancelTask", "params": {"id": task_id}}),
        );
        assert_eq!(cancel["error"]["code"], -32002, "{cancel}");
    }

    fn sse_values(text: &str) -> Vec<Value> {
        text.lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str(data).ok())
            .collect()
    }

    #[test]
    fn a_streaming_message_emits_a2a_events_and_subscribe_replays_the_task() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("the answer")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();

        let message = a2a::Message::new(a2a::Role::User, vec![a2a::Part::text("hello")]);
        let params = a2a::SendMessageRequest {
            message,
            configuration: None,
            metadata: None,
            tenant: None,
        };
        let payload = json!({
            "jsonrpc": "2.0", "id": 21, "method": "SendStreamingMessage",
            "params": serde_json::to_value(params).unwrap(),
        })
        .to_string();
        let request = format!(
            "POST /a2a HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
        let (code, _, text) = raw_exchange(&server, &request);
        assert_eq!(code, 200);
        let frames = sse_values(&text);
        let task_id = frames
            .iter()
            .find_map(|frame| frame["result"]["task"]["id"].as_str())
            .expect("the initial task event")
            .to_string();
        assert!(
            frames.iter().any(
                |frame| frame["result"]["artifactUpdate"]["artifact"]["parts"][0]["text"]
                    == "the answer"
            ),
            "{frames:?}"
        );
        assert!(
            frames
                .iter()
                .any(|frame| frame["result"]["statusUpdate"]["status"]["state"]
                    == "TASK_STATE_COMPLETED"),
            "{frames:?}"
        );

        // Subscribing to a finished task replays the task once and closes.
        let payload = format!(
            r#"{{"jsonrpc":"2.0","id":22,"method":"SubscribeToTask","params":{{"id":"{task_id}"}}}}"#
        );
        let request = format!(
            "POST /a2a HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
        let (code, _, text) = raw_exchange(&server, &request);
        assert_eq!(code, 200);
        let frames = sse_values(&text);
        assert!(!frames.is_empty(), "{frames:?}");
        // The first event is always the task; the stream then ends on a terminal state.
        assert_eq!(frames[0]["result"]["task"]["id"], task_id);
        let last = frames.last().unwrap();
        let state = last["result"]["statusUpdate"]["status"]["state"]
            .as_str()
            .or_else(|| last["result"]["task"]["status"]["state"].as_str());
        assert_eq!(state, Some("TASK_STATE_COMPLETED"), "{frames:?}");
    }

    #[test]
    fn the_a2a_client_round_trips_against_this_server() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("the answer")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();
        let client = crate::a2a_protocol::A2aClient::new(
            &format!("http://{}", server.address()),
            "secret",
            None,
        )
        .unwrap();

        let card = client.fetch_agent_card().unwrap();
        assert_eq!(card.name, "Delta");
        let message = a2a::Message::new(a2a::Role::User, vec![a2a::Part::text("hello")]);
        let task = client.send_message(message).unwrap();
        assert!(!task.id.is_empty());
        wait_until(
            || plane.runtime_state(&task.context_id)["active"] == false,
            "the client task to finish",
        );
        let finished = client.get_task(&task.id).unwrap();
        assert_eq!(finished.status.state, a2a::TaskState::Completed);
        // A finished task replays once on subscribe and then ends.
        let mut frames = Vec::new();
        client
            .subscribe(&task.id, |value| {
                frames.push(value);
                true
            })
            .unwrap();
        assert!(!frames.is_empty(), "the subscription returned nothing");
        // Cancel is refused once the task is done.
        assert!(client.cancel_task(&task.id).is_err());
    }

    struct AllowAll;

    impl crate::agent_delegate::DelegateApproval for AllowAll {
        fn decide(
            &mut self,
            _request: &crate::agent_adapter::AgentApprovalRequest,
        ) -> Result<crate::agent_adapter::AgentApprovalDecision, String> {
            Ok(crate::agent_adapter::AgentApprovalDecision::AllowOnce)
        }
    }

    #[test]
    fn a_delegate_turn_runs_through_the_a2a_client() {
        use crate::agent_adapter::{
            AgentAdapterRegistry, AgentBudget, AgentCapabilities, AgentDescriptor, AgentProtocol,
            AgentStartRequest,
        };
        use crate::agent_delegate::{DelegateRunner, DelegateState};
        use crate::agent_orchestrator::AgentOrchestrator;
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("the answer")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server = HeadlessHttpServer::start(plane, hub, "127.0.0.1:0", "secret".into()).unwrap();

        let client = crate::a2a_protocol::A2aClient::new(
            &format!("http://{}", server.address()),
            "secret",
            None,
        )
        .unwrap();
        let descriptor = AgentDescriptor {
            id: "a2a-local".to_string(),
            title: "Local A2A agent".to_string(),
            version: "0.1.0".to_string(),
            protocols: vec![AgentProtocol::A2a],
            capabilities: AgentCapabilities {
                streaming: true,
                cancel: true,
                approvals: false,
                tools: false,
                budget: true,
                resume: false,
            },
        };
        let mut registry = AgentAdapterRegistry::default();
        registry
            .register(Arc::new(crate::a2a_protocol::A2aAgentAdapter::new(
                descriptor, client,
            )))
            .unwrap();
        let orchestrator = AgentOrchestrator::new(registry);
        let request = AgentStartRequest {
            session_id: "delegate-a2a".to_string(),
            workspace: None,
            prompt: "hello".to_string(),
            model: None,
            budget: AgentBudget::default(),
            resume: None,
            context: Value::Null,
        };
        let mut runner =
            DelegateRunner::start(&orchestrator, AgentCapabilities::default(), request).unwrap();
        let outcome = runner.run(&mut AllowAll, Duration::from_secs(60)).unwrap();
        assert_eq!(outcome.state, DelegateState::Completed, "{outcome:?}");
        assert!(
            outcome.final_text.contains("the answer"),
            "{}",
            outcome.final_text
        );
    }

    #[test]
    fn a_follow_up_message_continues_the_same_a2a_task() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![
            RetryReply::Complete("first answer"),
            RetryReply::Complete("second answer"),
        ]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();

        let rpc = |body: &Value| {
            let text = body.to_string();
            http_request(&server, "POST", "/a2a", Some("secret"), Some(text.as_str())).1
        };
        let send = |text: &str, task: Option<&str>| {
            let message = a2a::Message {
                message_id: format!("m-{text}"),
                context_id: None,
                task_id: task.map(str::to_string),
                role: a2a::Role::User,
                parts: vec![a2a::Part::text(text)],
                metadata: None,
                extensions: None,
                reference_task_ids: None,
            };
            let params = a2a::SendMessageRequest {
                message,
                configuration: None,
                metadata: None,
                tenant: None,
            };
            rpc(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "SendMessage",
                "params": serde_json::to_value(params).unwrap(),
            }))
        };

        let first = send("hello", None);
        let task_id = first["result"]["task"]["id"].as_str().unwrap().to_string();
        let context = first["result"]["task"]["contextId"]
            .as_str()
            .unwrap()
            .to_string();
        wait_until(|| !provider.bodies().is_empty(), "the first model request");
        wait_until(
            || plane.runtime_state(&context)["active"] == false,
            "the first turn",
        );

        let second = send("again", Some(&task_id));
        assert_eq!(second["result"]["task"]["id"], task_id, "{second}");
        wait_until(|| provider.bodies().len() >= 2, "the second model request");
        wait_until(
            || plane.runtime_state(&context)["active"] == false,
            "the second turn",
        );
        let got = rpc(
            &json!({"jsonrpc": "2.0", "id": 2, "method": "GetTask", "params": {"id": task_id}}),
        );
        assert_eq!(
            got["result"]["status"]["state"], "TASK_STATE_COMPLETED",
            "{got}"
        );
        assert!(
            got["result"]["status"]["message"]["parts"][0]["text"]
                .as_str()
                .unwrap()
                .contains("second answer"),
            "{got}"
        );
        // The second turn sees the first one, so the context really continued.
        let bodies = provider.bodies();
        assert_eq!(bodies.len(), 2);
        assert!(bodies[1].contains("hello"), "{}", bodies[1]);

        // A fresh message id (an "again" retry would replay the earlier task) reaches the
        // task lookup, which refuses the unknown id.
        let missing = send("probe", Some("nope"));
        assert_eq!(missing["error"]["code"], -32001, "{missing}");
    }

    #[test]
    fn a_task_delivers_its_registered_artifacts() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};
        use base64::Engine;

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![
            RetryReply::ToolCall(
                "create_document",
                "{\"path\":\"report.docx\",\"title\":\"Q3\",\"blocks\":[{\"type\":\"paragraph\",\"text\":\"hello\"}]}",
            ),
            RetryReply::Complete("done"),
        ]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();
        let rpc = |body: &Value| {
            let text = body.to_string();
            http_request(&server, "POST", "/a2a", Some("secret"), Some(text.as_str())).1
        };

        let message = a2a::Message::new(a2a::Role::User, vec![a2a::Part::text("make the report")]);
        let params = a2a::SendMessageRequest {
            message,
            configuration: None,
            metadata: None,
            tenant: None,
        };
        let sent = rpc(&json!({
            "jsonrpc": "2.0", "id": 1, "method": "SendMessage",
            "params": serde_json::to_value(params).unwrap(),
        }));
        let task_id = sent["result"]["task"]["id"]
            .as_str()
            .expect("task id")
            .to_string();
        let context = sent["result"]["task"]["contextId"]
            .as_str()
            .unwrap()
            .to_string();
        // The tool is consequential, so the run waits for the attended approval; an A2A caller
        // has no channel to grant it, so the test answers it as the desktop UI would.
        wait_until(
            || plane.runtime_state(&context)["state"] == "waiting_approval",
            "the approval request",
        );
        let resolved = plane.runtime_resolve_approval(&context, None, "once");
        assert_eq!(resolved["ok"], true, "{resolved}");
        wait_until(
            || plane.runtime_state(&context)["active"] == false,
            "the artifact run to finish",
        );

        let got = rpc(
            &json!({"jsonrpc": "2.0", "id": 2, "method": "GetTask", "params": {"id": task_id}}),
        );
        let artifacts = got["result"]["artifacts"].as_array().expect("artifacts");
        assert_eq!(artifacts.len(), 1, "{got}");
        let part = &artifacts[0]["parts"][0];
        assert_eq!(part["filename"], "report.docx");
        assert_eq!(
            part["mediaType"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(part["raw"].as_str().expect("raw content"))
            .unwrap();
        assert_eq!(&bytes[..2], b"PK", "a real OOXML file");
    }

    #[test]
    fn a_retried_message_id_replays_the_same_task() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("the answer")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();
        let send = |id: &str, text: &str| {
            let message = a2a::Message {
                message_id: id.to_string(),
                context_id: None,
                task_id: None,
                role: a2a::Role::User,
                parts: vec![a2a::Part::text(text)],
                metadata: None,
                extensions: None,
                reference_task_ids: None,
            };
            let params = a2a::SendMessageRequest {
                message,
                configuration: None,
                metadata: None,
                tenant: None,
            };
            let body = json!({
                "jsonrpc": "2.0", "id": 1, "method": "SendMessage",
                "params": serde_json::to_value(params).unwrap(),
            })
            .to_string();
            http_request(&server, "POST", "/a2a", Some("secret"), Some(body.as_str())).1
        };

        let first = send("m-1", "hello");
        let task_id = first["result"]["task"]["id"].as_str().unwrap().to_string();
        let context = first["result"]["task"]["contextId"]
            .as_str()
            .unwrap()
            .to_string();
        wait_until(
            || plane.runtime_state(&context)["active"] == false,
            "the first run",
        );
        let again = send("m-1", "hello");
        assert_eq!(again["result"]["task"]["id"], task_id, "{again}");
        assert_eq!(
            provider.bodies().len(),
            1,
            "a retry must not start a second run"
        );
        let conflict = send("m-1", "different");
        assert!(conflict["error"].is_object(), "{conflict}");
        assert_eq!(provider.bodies().len(), 1);

        // A restarted process still answers from the persisted index and run ledger.
        drop(server);
        let restarted_plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let restarted = HeadlessHttpServer::start(
            restarted_plane,
            Arc::new(EventHub::default()),
            "127.0.0.1:0",
            "secret".into(),
        )
        .unwrap();
        let body = format!(
            r#"{{"jsonrpc":"2.0","id":2,"method":"GetTask","params":{{"id":"{task_id}"}}}}"#
        );
        let request = format!(
            "POST /a2a HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let (_, _, text) = raw_exchange(&restarted, &request);
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            value["result"]["status"]["state"], "TASK_STATE_COMPLETED",
            "{value}"
        );
    }

    #[test]
    fn a_deep_delegation_is_refused() {
        let (server, _, _temp) = start();
        let ask = |depth: u64| {
            let message = a2a::Message {
                message_id: format!("m-depth-{depth}"),
                context_id: None,
                task_id: None,
                role: a2a::Role::User,
                parts: vec![a2a::Part::text("hello")],
                metadata: Some(std::collections::HashMap::from([(
                    crate::a2a_protocol::DELEGATION_DEPTH_KEY.to_string(),
                    json!(depth),
                )])),
                extensions: None,
                reference_task_ids: None,
            };
            let params = a2a::SendMessageRequest {
                message,
                configuration: None,
                metadata: None,
                tenant: None,
            };
            let body = json!({
                "jsonrpc": "2.0", "id": 1, "method": "SendMessage",
                "params": serde_json::to_value(params).unwrap(),
            })
            .to_string();
            http_request(&server, "POST", "/a2a", Some("secret"), Some(body.as_str())).1
        };
        let deep = ask(u64::from(crate::a2a_protocol::MAX_DELEGATION_DEPTH) + 1);
        assert!(
            deep["error"]["message"]
                .as_str()
                .unwrap_or_default()
                .contains("delegation depth"),
            "{deep}"
        );
        // Within the limit the request moves on to the model check instead.
        let shallow = ask(1);
        assert!(
            !shallow["error"]["message"]
                .as_str()
                .unwrap_or_default()
                .contains("delegation depth"),
            "{shallow}"
        );
    }

    #[test]
    fn remote_a2a_agents_are_managed_through_control() {
        let (server, _, _temp) = start();
        let post =
            |body: &str| http_request(&server, "POST", "/control", Some("secret"), Some(body));

        let (_, body) = post(
            r#"{"op":"a2aAgents.register","id":"local","title":"Local","url":"http://127.0.0.1:9","token":"secret-token"}"#,
        );
        assert_eq!(body["ok"], true, "{body}");
        assert_eq!(body["agents"][0]["id"], "local", "{body}");
        assert!(!body.to_string().contains("secret-token"), "{body}");

        let (_, body) = post(r#"{"op":"a2aAgents.list"}"#);
        assert_eq!(body["agents"][0]["has_token"], true, "{body}");

        let (_, body) = post(r#"{"op":"a2aAgents.setEnabled","id":"local","enabled":false}"#);
        assert_eq!(body["agents"][0]["enabled"], false, "{body}");

        let (_, body) = post(r#"{"op":"a2aAgents.remove","id":"local"}"#);
        assert_eq!(body["agents"], json!([]), "{body}");
    }

    #[test]
    fn a_delegate_resume_point_continues_the_a2a_task() {
        use crate::agent_adapter::{
            AgentAdapterRegistry, AgentBudget, AgentCapabilities, AgentDescriptor, AgentProtocol,
            AgentResumePoint, AgentStartRequest,
        };
        use crate::agent_delegate::DelegateRunner;
        use crate::agent_orchestrator::AgentOrchestrator;
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![
            RetryReply::Complete("first answer"),
            RetryReply::Complete("second answer"),
        ]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server = HeadlessHttpServer::start(plane, hub, "127.0.0.1:0", "secret".into()).unwrap();
        let client = crate::a2a_protocol::A2aClient::new(
            &format!("http://{}", server.address()),
            "secret",
            None,
        )
        .unwrap();
        let descriptor = AgentDescriptor {
            id: "a2a-local".to_string(),
            title: "Local A2A agent".to_string(),
            version: "0.1.0".to_string(),
            protocols: vec![AgentProtocol::A2a],
            capabilities: AgentCapabilities {
                streaming: true,
                cancel: true,
                approvals: false,
                tools: false,
                budget: true,
                resume: true,
            },
        };
        let mut registry = AgentAdapterRegistry::default();
        registry
            .register(Arc::new(crate::a2a_protocol::A2aAgentAdapter::new(
                descriptor, client,
            )))
            .unwrap();
        let orchestrator = AgentOrchestrator::new(registry);
        let start = |prompt: &str, resume: Option<AgentResumePoint>| {
            DelegateRunner::start(
                &orchestrator,
                AgentCapabilities::default(),
                AgentStartRequest {
                    session_id: "delegate-resume".to_string(),
                    workspace: None,
                    prompt: prompt.to_string(),
                    model: None,
                    budget: AgentBudget::default(),
                    resume,
                    context: Value::Null,
                },
            )
            .unwrap()
        };

        let mut first = start("remember the word orange", None);
        let first_outcome = first.run(&mut AllowAll, Duration::from_secs(60)).unwrap();
        let point = first_outcome
            .resume
            .expect("the A2A session reports a resume point");
        assert_eq!(point.checkpoint["protocol"], "a2a");

        let mut second = start("what did I ask you to remember", Some(point));
        let second_outcome = second.run(&mut AllowAll, Duration::from_secs(60)).unwrap();
        assert!(
            second_outcome.final_text.contains("second answer"),
            "{}",
            second_outcome.final_text
        );
        // Both turns ran as two model requests in the same A2A task.
        assert_eq!(provider.bodies().len(), 2);
    }

    /// The official SDK client against this server: DELTA_A2A_SDK_CLIENT is its executable.
    #[test]
    #[ignore = "needs the official SDK client: set DELTA_A2A_SDK_CLIENT to its executable"]
    fn the_official_sdk_client_completes_a_task_against_delta() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let Some(client_bin) = std::env::var_os("DELTA_A2A_SDK_CLIENT") else {
            eprintln!("skipped: DELTA_A2A_SDK_CLIENT is not set");
            return;
        };
        let temp = tempfile::tempdir().unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("the answer")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server = HeadlessHttpServer::start(plane, hub, "127.0.0.1:0", "secret".into()).unwrap();

        let output = std::process::Command::new(&client_bin)
            .arg(format!("http://{}", server.address()))
            .arg("secret")
            .output()
            .expect("run the official SDK client");
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{text}");
        assert!(text.contains("card: Delta"), "{text}");
        // The SDK prints the debug form of the task state.
        assert!(text.contains("task: Completed"), "{text}");
    }

    #[test]
    fn a_delegated_a2a_artifact_is_registered_in_the_workspace() {
        use crate::agent_adapter::{
            AgentAdapterRegistry, AgentBudget, AgentCapabilities, AgentDescriptor, AgentProtocol,
            AgentStartRequest,
        };
        use crate::agent_delegate::DelegateState;
        use crate::agent_orchestrator::AgentOrchestrator;
        use crate::runtime::tests::{RetryMockProvider, RetryReply};
        use crate::runtime::{RuntimeAuthorities, RuntimeConfig, RuntimeHost};

        let temp = tempfile::tempdir().unwrap();
        // The A2A server's model creates a real binary artifact, then finishes.
        let provider = RetryMockProvider::start(vec![
            RetryReply::ToolCall(
                "create_document",
                "{\"path\":\"report.docx\",\"title\":\"Q3\",\"blocks\":[{\"type\":\"paragraph\",\"text\":\"hello\"}]}",
            ),
            RetryReply::Complete("done"),
        ]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({"base_url": provider.base_url, "api_key": "k", "api_mode": "chat"}),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();
        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();

        // The outer runtime that delegates to the A2A agent.
        let outer = temp.path().join("outer");
        std::fs::create_dir_all(&outer).unwrap();
        let host = RuntimeHost::new(
            "delegate-a2a-artifact",
            RuntimeConfig {
                workspace: Some(outer.to_string_lossy().to_string()),
                ..RuntimeConfig::default()
            },
        )
        .with_authorities(RuntimeAuthorities::open(temp.path()).unwrap())
        .with_event_sink(Arc::new(crate::NullSink))
        .with_run_id("run-a2a-artifact".to_string());
        let client = crate::a2a_protocol::A2aClient::new(
            &format!("http://{}", server.address()),
            "secret",
            None,
        )
        .unwrap();
        let descriptor = AgentDescriptor {
            id: "a2a-local".to_string(),
            title: "Local A2A agent".to_string(),
            version: "0.1.0".to_string(),
            protocols: vec![AgentProtocol::A2a],
            capabilities: AgentCapabilities {
                streaming: true,
                cancel: true,
                approvals: false,
                tools: false,
                budget: true,
                resume: true,
            },
        };
        let mut registry = AgentAdapterRegistry::default();
        registry
            .register(Arc::new(crate::a2a_protocol::A2aAgentAdapter::new(
                descriptor, client,
            )))
            .unwrap();
        let orchestrator = AgentOrchestrator::new(registry);
        let request = AgentStartRequest {
            session_id: "delegate-a2a-artifact".to_string(),
            workspace: None,
            prompt: "make the report".to_string(),
            model: None,
            budget: AgentBudget::default(),
            resume: None,
            context: Value::Null,
        };
        let handle = std::thread::spawn(move || {
            host.run_delegate(&orchestrator, request, Duration::from_secs(120))
        });

        // The inner run parks a consequential tool call; the desktop path answers it here.
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            assert!(
                Instant::now() < deadline,
                "the inner run never asked for approval: {}",
                plane.runtime_state("delegate-a2a-artifact")
            );
            if plane.runtime_state("delegate-a2a-artifact")["state"] == "waiting_approval" {
                let resolved =
                    plane.runtime_resolve_approval("delegate-a2a-artifact", None, "once");
                assert_eq!(resolved["ok"], true, "{resolved}");
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let outcome = handle.join().unwrap().unwrap();
        assert_eq!(outcome.state, DelegateState::Completed, "{outcome:?}");

        let target = outer
            .join("a2a")
            .join("run-a2a-artifact")
            .join("report.docx");
        assert!(target.exists(), "the delegated A2A artifact was not stored");
        assert_eq!(&std::fs::read(&target).unwrap()[..2], b"PK");
        let reader =
            crate::artifact::ArtifactReader::open(temp.path().join("run_events.db")).unwrap();
        assert_eq!(reader.list_for_run("run-a2a-artifact").unwrap().len(), 1);
    }

    #[test]
    fn the_a2a_client_retries_reads_but_gives_up() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let client = crate::a2a_protocol::A2aClient::new(
            &format!("http://127.0.0.1:{port}"),
            "secret",
            None,
        )
        .unwrap();
        let started = Instant::now();
        let error = client.fetch_agent_card().unwrap_err();
        assert!(error.contains("could not be read"), "{error}");
        // Three attempts with 200 ms and 400 ms backoff.
        assert!(
            started.elapsed() >= Duration::from_millis(500),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn sse_streams_published_events_and_stops_on_shutdown() {
        let (server, hub, _temp) = start();
        let mut stream = TcpStream::connect(server.address()).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        write!(
            stream,
            "GET /events HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nAccept: text/event-stream\r\n\r\n"
        )
        .unwrap();
        hub.publish(json!({"type": "before-subscribe"}));
        let mut reader = std::io::BufReader::new(stream);
        let mut status = String::new();
        reader.read_line(&mut status).unwrap();
        let mut header = String::new();
        loop {
            header.clear();
            reader.read_line(&mut header).unwrap();
            if header == "\r\n" || header.is_empty() {
                break;
            }
        }
        // The subscriber starts at the hub head once its response is under way.
        hub.publish(json!({"type": "ready", "payload": {}}));
        let mut seen = String::new();
        let mut line = String::new();
        while reader.read_line(&mut line).unwrap_or(0) > 0 {
            seen.push_str(&line);
            if seen.contains("\"type\":\"ready\"") {
                break;
            }
            line.clear();
        }
        assert!(seen.contains("\"type\":\"ready\""), "{seen}");
        assert!(!seen.contains("before-subscribe"), "{seen}");
        drop(reader);
    }

    #[test]
    fn secrets_are_compared_in_full() {
        assert!(secrets_match("abc", "abc"));
        assert!(!secrets_match("abc", "abd"));
        assert!(!secrets_match("abc", "ab"));
        assert!(!secrets_match("", "x"));
    }

    fn wait_until(mut condition: impl FnMut() -> bool, what: &str) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !condition() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn an_approval_is_resolved_over_http_during_a_real_run() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let provider = RetryMockProvider::start(vec![
            RetryReply::ToolCall(
                "write_file",
                "{\"path\":\"approved.txt\",\"content\":\"ok\"}",
            ),
            RetryReply::Complete("done"),
        ]);

        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();

        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let session = "headless-e2e";
        plane
            .ensure_session(
                session,
                Some(workspace.to_string_lossy().as_ref()),
                "mock:mock-model",
            )
            .unwrap();
        assert_eq!(plane.set_unattended(session, true).unwrap()["ok"], true);
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub.clone(), "127.0.0.1:0", "secret".into())
                .unwrap();
        // The run itself is started over the same HTTP control surface a Web client uses.
        let body = serde_json::to_string(&json!({
            "op": "runtime.run",
            "session": session,
            "input": "write the report",
            "workspace": workspace.to_string_lossy(),
            "maxIterations": 4,
            "maxRetries": 0,
        }))
        .unwrap();
        let (status, started) = http_request(
            &server,
            "POST",
            "/control",
            Some("secret"),
            Some(body.as_str()),
        );
        assert_eq!(status, 200);
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(started["session"], session);

        // The unattended run parks its approval in the Inbox; HTTP is how this test answers it.
        let mut id = String::new();
        wait_until(
            || {
                let (_, body) = http_get(
                    &server,
                    &format!("/inbox?session={session}&state=pending"),
                    Some("secret"),
                );
                if let Some(item) = body["items"].as_array().and_then(|items| items.first()) {
                    if item["kind"] == "approval" {
                        id = item["id"].as_str().unwrap_or_default().to_string();
                        return true;
                    }
                }
                false
            },
            "a pending approval",
        );

        let (status, resolved) = http_request(
            &server,
            "POST",
            &format!("/inbox/{id}/resolve"),
            Some("secret"),
            Some(r#"{"resolution":"allow"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(resolved["ok"], true, "{resolved}");

        wait_until(|| provider.requests() >= 2, "the follow-up model request");
        assert_eq!(provider.finish(), 2);
        wait_until(
            || plane.runtime_state(session)["active"] == false,
            "the run to finish",
        );
        let (events, _) = hub.events_from(0, Duration::from_millis(10));
        let finished = events
            .iter()
            .find(|(_, event)| event["type"] == "tool_finished")
            .map(|(_, event)| event)
            .expect("the approved tool finished");
        assert!(finished["payload"]["error"].is_null(), "{finished}");
        assert!(
            workspace.join("approved.txt").exists(),
            "the approved tool wrote its file"
        );
    }

    #[test]
    fn the_project_instructions_ride_the_model_request() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("done")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();

        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        let project = plane.projects().create("Research").unwrap();
        let id = project["id"].as_str().unwrap();
        plane
            .projects()
            .set_instructions(id, "Always cite the source file.")
            .unwrap();
        plane.projects().add_file(id, "notes/brief.md").unwrap();
        plane.projects().assign("project-run", Some(id)).unwrap();
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();

        let body = serde_json::to_string(&json!({
            "op": "runtime.run",
            "session": "project-run",
            "input": "summarize",
            "workspace": workspace.to_string_lossy(),
        }))
        .unwrap();
        let (_, started) = http_request(
            &server,
            "POST",
            "/control",
            Some("secret"),
            Some(body.as_str()),
        );
        assert_eq!(started["ok"], true, "{started}");
        wait_until(
            || plane.runtime_state("project-run")["active"] == false,
            "the project run to finish",
        );
        let bodies = provider.bodies();
        assert!(
            bodies
                .iter()
                .any(|body| body.contains("Project instructions")
                    && body.contains("Always cite the source file")
                    && body.contains("notes/brief.md")),
            "{bodies:?}"
        );
    }

    #[test]
    fn a_run_can_name_an_active_skill_and_an_unknown_one_is_refused() {
        use crate::runtime::tests::{RetryMockProvider, RetryReply};

        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let provider = RetryMockProvider::start(vec![RetryReply::Complete("done")]);
        let authority = crate::ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "mock",
                Some("openai"),
                &json!({
                    "base_url": provider.base_url,
                    "api_key": "test-key",
                    "api_mode": "chat",
                }),
            )
            .unwrap();
        authority.add_model("mock:mock-model").unwrap();
        authority.set_default_model("mock:mock-model").unwrap();
        crate::egress::set_default_level(temp.path(), crate::egress::EgressLevel::Open, false)
            .unwrap();

        let plane = Arc::new(CoreControlPlane::open(temp.path()).unwrap());
        plane
            .skills()
            .create(&json!({
                "name": "brief",
                "description": "Write a brief",
                "instructions": "Always cite the source file.",
            }))
            .unwrap();
        let hub = Arc::new(EventHub::default());
        let server =
            HeadlessHttpServer::start(plane.clone(), hub, "127.0.0.1:0", "secret".into()).unwrap();

        let body = serde_json::to_string(&json!({
            "op": "runtime.run",
            "session": "skill-run",
            "input": "summarize",
            "workspace": workspace.to_string_lossy(),
            "skill": "brief",
        }))
        .unwrap();
        let (status, started) = http_request(
            &server,
            "POST",
            "/control",
            Some("secret"),
            Some(body.as_str()),
        );
        assert_eq!(status, 200);
        assert_eq!(started["ok"], true, "{started}");
        wait_until(
            || plane.runtime_state("skill-run")["active"] == false,
            "the skill run to finish",
        );
        let bodies = provider.bodies();
        assert!(
            bodies
                .iter()
                .any(|body| body.contains("Active skill instructions")
                    && body.contains("Always cite the source file")),
            "{bodies:?}"
        );

        // A skill the session cannot use is refused before any model request.
        let refused = serde_json::to_string(&json!({
            "op": "runtime.run",
            "session": "skill-refused",
            "input": "summarize",
            "workspace": workspace.to_string_lossy(),
            "skill": "missing",
        }))
        .unwrap();
        let (status, answer) = http_request(
            &server,
            "POST",
            "/control",
            Some("secret"),
            Some(refused.as_str()),
        );
        assert_eq!(status, 200);
        assert_eq!(answer["ok"], false, "{answer}");
        assert!(
            answer["error"]
                .as_str()
                .unwrap()
                .contains("skill is unavailable"),
            "{answer}"
        );
    }
}
