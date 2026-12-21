//! Agent Client Protocol (ACP v1) adapter.
//!
//! ACP is JSON-RPC 2.0 over an agent's stdio. Delta is the client: it starts the
//! agent, opens one session, sends the prompt turn, and maps the agent's
//! `session/update` notifications onto [`AgentEvent`]. Permission requests are
//! surfaced as Delta approvals; filesystem access is answered only inside the
//! session workspace, and writes wait for Delta's approval. Delta's own Trust
//! authority stays in charge: the adapter never approves anything by itself.
//!
//! Current scope (see `docs/architecture/runtime-public-contract.md`):
//! - one new session per Delta session; resuming an agent session is refused;
//! - `fs/read_text_file` in the workspace; `fs/write_text_file` after approval; no terminals;
//! - budget accounting covers wall time and tool calls: ACP v1 reports no model token
//!   usage or currency-agnostic cost, so token and cost caps cannot be enforced here;
//! - the protocol version is negotiated as exactly [`ACP_PROTOCOL_VERSION`].
//!
//! The wire schema is the published ACP v1 schema
//! (<https://github.com/agentclientprotocol/agent-client-protocol>).

use std::collections::{BTreeMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::agent_adapter::{
    AgentAdapter, AgentAdapterError, AgentApprovalDecision, AgentApprovalRequest, AgentBudget,
    AgentBudgetUsage, AgentDescriptor, AgentEvent, AgentSession, AgentStartRequest, ProcessCommand,
};

/// The ACP protocol version this adapter speaks.
pub const ACP_PROTOCOL_VERSION: u64 = 1;

/// How long one setup request (initialize, session/new) may take.
const SETUP_TIMEOUT: Duration = Duration::from_secs(120);
/// Longest a session waits for the child to exit after a cancel before killing it.
const CANCEL_GRACE: Duration = Duration::from_secs(2);
/// Largest file an agent may ask Delta to write after the user approved it.
const MAX_WRITE_BYTES: usize = 4 * 1024 * 1024;
/// Largest file an agent may ask Delta to read into memory.
const MAX_READ_BYTES: usize = 4 * 1024 * 1024;

/// Drives one ACP agent process through the Delta [`AgentAdapter`] contract.
pub struct AcpAgentAdapter {
    descriptor: AgentDescriptor,
    command: ProcessCommand,
}

impl AcpAgentAdapter {
    pub fn new(descriptor: AgentDescriptor, command: ProcessCommand) -> Self {
        Self {
            descriptor,
            command,
        }
    }
}

impl AgentAdapter for AcpAgentAdapter {
    fn descriptor(&self) -> &AgentDescriptor {
        &self.descriptor
    }

    fn start(
        &self,
        request: AgentStartRequest,
    ) -> Result<Box<dyn AgentSession>, AgentAdapterError> {
        let mut command = Command::new(&self.command.program);
        command
            .args(&self.command.args)
            .env_clear()
            .stdin(Stdio::piped());
        for (key, value) in &self.command.env {
            command.env(key, value);
        }
        if let Some(workspace) = &request.workspace {
            command.current_dir(workspace);
        }
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|error| AgentAdapterError::Spawn(error.to_string()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AgentAdapterError::Spawn("agent stdin is unavailable".to_string()))?;
        let (stream, other): (Box<dyn Read + Send>, Option<Box<dyn Read + Send>>) =
            match self.command.event_stream {
                crate::agent_adapter::EventStream::Stdout => (
                    Box::new(child.stdout.take().ok_or_else(|| {
                        AgentAdapterError::Spawn("agent stdout is unavailable".to_string())
                    })?),
                    child.stderr.take().map(|stream| Box::new(stream) as _),
                ),
                crate::agent_adapter::EventStream::Stderr => (
                    Box::new(child.stderr.take().ok_or_else(|| {
                        AgentAdapterError::Spawn("agent stderr is unavailable".to_string())
                    })?),
                    child.stdout.take().map(|stream| Box::new(stream) as _),
                ),
            };
        // The non-protocol stream stays visible: it is where an agent writes its logs.
        if let Some(other) = other {
            thread::spawn(move || {
                let mut reader = BufReader::new(other);
                let mut sink = [0_u8; 4096];
                while matches!(reader.read(&mut sink), Ok(count) if count > 0) {}
            });
        }
        let (events, reader) = match spawn_line_reader(stream) {
            Ok(pair) => pair,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AgentAdapterError::Spawn(error.to_string()));
            }
        };
        // Only a canonical workspace root can be a safe prefix for file reads.
        let workspace = request
            .workspace
            .as_ref()
            .and_then(|path| std::fs::canonicalize(path).ok());
        let mut session = AcpSession {
            session_id: request.session_id.clone(),
            acp_session_id: String::new(),
            budget: request.budget.clone(),
            usage: AgentBudgetUsage::default(),
            started: Instant::now(),
            stdin,
            child,
            events,
            reader: Some(reader),
            pending: VecDeque::new(),
            permissions: BTreeMap::new(),
            writes: BTreeMap::new(),
            next_id: 1,
            prompt_id: None,
            final_text: String::new(),
            workspace,
            agent_id: self.descriptor.id.clone(),
        };
        session.open(&request)?;
        Ok(Box::new(session))
    }
}

/// The same line-reader the process adapter uses, kept local until the two
/// adapters can share it without a cross-module dependency cycle.
fn spawn_line_reader(
    stream: Box<dyn Read + Send>,
) -> std::io::Result<(Receiver<String>, JoinHandle<()>)> {
    let (tx, rx) = mpsc::channel();
    let handle = thread::Builder::new()
        .name("delta-acp-adapter-reader".to_string())
        .spawn(move || {
            let reader = BufReader::new(stream);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        })?;
    Ok((rx, handle))
}

/// One choice the agent offered for a permission request.
struct AcpPermissionOption {
    option_id: String,
    kind: String,
}

/// A permission request the agent is waiting on.
struct AcpPermission {
    request_id: Value,
    options: Vec<AcpPermissionOption>,
}

/// A file write the agent asked for and the user has not decided yet.
struct AcpWrite {
    request_id: Value,
    path: PathBuf,
    content: String,
}

struct AcpSession {
    session_id: String,
    acp_session_id: String,
    agent_id: String,
    budget: AgentBudget,
    usage: AgentBudgetUsage,
    started: Instant,
    stdin: ChildStdin,
    child: Child,
    events: Receiver<String>,
    reader: Option<JoinHandle<()>>,
    pending: VecDeque<AgentEvent>,
    permissions: BTreeMap<String, AcpPermission>,
    writes: BTreeMap<String, AcpWrite>,
    next_id: u64,
    prompt_id: Option<u64>,
    final_text: String,
    workspace: Option<PathBuf>,
}

impl AcpSession {
    fn open(&mut self, request: &AgentStartRequest) -> Result<(), AgentAdapterError> {
        let initialize = self.request(
            "initialize",
            json!({
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "clientCapabilities": {
                    "fs": {
                        "readTextFile": self.workspace.is_some(),
                        // Writes are accepted only to be routed through Delta's approval.
                        "writeTextFile": self.workspace.is_some(),
                    },
                    "terminal": false,
                },
                "clientInfo": {"name": "Delta", "version": env!("CARGO_PKG_VERSION")},
            }),
        )?;
        let negotiated = initialize
            .get("protocolVersion")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if negotiated != ACP_PROTOCOL_VERSION {
            return Err(AgentAdapterError::Protocol(format!(
                "the agent speaks ACP version {negotiated}, but this adapter speaks {ACP_PROTOCOL_VERSION}"
            )));
        }
        let cwd = request
            .workspace
            .as_ref()
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|path| path.display().to_string())
                    .unwrap_or_default()
            });
        match request
            .resume
            .as_ref()
            .filter(|point| !point.session_id.is_empty())
        {
            Some(point) => {
                // Reopen the agent's own session instead of starting a new one;
                // `session/resume` keeps its history without replaying it.
                self.request(
                    "session/resume",
                    json!({"sessionId": point.session_id, "cwd": cwd, "mcpServers": []}),
                )?;
                self.acp_session_id = point.session_id.clone();
            }
            None => {
                let opened = self.request("session/new", json!({"cwd": cwd, "mcpServers": []}))?;
                self.acp_session_id = opened
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        AgentAdapterError::Protocol("the agent opened no ACP session".to_string())
                    })?
                    .to_string();
            }
        }
        self.pending.push_back(AgentEvent::Started {
            agent_id: self.agent_id.clone(),
            session_id: self.session_id.clone(),
        });
        let prompt_id = self.take_id();
        self.prompt_id = Some(prompt_id);
        self.send(json!({
            "jsonrpc": "2.0",
            "id": prompt_id,
            "method": "session/prompt",
            "params": {
                "sessionId": self.acp_session_id.clone(),
                "prompt": [{"type": "text", "text": request.prompt.clone()}],
            },
        }))
    }

    fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn send(&mut self, message: Value) -> Result<(), AgentAdapterError> {
        let mut line = serde_json::to_string(&message)
            .map_err(|error| AgentAdapterError::Protocol(error.to_string()))?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|()| self.stdin.flush())
            .map_err(|error| AgentAdapterError::Io(error.to_string()))
    }

    fn respond(&mut self, id: Value, result: Value) -> Result<(), AgentAdapterError> {
        self.send(json!({"jsonrpc": "2.0", "id": id, "result": result}))
    }

    fn respond_error(
        &mut self,
        id: Value,
        code: i64,
        message: impl Into<String>,
    ) -> Result<(), AgentAdapterError> {
        self.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": code, "message": message.into()},
        }))
    }

    /// Send a request and wait for its response, handling everything the agent
    /// asks in the meantime (and queueing the events those messages produce).
    fn request(&mut self, method: &str, params: Value) -> Result<Value, AgentAdapterError> {
        let id = self.take_id();
        self.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))?;
        let deadline = Instant::now() + SETUP_TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(AgentAdapterError::Protocol(format!(
                    "the ACP {method} request timed out"
                )));
            }
            match self.events.recv_timeout(left) {
                Ok(line) => {
                    let message: Value = serde_json::from_str(&line).map_err(|error| {
                        AgentAdapterError::Protocol(format!("invalid ACP message: {error}"))
                    })?;
                    let is_response = message.get("id").and_then(Value::as_u64) == Some(id)
                        && (message.get("result").is_some() || message.get("error").is_some());
                    if is_response {
                        if let Some(error) = message.get("error") {
                            return Err(AgentAdapterError::Protocol(format!(
                                "the ACP {method} request failed: {error}"
                            )));
                        }
                        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
                    }
                    self.handle_message(message)?;
                }
                Err(RecvTimeoutError::Timeout) => {
                    return Err(AgentAdapterError::Protocol(format!(
                        "the ACP {method} request timed out"
                    )));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    let code = self.child.wait().ok().and_then(|status| status.code());
                    return Err(AgentAdapterError::Exited(code));
                }
            }
        }
    }

    fn push(&mut self, event: AgentEvent) {
        self.pending.push_back(event);
    }

    fn handle_message(&mut self, message: Value) -> Result<(), AgentAdapterError> {
        if let Some(method) = message.get("method").and_then(Value::as_str) {
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            match message.get("id") {
                Some(id) => self.handle_agent_request(id.clone(), method, params)?,
                None => self.handle_notification(method, params),
            }
            return Ok(());
        }
        let Some(id) = message.get("id").and_then(Value::as_u64) else {
            return Ok(());
        };
        if self.prompt_id != Some(id) {
            // Responses to requests we did not await here are already handled by request().
            return Ok(());
        }
        self.prompt_id = None;
        if let Some(error) = message.get("error") {
            self.push(AgentEvent::Failed {
                error: format!("the ACP prompt failed: {error}"),
            });
            return Ok(());
        }
        let response = message.get("result").cloned().unwrap_or(Value::Null);
        match response.get("stopReason").and_then(Value::as_str) {
            Some("end_turn") => {
                let final_text = std::mem::take(&mut self.final_text);
                self.push(AgentEvent::Completed { final_text });
            }
            Some("cancelled") => self.push(AgentEvent::Cancelled),
            Some(reason) => self.push(AgentEvent::Failed {
                error: format!("the ACP turn stopped: {reason}"),
            }),
            None => self.push(AgentEvent::Failed {
                error: "the ACP prompt response carried no stop reason".to_string(),
            }),
        }
        Ok(())
    }

    fn handle_notification(&mut self, method: &str, params: Value) {
        if method != "session/update" {
            return;
        }
        let Some(update) = params.get("update") else {
            return;
        };
        match update.get("sessionUpdate").and_then(Value::as_str) {
            Some("agent_message_chunk") => {
                if let Some(text) = content_text(update) {
                    self.final_text.push_str(&text);
                    self.push(AgentEvent::TextDelta { text });
                }
            }
            Some("agent_thought_chunk") => {
                if let Some(text) = content_text(update) {
                    self.push(AgentEvent::ReasoningDelta { text });
                }
            }
            Some("tool_call") => {
                self.usage.tool_calls += 1;
                let tool_call_id = string_field(update, "toolCallId");
                let name = update
                    .get("name")
                    .and_then(Value::as_str)
                    .or_else(|| update.get("title").and_then(Value::as_str))
                    .unwrap_or("acp-tool")
                    .to_string();
                self.push(AgentEvent::ToolProposed {
                    tool_call_id,
                    name,
                    arguments: update.get("rawInput").cloned().unwrap_or(Value::Null),
                });
            }
            Some("artifactUpdate") => {
                // Binary parts ride the same event stream as text; the runtime
                // decides where they may be stored.
                for part in update
                    .pointer("/artifact/parts")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if let Some(raw) = part.get("raw").and_then(Value::as_str) {
                        self.push(AgentEvent::Artifact {
                            filename: part
                                .get("filename")
                                .and_then(Value::as_str)
                                .unwrap_or("artifact.bin")
                                .to_string(),
                            media_type: part
                                .get("mediaType")
                                .and_then(Value::as_str)
                                .unwrap_or("application/octet-stream")
                                .to_string(),
                            data: raw.to_string(),
                        });
                    }
                }
            }
            Some("tool_call_update") => {
                let status = update.get("status").and_then(Value::as_str).unwrap_or("");
                if matches!(status, "completed" | "failed") {
                    self.push(AgentEvent::ToolFinished {
                        tool_call_id: string_field(update, "toolCallId"),
                        ok: status == "completed",
                        preview: update
                            .get("title")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                    });
                }
            }
            _ => {}
        }
    }

    fn handle_agent_request(
        &mut self,
        id: Value,
        method: &str,
        params: Value,
    ) -> Result<(), AgentAdapterError> {
        match method {
            "session/request_permission" => {
                let options = params
                    .get("options")
                    .and_then(Value::as_array)
                    .map(|options| {
                        options
                            .iter()
                            .filter_map(|option| {
                                Some(AcpPermissionOption {
                                    option_id: option.get("optionId")?.as_str()?.to_string(),
                                    kind: option.get("kind")?.as_str()?.to_string(),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
                let approval_id = id
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| id.to_string());
                let tool = tool_call
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("acp-tool")
                    .to_string();
                self.permissions.insert(
                    approval_id.clone(),
                    AcpPermission {
                        request_id: id,
                        options,
                    },
                );
                self.push(AgentEvent::ApprovalRequired {
                    request: AgentApprovalRequest {
                        id: approval_id,
                        tool,
                        arguments: tool_call.get("rawInput").cloned().unwrap_or(Value::Null),
                        reason: String::new(),
                    },
                });
            }
            "fs/read_text_file" => match self.read_text_file(&params) {
                Ok(content) => self.respond(id, json!({"content": content}))?,
                Err(error) => self.respond_error(id, -32000, error)?,
            },
            "fs/write_text_file" => match self.prepare_write(&params) {
                Ok((path, content)) => {
                    let approval_id = id
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| id.to_string());
                    let shown = path.display().to_string();
                    self.writes.insert(
                        approval_id.clone(),
                        AcpWrite {
                            request_id: id,
                            path,
                            content,
                        },
                    );
                    self.push(AgentEvent::ApprovalRequired {
                        request: AgentApprovalRequest {
                            id: approval_id,
                            tool: "fs/write_text_file".to_string(),
                            arguments: json!({"path": shown}),
                            reason: "The external agent wants to write a file in the workspace."
                                .to_string(),
                        },
                    });
                }
                Err(error) => self.respond_error(id, -32000, error)?,
            },
            "terminal/create"
            | "terminal/output"
            | "terminal/wait_for_exit"
            | "terminal/kill"
            | "terminal/release" => {
                self.respond_error(id, -32601, "Delta provides no terminal to ACP agents")?
            }
            "elicitation/create" => {
                self.respond_error(id, -32601, "elicitation is not supported")?
            }
            other => self.respond_error(
                id,
                -32601,
                format!("the ACP method {other} is not supported"),
            )?,
        }
        Ok(())
    }

    fn read_text_file(&self, params: &Value) -> Result<String, String> {
        let workspace = self
            .workspace
            .as_ref()
            .ok_or("no workspace is granted to this session")?;
        let raw = params
            .get("path")
            .and_then(Value::as_str)
            .ok_or("the ACP file request carries no path")?;
        let path =
            std::fs::canonicalize(raw).map_err(|error| format!("cannot read {raw}: {error}"))?;
        if !path.starts_with(workspace) {
            return Err("the path is outside the session workspace".to_string());
        }
        let size = std::fs::metadata(&path)
            .map_err(|error| format!("cannot read {}: {error}", path.display()))?
            .len();
        if size > MAX_READ_BYTES as u64 {
            return Err(format!(
                "{} is larger than the {MAX_READ_BYTES}-byte read limit",
                path.display()
            ));
        }
        let text = std::fs::read_to_string(&path)
            .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
        let line = params.get("line").and_then(Value::as_u64);
        let limit = params.get("limit").and_then(Value::as_u64);
        if line.is_none() && limit.is_none() {
            return Ok(text);
        }
        let lines: Vec<&str> = text.lines().collect();
        let start = line.unwrap_or(1).max(1) as usize - 1;
        let start = start.min(lines.len());
        let end = limit
            .map(|count| start.saturating_add(count as usize))
            .unwrap_or(lines.len())
            .min(lines.len());
        Ok(lines[start..end].join("\n"))
    }

    /// Validate a write before it can even be offered for approval: inside the
    /// workspace, bounded, and never through a link that leaves it.
    fn prepare_write(&self, params: &Value) -> Result<(PathBuf, String), String> {
        let workspace = self
            .workspace
            .as_ref()
            .ok_or("no workspace is granted to this session")?;
        let raw = params
            .get("path")
            .and_then(Value::as_str)
            .ok_or("the ACP write request carries no path")?;
        let content = params
            .get("content")
            .and_then(Value::as_str)
            .ok_or("the ACP write request carries no content")?;
        if content.len() > MAX_WRITE_BYTES {
            return Err(format!("a write is limited to {MAX_WRITE_BYTES} bytes"));
        }
        let path = PathBuf::from(raw);
        let name = path
            .file_name()
            .ok_or("the ACP write path has no file name")?;
        let parent = path
            .parent()
            .ok_or("the ACP write path has no parent")?
            .to_path_buf();
        let parent = std::fs::canonicalize(&parent)
            .map_err(|error| format!("cannot resolve {}: {error}", parent.display()))?;
        if !parent.starts_with(workspace) {
            return Err("the path is outside the session workspace".to_string());
        }
        let target = parent.join(name);
        if target.exists() {
            let resolved = std::fs::canonicalize(&target)
                .map_err(|error| format!("cannot resolve {}: {error}", target.display()))?;
            if !resolved.starts_with(workspace) {
                return Err("the path is outside the session workspace".to_string());
            }
        }
        Ok((target, content.to_string()))
    }
}

fn string_field(value: &Value, field: &str) -> String {
    value
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn content_text(update: &Value) -> Option<String> {
    let content = update.get("content")?;
    if content.get("type").and_then(Value::as_str) != Some("text") {
        return None;
    }
    content
        .get("text")
        .and_then(Value::as_str)
        .map(str::to_string)
}

impl AgentSession for AcpSession {
    fn session_id(&self) -> &str {
        &self.session_id
    }

    fn next_event(&mut self, timeout: Duration) -> Result<Option<AgentEvent>, AgentAdapterError> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(event) = self.pending.pop_front() {
                return Ok(Some(event));
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            match self.events.recv_timeout(left) {
                Ok(line) => {
                    let message: Value = serde_json::from_str(&line).map_err(|error| {
                        AgentAdapterError::Protocol(format!("invalid ACP message: {error}"))
                    })?;
                    self.handle_message(message)?;
                }
                Err(RecvTimeoutError::Timeout) => return Ok(None),
                Err(RecvTimeoutError::Disconnected) => {
                    let code = self.child.wait().ok().and_then(|status| status.code());
                    return Err(AgentAdapterError::Exited(code));
                }
            }
        }
    }

    fn approve(
        &mut self,
        approval_id: &str,
        decision: AgentApprovalDecision,
    ) -> Result<(), AgentAdapterError> {
        if let Some(write) = self.writes.remove(approval_id) {
            if decision == AgentApprovalDecision::Deny {
                return self.respond_error(write.request_id, -32001, "the user denied the write");
            }
            crate::durability::atomic_write(&write.path, write.content.as_bytes())
                .map_err(|error| AgentAdapterError::Io(error.to_string()))?;
            return self.respond(write.request_id, Value::Null);
        }
        let permission = self.permissions.remove(approval_id).ok_or_else(|| {
            AgentAdapterError::Refused(format!("no pending ACP permission {approval_id}"))
        })?;
        let preferred: &[&str] = match decision {
            AgentApprovalDecision::AllowOnce => &["allow_once"],
            AgentApprovalDecision::AllowAlways => &["allow_always", "allow_once"],
            AgentApprovalDecision::Deny => &["reject_once", "reject_always"],
        };
        let chosen = preferred.iter().find_map(|kind| {
            permission
                .options
                .iter()
                .find(|option| option.kind == *kind)
        });
        let outcome = match chosen {
            Some(option) => {
                json!({"outcome": {"outcome": "selected", "optionId": option.option_id}})
            }
            None => json!({"outcome": {"outcome": "cancelled"}}),
        };
        self.respond(permission.request_id, outcome)
    }

    fn cancel(&mut self) -> Result<(), AgentAdapterError> {
        self.send(json!({
            "jsonrpc": "2.0",
            "method": "session/cancel",
            "params": {"sessionId": self.acp_session_id.clone()},
        }))?;
        // ACP requires every pending permission request to be answered as cancelled.
        let pending: Vec<Value> = self
            .permissions
            .values()
            .map(|permission| permission.request_id.clone())
            .collect();
        self.permissions.clear();
        for request_id in pending {
            let _ = self.respond(request_id, json!({"outcome": {"outcome": "cancelled"}}));
        }
        let writes: Vec<Value> = self
            .writes
            .values()
            .map(|write| write.request_id.clone())
            .collect();
        self.writes.clear();
        for request_id in writes {
            let _ = self.respond_error(request_id, -32800, "the prompt was cancelled");
        }
        let deadline = Instant::now() + CANCEL_GRACE;
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return Ok(()),
                Ok(None) => thread::sleep(Duration::from_millis(20)),
                Err(error) => return Err(AgentAdapterError::Io(error.to_string())),
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        Ok(())
    }

    fn resume(&mut self) -> Result<(), AgentAdapterError> {
        Err(AgentAdapterError::Refused(
            "ACP resume is only available when a session is started with a resume point"
                .to_string(),
        ))
    }

    fn resume_point(&self) -> Option<crate::agent_adapter::AgentResumePoint> {
        (!self.acp_session_id.is_empty()).then(|| crate::agent_adapter::AgentResumePoint {
            session_id: self.acp_session_id.clone(),
            checkpoint: json!({"protocol": "acp", "version": ACP_PROTOCOL_VERSION}),
        })
    }

    fn budget(&self) -> &AgentBudget {
        &self.budget
    }

    fn usage(&self) -> AgentBudgetUsage {
        let mut usage = self.usage;
        usage.wall_ms = self.started.elapsed().as_millis() as u64;
        usage
    }
}

impl Drop for AcpSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        // Detach the reader: a grandchild that inherited the pipe must not block drop forever.
        drop(self.reader.take());
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::agent_adapter::{AgentCapabilities, AgentProtocol, EventStream};

    /// The mock ACP agent as an adapter, for other modules' end-to-end tests.
    pub(crate) fn mock_acp_adapter(script: &str) -> AcpAgentAdapter {
        AcpAgentAdapter::new(descriptor(), mock_command(script))
    }

    fn descriptor() -> AgentDescriptor {
        AgentDescriptor {
            id: "mock-acp".to_string(),
            title: "Mock ACP agent".to_string(),
            version: "0.1.0".to_string(),
            protocols: vec![AgentProtocol::Acp],
            capabilities: AgentCapabilities {
                streaming: true,
                cancel: true,
                resume: false,
                approvals: true,
                tools: true,
                budget: true,
            },
        }
    }

    fn mock_command(script: &str) -> ProcessCommand {
        let mut command = ProcessCommand::new(std::env::current_exe().unwrap());
        command.args = vec![
            "--exact".to_string(),
            "acp_adapter::tests::mock_acp_child".to_string(),
            "--ignored".to_string(),
            "--quiet".to_string(),
            "--nocapture".to_string(),
        ];
        command
            .env
            .insert("DELTA_MOCK_ACP_CHILD".to_string(), "1".to_string());
        command
            .env
            .insert("DELTA_MOCK_ACP_SCRIPT".to_string(), script.to_string());
        // libtest owns stdout in the child; the mock protocol uses stderr.
        command.event_stream = EventStream::Stderr;
        command
    }

    fn request(workspace: Option<PathBuf>) -> AgentStartRequest {
        AgentStartRequest {
            session_id: "session-1".to_string(),
            workspace,
            prompt: "do the thing".to_string(),
            model: None,
            budget: AgentBudget::default(),
            resume: None,
            context: Value::Null,
        }
    }

    fn start(script: &str, request: AgentStartRequest) -> Box<dyn AgentSession> {
        AcpAgentAdapter::new(descriptor(), mock_command(script))
            .start(request)
            .unwrap()
    }

    fn next_until(
        session: &mut Box<dyn AgentSession>,
        mut wanted: impl FnMut(&AgentEvent) -> bool,
    ) -> AgentEvent {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            match session.next_event(Duration::from_millis(200)).unwrap() {
                Some(event) if wanted(&event) => return event,
                Some(_) | None => {}
            }
        }
        panic!("timed out waiting for the expected ACP event");
    }

    #[test]
    fn an_acp_session_streams_text_and_completes() {
        let mut session = start("complete", request(None));
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Started { .. })
        });
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        assert_eq!(
            event,
            AgentEvent::TextDelta {
                text: "hello".to_string()
            }
        );
        let completed = next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
        assert_eq!(
            completed,
            AgentEvent::Completed {
                final_text: "hello".to_string()
            }
        );
    }

    #[test]
    fn a_permission_request_round_trips_through_delta_approvals() {
        let mut session = start("permission", request(None));
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::ApprovalRequired { .. })
        });
        let AgentEvent::ApprovalRequired { request } = event else {
            unreachable!()
        };
        assert_eq!(request.tool, "write_file");
        assert!(session
            .approve("not-a-request", AgentApprovalDecision::AllowOnce)
            .is_err());
        session
            .approve(&request.id, AgentApprovalDecision::AllowOnce)
            .unwrap();
        let finished = next_until(&mut session, |event| {
            matches!(event, AgentEvent::ToolFinished { .. })
        });
        assert!(matches!(
            finished,
            AgentEvent::ToolFinished { ok: true, .. }
        ));
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
    }

    #[test]
    fn a_file_read_is_answered_only_inside_the_workspace() {
        let workspace = tempfile::tempdir().unwrap();
        let file = workspace.path().join("notes.txt");
        std::fs::write(&file, "first\nsecond\nthird\n").unwrap();
        let mut session = start("read", request(Some(workspace.path().to_path_buf())));
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        assert_eq!(
            event,
            AgentEvent::TextDelta {
                text: "first\nsecond\nthird\n".to_string()
            }
        );
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
    }

    #[test]
    fn a_file_read_outside_the_workspace_is_refused() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let file = outside.path().join("secret.txt");
        std::fs::write(&file, "secret").unwrap();
        let script = format!("read-outside:{}", file.display());
        let mut session = start(&script, request(Some(workspace.path().to_path_buf())));
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        let AgentEvent::TextDelta { text } = event else {
            unreachable!()
        };
        assert!(text.contains("outside the session workspace"), "{text}");
    }

    #[test]
    fn a_file_write_waits_for_approval_and_then_lands() {
        let workspace = tempfile::tempdir().unwrap();
        let mut session = start("write", request(Some(workspace.path().to_path_buf())));
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::ApprovalRequired { .. })
        });
        let AgentEvent::ApprovalRequired { request } = event else {
            unreachable!()
        };
        assert_eq!(request.tool, "fs/write_text_file");
        let target = workspace.path().join("out.txt");
        assert!(!target.exists());
        session
            .approve(&request.id, AgentApprovalDecision::AllowOnce)
            .unwrap();
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "hello");
    }

    #[test]
    fn a_denied_file_write_never_touches_the_disk() {
        let workspace = tempfile::tempdir().unwrap();
        let mut session = start("write", request(Some(workspace.path().to_path_buf())));
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::ApprovalRequired { .. })
        });
        let AgentEvent::ApprovalRequired { request } = event else {
            unreachable!()
        };
        session
            .approve(&request.id, AgentApprovalDecision::Deny)
            .unwrap();
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
        assert!(!workspace.path().join("out.txt").exists());
    }

    #[test]
    fn a_write_outside_the_workspace_is_refused_before_approval() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let escape = outside.path().join("escape.txt");
        let script = format!("write-outside:{}", escape.display());
        let mut session = start(&script, request(Some(workspace.path().to_path_buf())));
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        let AgentEvent::TextDelta { text } = event else {
            unreachable!()
        };
        assert_eq!(text, "denied");
        assert!(!escape.exists());
    }

    #[test]
    fn a_resume_point_reopens_the_agent_session() {
        let mut first_request = request(None);
        first_request.resume = Some(crate::agent_adapter::AgentResumePoint {
            session_id: "acp-7".to_string(),
            checkpoint: Value::Null,
        });
        let mut session = start("resume", first_request);
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        assert_eq!(
            event,
            AgentEvent::TextDelta {
                text: "resumed".to_string()
            }
        );
        assert_eq!(
            session.resume_point().map(|point| point.session_id),
            Some("acp-7".to_string())
        );
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
    }

    #[test]
    fn cancel_is_acknowledged_by_the_agent() {
        let mut session = start("hang", request(None));
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Started { .. })
        });
        session.cancel().unwrap();
        // The mock answers the prompt with stopReason "cancelled" before exiting.
        let mut saw_cancelled = false;
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline && !saw_cancelled {
            match session.next_event(Duration::from_millis(200)) {
                Ok(Some(AgentEvent::Cancelled)) => saw_cancelled = true,
                Ok(Some(_)) | Ok(None) => {}
                Err(AgentAdapterError::Exited(_)) => break,
                Err(error) => panic!("unexpected ACP error: {error}"),
            }
        }
        assert!(saw_cancelled);
    }

    /// A real ACP agent, when the environment names one:
    /// `DELTA_ACP_TEST_SERVER='{"program":"...opencode-cli.exe","args":["acp"],"env":{...}}'`.
    /// The agent handshake (initialize + session/new) is the assertion; the prompt turn is
    /// cancelled because a real agent needs its own model credentials to answer.
    /// Kept opt-in so the normal suite stays hermetic.
    #[test]
    #[ignore = "needs a real ACP agent: set DELTA_ACP_TEST_SERVER to a JSON ProcessCommand"]
    fn a_real_acp_agent_handshakes() {
        let Some(raw) = std::env::var_os("DELTA_ACP_TEST_SERVER") else {
            eprintln!("skipped: DELTA_ACP_TEST_SERVER is not set");
            return;
        };
        let command: ProcessCommand =
            serde_json::from_str(&raw.to_string_lossy()).expect("DELTA_ACP_TEST_SERVER is JSON");
        let mut real = descriptor();
        real.id = "real-acp".to_string();
        let mut session = AcpAgentAdapter::new(real, command)
            .start(request(None))
            .expect("the real ACP agent accepted initialize and session/new");
        // Started is queued only after both setup requests succeeded.
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::Started { .. })
        });
        assert!(matches!(event, AgentEvent::Started { .. }));
        // Do not leave the nested agent running with a prompt it cannot answer.
        let _ = session.cancel();
    }

    /// A real ACP agent keeps its session history across a resume:
    /// `DELTA_ACP_TEST_SERVER` as above.
    #[test]
    #[ignore = "needs a real ACP agent: set DELTA_ACP_TEST_SERVER to a JSON ProcessCommand"]
    fn a_real_acp_session_resumes_with_its_history() {
        let Some(raw) = std::env::var_os("DELTA_ACP_TEST_SERVER") else {
            eprintln!("skipped: DELTA_ACP_TEST_SERVER is not set");
            return;
        };
        let command: ProcessCommand =
            serde_json::from_str(&raw.to_string_lossy()).expect("DELTA_ACP_TEST_SERVER is JSON");
        let mut real = descriptor();
        real.id = "real-acp".to_string();
        let mut first_request = request(None);
        first_request.prompt =
            "Remember the word ORANGE. Reply with exactly ACP-ONE and nothing else.".to_string();
        let mut first = AcpAgentAdapter::new(real.clone(), command.clone())
            .start(first_request)
            .expect("start the real ACP agent");
        next_until(&mut first, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
        let point = first
            .resume_point()
            .expect("the ACP session reports a resume point");
        drop(first);

        let mut second_request = request(None);
        second_request.prompt =
            "What word did I ask you to remember? Reply with the word only.".to_string();
        second_request.resume = Some(point);
        let mut second = AcpAgentAdapter::new(real, command)
            .start(second_request)
            .expect("resume the real ACP agent");
        let mut answer = String::new();
        loop {
            match second
                .next_event(Duration::from_secs(60))
                .expect("ACP event")
            {
                Some(AgentEvent::TextDelta { text }) => answer.push_str(&text),
                Some(AgentEvent::Completed { .. }) => break,
                Some(AgentEvent::Failed { error }) => panic!("the resumed agent failed: {error}"),
                Some(_) | None => {}
            }
        }
        eprintln!("the resumed agent answered: {answer:?}");
        assert!(answer.to_uppercase().contains("ORANGE"), "{answer}");
    }

    /// The controlled ACP child used by the tests above. It is ignored so a
    /// normal run never executes it, and inert unless the adapter set its marker.
    #[test]
    #[ignore = "child process for the ACP adapter contract tests"]
    fn mock_acp_child() {
        if std::env::var("DELTA_MOCK_ACP_CHILD").as_deref() != Ok("1") {
            return;
        }
        let script = std::env::var("DELTA_MOCK_ACP_SCRIPT").unwrap_or_default();
        let mut out = std::io::stderr();
        let mut send = |message: Value| {
            let _ = writeln!(out, "{}", serde_json::to_string(&message).unwrap());
            let _ = out.flush();
        };
        let mut prompt_id: Option<Value> = None;
        let mut waiting_for: Option<String> = None;
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let method = message
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let id = message.get("id").cloned();
            match method.as_str() {
                "initialize" => {
                    send(
                        json!({"jsonrpc": "2.0", "id": id, "result": {"protocolVersion": 1, "agentCapabilities": {}}}),
                    );
                }
                "session/new" => {
                    send(json!({"jsonrpc": "2.0", "id": id, "result": {"sessionId": "acp-1"}}));
                }
                "session/resume" => {
                    let session = message
                        .get("params")
                        .and_then(|params| params.get("sessionId"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if session == "acp-7" {
                        // Prove the resumed session was reopened, not created anew.
                        send(
                            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "resumed"}}}}),
                        );
                        send(json!({"jsonrpc": "2.0", "id": id, "result": {}}));
                    } else {
                        send(
                            json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32602, "message": "unknown session"}}),
                        );
                    }
                }
                "session/prompt" => {
                    prompt_id = id;
                    if script == "complete" {
                        send(
                            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "acp-1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hello"}}}
                            }),
                        );
                        send(
                            json!({"jsonrpc": "2.0", "id": prompt_id, "result": {"stopReason": "end_turn"}}),
                        );
                        prompt_id = None;
                    } else if script == "permission" {
                        waiting_for = Some("perm-1".to_string());
                        send(json!({
                            "jsonrpc": "2.0", "id": "perm-1", "method": "session/request_permission",
                            "params": {
                                "sessionId": "acp-1",
                                "toolCall": {"toolCallId": "tc-1", "title": "write_file", "rawInput": {"path": "a.txt"}},
                                "options": [
                                    {"optionId": "allow-1", "name": "Allow", "kind": "allow_once"},
                                    {"optionId": "deny-1", "name": "Deny", "kind": "reject_once"}
                                ]
                            }
                        }));
                    } else if script == "read" || script.starts_with("read-outside:") {
                        let path = if let Some(rest) = script.strip_prefix("read-outside:") {
                            rest.to_string()
                        } else {
                            let cwd = std::env::current_dir().unwrap();
                            cwd.join("notes.txt").display().to_string()
                        };
                        waiting_for = Some("fs-1".to_string());
                        send(
                            json!({"jsonrpc": "2.0", "id": "fs-1", "method": "fs/read_text_file", "params": {"sessionId": "acp-1", "path": path}}),
                        );
                    } else if script == "write" || script.starts_with("write-outside:") {
                        let path = if let Some(rest) = script.strip_prefix("write-outside:") {
                            rest.to_string()
                        } else {
                            std::env::current_dir()
                                .unwrap()
                                .join("out.txt")
                                .display()
                                .to_string()
                        };
                        waiting_for = Some("fs-write-1".to_string());
                        send(
                            json!({"jsonrpc": "2.0", "id": "fs-write-1", "method": "fs/write_text_file", "params": {"sessionId": "acp-1", "path": path, "content": "hello"}}),
                        );
                    } else if script == "resume" {
                        if let Some(id) = prompt_id.take() {
                            send(
                                json!({"jsonrpc": "2.0", "id": id, "result": {"stopReason": "end_turn"}}),
                            );
                        }
                    } else if script == "artifact" {
                        send(
                            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "acp-1", "update": {"sessionUpdate": "artifactUpdate", "artifact": {"artifact_id": "a1", "parts": [{"raw": "UEs=", "filename": "report.docx", "mediaType": "application/x-test"}]}}}}),
                        );
                        if let Some(id) = prompt_id.take() {
                            send(
                                json!({"jsonrpc": "2.0", "id": id, "result": {"stopReason": "end_turn"}}),
                            );
                        }
                    } else if script == "hang" {
                        // Wait for session/cancel.
                    }
                }
                "session/cancel" => {
                    if let Some(id) = prompt_id.take() {
                        send(
                            json!({"jsonrpc": "2.0", "id": id, "result": {"stopReason": "cancelled"}}),
                        );
                    }
                    return;
                }
                "" => {
                    if let Some(expected) = waiting_for.take() {
                        // Request ids are echoed verbatim; compare them as JSON values
                        // so a string id is not confused with its quoted rendering.
                        let matches = id.as_ref() == Some(&Value::String(expected.clone()));
                        if matches && expected == "perm-1" {
                            send(
                                json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "acp-1", "update": {"sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "completed", "title": "write_file"}}}),
                            );
                            if let Some(id) = prompt_id.take() {
                                send(
                                    json!({"jsonrpc": "2.0", "id": id, "result": {"stopReason": "end_turn"}}),
                                );
                            }
                        } else if matches && expected == "fs-1" {
                            let text = message
                                .get("result")
                                .and_then(|result| result.get("content"))
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .or_else(|| {
                                    message
                                        .get("error")
                                        .and_then(|error| error.get("message"))
                                        .and_then(Value::as_str)
                                        .map(str::to_string)
                                })
                                .unwrap_or_default();
                            send(
                                json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "acp-1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}}),
                            );
                            if let Some(id) = prompt_id.take() {
                                send(
                                    json!({"jsonrpc": "2.0", "id": id, "result": {"stopReason": "end_turn"}}),
                                );
                            }
                        } else if matches && expected == "fs-write-1" {
                            let text = if message.get("error").is_some() {
                                "denied"
                            } else {
                                "written"
                            };
                            send(
                                json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "acp-1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}}),
                            );
                            if let Some(id) = prompt_id.take() {
                                send(
                                    json!({"jsonrpc": "2.0", "id": id, "result": {"stopReason": "end_turn"}}),
                                );
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
}
