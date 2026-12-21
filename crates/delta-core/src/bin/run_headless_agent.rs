//! Headless product shell for the Delta Core runtime.
//!
//! This entry point proves the authoritative Rust core can be driven without
//! Tauri: it opens the same `CoreControlPlane`, runs the same self-test and
//! starts the same `RuntimeHost`. It only uses the public `delta_core` API.
//!
//! Events are emitted as JSON Lines on stdout. The final summary is a single
//! JSON object, so a supervisor can consume the stream without parsing text.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use delta_core::headless_control::{
    control_operation, secrets_match, EventHub, HeadlessHttpServer,
};
use delta_core::{default_state_dir, CoreControlPlane, EventSink, RuntimeStartRequest};
use serde_json::{json, Value};
use uuid::Uuid;

const DEFAULT_TIMEOUT_SECONDS: u64 = 900;
const MAX_TIMEOUT_SECONDS: u64 = 86_400;
const CANCEL_GRACE: Duration = Duration::from_secs(5);
const DEFAULT_CONTROL_BIND: &str = "127.0.0.1";
const MAX_CONTROL_REQUEST_BYTES: u64 = 64 * 1024;
const MAX_CONTROL_CONNECTIONS: usize = 16;
const CONTROL_IO_TIMEOUT: Duration = Duration::from_secs(5);

type CliResult<T> = Result<T, (i32, String)>;

fn main() {
    match run() {
        Ok(code) => std::process::exit(code),
        Err((code, error)) => {
            eprintln!("delta-headless: {error}");
            std::process::exit(code);
        }
    }
}

enum Cli {
    Help,
    Version,
    SelfTest(CommonArgs),
    Run(RunArgs),
    Serve(ServeArgs),
    Inbox(InboxArgs),
}

struct CommonArgs {
    state_dir: Option<PathBuf>,
}

enum InboxAction {
    List,
    Resolve { id: String, resolution: String },
}

struct InboxArgs {
    action: InboxAction,
    control: Option<String>,
    token: Option<String>,
    state_dir: Option<PathBuf>,
    session: Option<String>,
    state: Option<String>,
}

struct RunArgs {
    state_dir: Option<PathBuf>,
    session: Option<String>,
    model: Option<String>,
    workspace: Option<String>,
    timeout: Duration,
    is_plan: bool,
    is_quiet: bool,
    prompt: String,
    control_port: Option<u16>,
    control_bind: String,
    control_token: Option<String>,
    http_port: Option<u16>,
    http_bind: String,
    http_token: Option<String>,
    is_remote_allowed: bool,
}

/// A long-running control-plane process, for containers and remote shells.
struct ServeArgs {
    state_dir: Option<PathBuf>,
    http_port: u16,
    http_bind: String,
    http_token: Option<String>,
    is_remote_allowed: bool,
    /// Stop after this many seconds; `None` serves until killed.
    seconds: Option<u64>,
}

fn run() -> CliResult<i32> {
    match parse_cli()? {
        Cli::Help => {
            print_help();
            Ok(0)
        }
        Cli::Version => {
            println!("delta-headless {}", env!("CARGO_PKG_VERSION"));
            Ok(0)
        }
        Cli::SelfTest(args) => self_test(&args),
        Cli::Run(args) => run_task(args),
        Cli::Serve(args) => run_serve(args),
        Cli::Inbox(args) => run_inbox(args),
    }
}

fn parse_cli() -> CliResult<Cli> {
    let mut args = std::env::args().skip(1);
    let Some(command) = args.next() else {
        return Ok(Cli::Help);
    };
    let rest: Vec<String> = args.collect();
    match command.as_str() {
        "help" | "-h" | "--help" => Ok(Cli::Help),
        "version" | "--version" => Ok(Cli::Version),
        "self-test" => parse_self_test(&rest),
        "run" => parse_run(&rest),
        "serve" => parse_serve(&rest),
        "inbox" => parse_inbox(&rest),
        other => usage(format!(
            "unknown command `{other}`; run `delta-headless help`"
        )),
    }
}

fn parse_self_test(args: &[String]) -> CliResult<Cli> {
    let mut state_dir = None;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--state-dir" => state_dir = Some(PathBuf::from(take_value(args, &mut index)?)),
            "--help" | "-h" => return Ok(Cli::Help),
            other => return usage(format!("unknown self-test option `{other}`")),
        }
        index += 1;
    }
    Ok(Cli::SelfTest(CommonArgs { state_dir }))
}

fn parse_run(args: &[String]) -> CliResult<Cli> {
    let mut state_dir = None;
    let mut session = None;
    let mut model = None;
    let mut workspace = None;
    let mut timeout = Duration::from_secs(DEFAULT_TIMEOUT_SECONDS);
    let mut is_plan = false;
    let mut is_quiet = false;
    let mut prompt_parts = Vec::new();
    let mut index = 0;
    let mut is_positional_only = false;
    let mut control_port = None;
    let mut control_bind = DEFAULT_CONTROL_BIND.to_string();
    let mut control_token = None;
    let mut http_port = None;
    let mut http_bind = DEFAULT_CONTROL_BIND.to_string();
    let mut http_token = None;
    let mut is_remote_allowed = false;
    while index < args.len() {
        let arg = args[index].as_str();
        if is_positional_only {
            prompt_parts.push(arg.to_string());
            index += 1;
            continue;
        }
        match arg {
            "--" => is_positional_only = true,
            "--state-dir" => state_dir = Some(PathBuf::from(take_value(args, &mut index)?)),
            "--session" => session = Some(take_value(args, &mut index)?),
            "--model" => model = Some(take_value(args, &mut index)?),
            "--workspace" => workspace = Some(take_value(args, &mut index)?),
            "--timeout" => {
                let raw = take_value(args, &mut index)?;
                let seconds: u64 = raw
                    .parse()
                    .map_err(|_| (2, "--timeout must be a whole number of seconds".to_string()))?;
                if seconds == 0 || seconds > MAX_TIMEOUT_SECONDS {
                    return usage(format!(
                        "--timeout must be between 1 and {MAX_TIMEOUT_SECONDS} seconds"
                    ));
                }
                timeout = Duration::from_secs(seconds);
            }
            "--plan" => is_plan = true,
            "--quiet" => is_quiet = true,
            "--json" => is_quiet = true,
            "--control-port" => {
                let raw = take_value(args, &mut index)?;
                control_port = Some(
                    raw.parse::<u16>()
                        .map_err(|_| (2, "--control-port must be a TCP port".to_string()))?,
                );
            }
            "--control-bind" => control_bind = take_value(args, &mut index)?,
            "--control-token" => control_token = Some(take_value(args, &mut index)?),
            "--http-port" => {
                let raw = take_value(args, &mut index)?;
                http_port = Some(
                    raw.parse::<u16>()
                        .map_err(|_| (2, "--http-port must be a TCP port".to_string()))?,
                );
            }
            "--http-bind" => http_bind = take_value(args, &mut index)?,
            "--http-token" => http_token = Some(take_value(args, &mut index)?),
            "--allow-remote" => is_remote_allowed = true,
            "--help" | "-h" => return Ok(Cli::Help),
            other if other.starts_with('-') => {
                return usage(format!("unknown run option `{other}`"))
            }
            other => prompt_parts.push(other.to_string()),
        }
        index += 1;
    }
    Ok(Cli::Run(RunArgs {
        state_dir,
        session,
        model,
        workspace,
        timeout,
        is_plan,
        is_quiet,
        prompt: prompt_parts.join(" "),
        control_port,
        control_bind,
        control_token,
        http_port,
        http_bind,
        http_token,
        is_remote_allowed,
    }))
}

fn parse_serve(args: &[String]) -> CliResult<Cli> {
    let mut state_dir = None;
    let mut http_port = None;
    let mut http_bind = DEFAULT_CONTROL_BIND.to_string();
    let mut http_token = None;
    let mut is_remote_allowed = false;
    let mut seconds = None;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--state-dir" => state_dir = Some(PathBuf::from(take_value(args, &mut index)?)),
            "--http-port" => {
                let raw = take_value(args, &mut index)?;
                http_port = Some(
                    raw.parse::<u16>()
                        .map_err(|_| (2, "--http-port must be a TCP port".to_string()))?,
                );
            }
            "--http-bind" => http_bind = take_value(args, &mut index)?,
            "--http-token" => http_token = Some(take_value(args, &mut index)?),
            "--allow-remote" => is_remote_allowed = true,
            "--seconds" => {
                let raw = take_value(args, &mut index)?;
                seconds = Some(
                    raw.parse::<u64>()
                        .map_err(|_| (2, "--seconds must be a whole number".to_string()))?,
                );
            }
            "--help" | "-h" => return Ok(Cli::Help),
            other => return usage(format!("unknown serve option `{other}`")),
        }
        index += 1;
    }
    let http_port = http_port.ok_or_else(|| (2, "serve needs --http-port".to_string()))?;
    Ok(Cli::Serve(ServeArgs {
        state_dir,
        http_port,
        http_bind,
        http_token,
        is_remote_allowed,
        seconds,
    }))
}

fn parse_inbox(args: &[String]) -> CliResult<Cli> {
    let Some(action) = args.first() else {
        return usage("inbox needs `list` or `resolve`");
    };
    let mut control = None;
    let mut token = None;
    let mut state_dir = None;
    let mut session = None;
    let mut state = None;
    let mut positionals = Vec::new();
    let mut index = 1;
    let mut is_positional_only = false;
    while index < args.len() {
        let arg = args[index].as_str();
        if is_positional_only {
            positionals.push(arg.to_string());
            index += 1;
            continue;
        }
        match arg {
            "--" => is_positional_only = true,
            "--control" => control = Some(take_value(args, &mut index)?),
            "--token" => token = Some(take_value(args, &mut index)?),
            "--state-dir" => state_dir = Some(PathBuf::from(take_value(args, &mut index)?)),
            "--session" => session = Some(take_value(args, &mut index)?),
            "--state" => state = Some(take_value(args, &mut index)?),
            "--help" | "-h" => return Ok(Cli::Help),
            other if other.starts_with('-') => {
                return usage(format!("unknown inbox option `{other}`"))
            }
            other => positionals.push(other.to_string()),
        }
        index += 1;
    }
    let action = match action.as_str() {
        "list" => {
            if !positionals.is_empty() {
                return usage("inbox list takes no positional arguments");
            }
            InboxAction::List
        }
        "resolve" => {
            if positionals.len() != 2 {
                return usage("inbox resolve needs an item id and a resolution");
            }
            InboxAction::Resolve {
                id: positionals[0].clone(),
                resolution: positionals[1].clone(),
            }
        }
        other => return usage(format!("unknown inbox action `{other}`")),
    };
    Ok(Cli::Inbox(InboxArgs {
        action,
        control,
        token,
        state_dir,
        session,
        state,
    }))
}

fn take_value(args: &[String], index: &mut usize) -> CliResult<String> {
    let name = args[*index].clone();
    *index += 1;
    args.get(*index)
        .cloned()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| (2, format!("{name} needs a value")))
}

/// A bind address that stays on this machine.
fn is_loopback_bind(bind: &str) -> bool {
    match bind.parse::<std::net::IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => bind.eq_ignore_ascii_case("localhost"),
    }
}

fn self_test(args: &CommonArgs) -> CliResult<i32> {
    let (state_dir, is_temporary) = match &args.state_dir {
        Some(path) => (path.clone(), false),
        None => (
            std::env::temp_dir().join(format!("delta-headless-self-test-{}", Uuid::new_v4())),
            true,
        ),
    };
    let result = (|| -> Result<(), String> {
        let plane = CoreControlPlane::open(&state_dir)?;
        plane.portable_self_test()
    })();
    if is_temporary {
        let _ = std::fs::remove_dir_all(&state_dir);
    }
    result.map_err(|error| (1, error))?;
    println!(
        "{}",
        json!({
            "ok": true,
            "command": "self-test",
            "stateDir": state_dir.to_string_lossy(),
        })
    );
    Ok(0)
}

fn run_task(mut args: RunArgs) -> CliResult<i32> {
    if args.prompt.trim().is_empty() {
        let mut stdin = String::new();
        io::stdin()
            .read_to_string(&mut stdin)
            .map_err(|error| (1, format!("could not read stdin: {error}")))?;
        args.prompt = stdin;
    }
    if args.prompt.trim().is_empty() {
        return usage("a prompt is required; pass it as an argument or on stdin");
    }

    let state_dir = args.state_dir.clone().unwrap_or_else(default_state_dir);
    let plane = Arc::new(CoreControlPlane::open(&state_dir).map_err(|error| (1, error))?);
    let model_id = match args
        .model
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        Some(model) => model.to_string(),
        None => {
            let model = plane.default_model_id().map_err(|error| (1, error))?;
            if model.trim().is_empty() {
                return failure(
                    "no model is configured; pass --model or set a default endpoint in Delta",
                );
            }
            model
        }
    };
    let session_id = args
        .session
        .clone()
        .unwrap_or_else(|| format!("headless-{}", Uuid::new_v4()));
    let workspace = args.workspace.clone();
    plane
        .ensure_session(&session_id, workspace.as_deref(), &model_id)
        .map_err(|error| (1, error))?;
    let unattended = plane
        .set_unattended(&session_id, true)
        .map_err(|error| (1, error))?;
    if unattended.get("ok").and_then(Value::as_bool) != Some(true) {
        return failure(format!(
            "could not mark session {session_id} unattended; its run would wait forever"
        ));
    }

    // The control plane speaks plain HTTP with a bearer token. Loopback is the
    // only default; anything reachable from the network must be an explicit choice.
    if !args.is_remote_allowed
        && ((args.control_port.is_some() && !is_loopback_bind(&args.control_bind))
            || (args.http_port.is_some() && !is_loopback_bind(&args.http_bind)))
    {
        return usage(
            "only loopback control binds are allowed unless --allow-remote is given".to_string(),
        );
    }

    let _control = match args.control_port {
        Some(port) => {
            let token = args
                .control_token
                .clone()
                .or_else(|| std::env::var("DELTA_HEADLESS_CONTROL_TOKEN").ok())
                .filter(|value| !value.is_empty())
                .ok_or_else(|| {
                    (
                        2,
                        "control requires --control-token or DELTA_HEADLESS_CONTROL_TOKEN"
                            .to_string(),
                    )
                })?;
            let address = format!("{}:{port}", args.control_bind);
            let server =
                ControlServer::start(plane.clone(), &address, token).map_err(|error| (1, error))?;
            eprintln!(
                "delta-headless: control listening on {} (inbox resolve requires the token)",
                server.address()
            );
            Some(server)
        }
        None => None,
    };

    let hub = Arc::new(EventHub::default());
    let _http = match args.http_port {
        Some(port) => {
            let token = args
                .http_token
                .clone()
                .or_else(|| std::env::var("DELTA_HEADLESS_HTTP_TOKEN").ok())
                .filter(|value| !value.is_empty())
                .ok_or_else(|| {
                    (
                        2,
                        "HTTP control requires --http-token or DELTA_HEADLESS_HTTP_TOKEN"
                            .to_string(),
                    )
                })?;
            let address = format!("{}:{port}", args.http_bind);
            let server = HeadlessHttpServer::start(plane.clone(), hub.clone(), &address, token)
                .map_err(|error| (1, error))?;
            eprintln!(
                "delta-headless: HTTP control listening on {} (bearer token required)",
                server.address()
            );
            Some(server)
        }
        None => None,
    };

    let (tx, rx) = mpsc::channel();
    let sink = Arc::new(JsonLineSink {
        is_quiet: args.is_quiet,
        tx: Mutex::new(tx),
        hub: hub.clone(),
    });
    let started = plane.start_runtime(
        RuntimeStartRequest {
            session_id: session_id.clone(),
            model_id,
            user_input: args.prompt,
            workspace,
            attachments: None,
            skill: None,
            mode: if args.is_plan {
                Some("plan".to_string())
            } else {
                None
            },
            max_iterations: None,
            max_retries: None,
            source: Some(json!({"transport": "headless"})),
            resume: None,
        },
        sink,
    );
    if started.get("ok").and_then(Value::as_bool) != Some(true) {
        return failure(
            started
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("the runtime refused the run")
                .to_string(),
        );
    }
    let run_id = started
        .get("runId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    eprintln!("delta-headless: session {session_id}, run {run_id}");

    match wait_for_end(&rx, args.timeout) {
        WaitOutcome::Finished(status) => {
            let is_ok = status == "completed";
            println!(
                "{}",
                json!({
                    "ok": is_ok,
                    "command": "run",
                    "stateDir": state_dir.to_string_lossy(),
                    "sessionId": session_id,
                    "runId": run_id,
                    "status": status,
                })
            );
            Ok(if is_ok { 0 } else { 1 })
        }
        WaitOutcome::TimedOut => {
            let _ = plane.runtime_cancel(&session_id);
            let _ = wait_for_end(&rx, CANCEL_GRACE);
            println!(
                "{}",
                json!({
                    "ok": false,
                    "command": "run",
                    "stateDir": state_dir.to_string_lossy(),
                    "sessionId": session_id,
                    "runId": run_id,
                    "status": "timed_out",
                })
            );
            Ok(3)
        }
        WaitOutcome::Disconnected => {
            failure("the runtime event stream closed before the run finished")
        }
    }
}

fn run_serve(args: ServeArgs) -> CliResult<i32> {
    if !args.is_remote_allowed && !is_loopback_bind(&args.http_bind) {
        return usage(
            "only loopback control binds are allowed unless --allow-remote is given".to_string(),
        );
    }
    let token = args
        .http_token
        .clone()
        .or_else(|| std::env::var("DELTA_HEADLESS_HTTP_TOKEN").ok())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            (
                2,
                "serve requires --http-token or DELTA_HEADLESS_HTTP_TOKEN".to_string(),
            )
        })?;
    let state_dir = args.state_dir.clone().unwrap_or_else(default_state_dir);
    let plane = Arc::new(CoreControlPlane::open(&state_dir).map_err(|error| (1, error))?);
    let hub = Arc::new(EventHub::default());
    let address = format!("{}:{}", args.http_bind, args.http_port);
    let server =
        HeadlessHttpServer::start(plane, hub, &address, token).map_err(|error| (1, error))?;
    println!(
        "{}",
        json!({
            "ok": true,
            "command": "serve",
            "address": server.address().to_string(),
            "stateDir": state_dir.to_string_lossy(),
        })
    );
    let deadline = args
        .seconds
        .map(|seconds| Instant::now() + Duration::from_secs(seconds));
    loop {
        if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    drop(server);
    Ok(0)
}

fn run_inbox(args: InboxArgs) -> CliResult<i32> {
    if let InboxAction::List = args.action {
        if args.control.is_none() {
            let state_dir = args.state_dir.clone().unwrap_or_else(default_state_dir);
            let plane = CoreControlPlane::open(&state_dir).map_err(|error| (1, error))?;
            let items = plane.list_inbox(args.session.as_deref(), args.state.as_deref());
            println!(
                "{}",
                serde_json::to_string_pretty(&items)
                    .map_err(|error| (1, format!("could not encode inbox: {error}")))?
            );
            return Ok(0);
        }
    }
    let control = args.control.clone().ok_or_else(|| {
        (
            2,
            "inbox resolve requires --control <host:port> of a running headless task".to_string(),
        )
    })?;
    let token = args
        .token
        .clone()
        .or_else(|| std::env::var("DELTA_HEADLESS_CONTROL_TOKEN").ok())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            (
                2,
                "inbox requires --token or DELTA_HEADLESS_CONTROL_TOKEN".to_string(),
            )
        })?;
    let request = match &args.action {
        InboxAction::List => json!({
            "op": "inbox.list",
            "session": args.session,
            "state": args.state,
        }),
        InboxAction::Resolve { id, resolution } => json!({
            "op": "inbox.resolve",
            "id": id,
            "resolution": resolution,
        }),
    };
    let response = send_control_request(&control, &token, &request).map_err(|error| (1, error))?;
    println!(
        "{}",
        serde_json::to_string_pretty(&response)
            .map_err(|error| (1, format!("could not encode response: {error}")))?
    );
    let is_ok = response.get("ok").and_then(Value::as_bool) == Some(true);
    Ok(if is_ok { 0 } else { 1 })
}

fn send_control_request(address: &str, token: &str, request: &Value) -> Result<Value, String> {
    let mut stream = TcpStream::connect(address)
        .map_err(|error| format!("could not connect to control {address}: {error}"))?;
    stream
        .set_read_timeout(Some(CONTROL_IO_TIMEOUT))
        .map_err(|error| error.to_string())?;
    stream
        .set_write_timeout(Some(CONTROL_IO_TIMEOUT))
        .map_err(|error| error.to_string())?;
    let mut payload = request.clone();
    payload["token"] = json!(token);
    let mut text = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
    text.push('\n');
    stream
        .write_all(text.as_bytes())
        .map_err(|error| error.to_string())?;
    stream.flush().map_err(|error| error.to_string())?;
    let mut reader = BufReader::new(stream.try_clone().map_err(|error| error.to_string())?);
    let mut line = String::new();
    reader
        .read_line(&mut line)
        .map_err(|error| format!("control response failed: {error}"))?;
    if line.trim().is_empty() {
        return Err("control closed without a response".to_string());
    }
    serde_json::from_str(&line).map_err(|error| format!("invalid control response: {error}"))
}

struct ControlServer {
    address: std::net::SocketAddr,
    shutdown: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<()>>,
}

impl ControlServer {
    fn start(plane: Arc<CoreControlPlane>, address: &str, token: String) -> Result<Self, String> {
        let listener = TcpListener::bind(address)
            .map_err(|error| format!("could not bind control {address}: {error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        let address = listener.local_addr().map_err(|error| error.to_string())?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let thread_shutdown = shutdown.clone();
        let token = Arc::new(token);
        let active = Arc::new(AtomicUsize::new(0));
        let join = thread::Builder::new()
            .name("delta-headless-control".to_string())
            .spawn(move || {
                while !thread_shutdown.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            if active.fetch_add(1, Ordering::Relaxed) >= MAX_CONTROL_CONNECTIONS {
                                active.fetch_sub(1, Ordering::Relaxed);
                                let _ = respond_control(
                                    &mut stream,
                                    &json!({"ok": false, "error": "too many connections"}),
                                );
                                continue;
                            }
                            let plane = plane.clone();
                            let token = token.clone();
                            let active = active.clone();
                            let _ = thread::Builder::new()
                                .name("delta-headless-request".to_string())
                                .spawn(move || {
                                    let _ = handle_control_connection(stream, &plane, &token);
                                    active.fetch_sub(1, Ordering::Relaxed);
                                });
                        }
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(25));
                        }
                        Err(_) => break,
                    }
                }
            })
            .map_err(|error| format!("could not start control thread: {error}"))?;
        Ok(Self {
            address,
            shutdown,
            join: Some(join),
        })
    }

    fn address(&self) -> std::net::SocketAddr {
        self.address
    }
}

impl Drop for ControlServer {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn handle_control_connection(
    mut stream: TcpStream,
    plane: &CoreControlPlane,
    token: &str,
) -> Result<(), String> {
    stream
        .set_read_timeout(Some(CONTROL_IO_TIMEOUT))
        .map_err(|error| error.to_string())?;
    stream
        .set_write_timeout(Some(CONTROL_IO_TIMEOUT))
        .map_err(|error| error.to_string())?;
    let reader = BufReader::new(stream.try_clone().map_err(|error| error.to_string())?);
    let mut line = String::new();
    reader
        .take(MAX_CONTROL_REQUEST_BYTES + 1)
        .read_line(&mut line)
        .map_err(|error| error.to_string())?;
    if line.len() as u64 > MAX_CONTROL_REQUEST_BYTES {
        return respond_control(
            &mut stream,
            &json!({"ok": false, "error": "request too large"}),
        );
    }
    let request: Value = match serde_json::from_str(&line) {
        Ok(request) => request,
        Err(_) => {
            return respond_control(
                &mut stream,
                &json!({"ok": false, "error": "invalid JSON request"}),
            )
        }
    };
    let is_authorized = request
        .get("token")
        .and_then(Value::as_str)
        .is_some_and(|provided| secrets_match(token, provided));
    if !is_authorized {
        return respond_control(&mut stream, &json!({"ok": false, "error": "unauthorized"}));
    }
    let response = control_operation(plane, &request);
    respond_control(&mut stream, &response)
}

fn respond_control(stream: &mut TcpStream, response: &Value) -> Result<(), String> {
    let mut text = serde_json::to_string(response).map_err(|error| error.to_string())?;
    text.push('\n');
    stream
        .write_all(text.as_bytes())
        .map_err(|error| error.to_string())?;
    stream.flush().map_err(|error| error.to_string())
}

enum WaitOutcome {
    Finished(String),
    TimedOut,
    Disconnected,
}

fn wait_for_end(rx: &Receiver<Value>, timeout: Duration) -> WaitOutcome {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return WaitOutcome::TimedOut;
        }
        match rx.recv_timeout(remaining) {
            Ok(frame) => match frame.get("type").and_then(Value::as_str) {
                Some("turn_end") => {
                    let status = frame
                        .pointer("/payload/status")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown");
                    return WaitOutcome::Finished(status.to_string());
                }
                Some("permission_required") => eprintln!(
                    "delta-headless: approval required; the run is parked in the Inbox until the timeout"
                ),
                Some("directory_requested") | Some("question_requested") => eprintln!(
                    "delta-headless: the run is waiting for a human response; it stays parked until the timeout"
                ),
                Some("plan_proposed") => eprintln!(
                    "delta-headless: a plan is waiting for approval; it stays parked until the timeout"
                ),
                _ => {}
            },
            Err(RecvTimeoutError::Timeout) => return WaitOutcome::TimedOut,
            Err(RecvTimeoutError::Disconnected) => return WaitOutcome::Disconnected,
        }
    }
}

struct JsonLineSink {
    is_quiet: bool,
    tx: Mutex<Sender<Value>>,
    hub: Arc<EventHub>,
}

impl EventSink for JsonLineSink {
    fn emit(&self, frame: Value) -> Result<(), String> {
        if !self.is_quiet {
            let mut stdout = io::stdout().lock();
            writeln!(stdout, "{frame}").map_err(|error| error.to_string())?;
            stdout.flush().map_err(|error| error.to_string())?;
        }
        self.hub.publish(frame.clone());
        let tx = self.tx.lock().unwrap_or_else(PoisonError::into_inner);
        tx.send(frame).map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn usage<T>(message: impl Into<String>) -> CliResult<T> {
    Err((2, message.into()))
}

fn failure<T>(message: impl Into<String>) -> CliResult<T> {
    Err((1, message.into()))
}

fn print_help() {
    println!(
        "\
Delta headless runtime

Usage:
  delta-headless self-test [--state-dir <dir>]
  delta-headless run [options] <prompt>
  delta-headless serve --http-port <n> [options]
  delta-headless inbox list [options]
  delta-headless inbox resolve --control <host:port> --token <token> <id> <resolution>
  delta-headless help
  delta-headless version

Self-test opens the core against a temporary state directory by default,
checks its authorities and native read capability, and never uses the network.

Serve options (long-running control plane, for containers and remote shells):
  --http-port <n>     HTTP/SSE control port (0 lets the OS choose)
  --http-bind <ip>    Bind address (default: 127.0.0.1; non-loopback needs --allow-remote)
  --http-token <t>    Bearer token (or DELTA_HEADLESS_HTTP_TOKEN)
  --allow-remote      Allow a non-loopback bind (still token-protected)
  --seconds <n>       Stop after n seconds (default: serve until killed)
  --state-dir <dir>   State directory (default: DELTA_STATE_DIR or platform config dir)

Run options:
  --state-dir <dir>   State directory (default: DELTA_STATE_DIR or platform config dir)
  --session <id>      Session to use (default: a new headless-<uuid> session)
  --model <id>        Routed model id (default: the configured default model)
  --workspace <dir>   Workspace boundary for tools
  --timeout <secs>    Cancel and exit after this many seconds (default: 900, max: 86400)
  --plan              Start in plan mode (read-only until a plan is approved)
  --quiet             Do not print runtime event frames
  --json              Print only the final summary (implies --quiet)
  --control-port <n>  Listen on a local control port so another process can resolve Inbox items
  --control-bind <ip> Control bind address (default: 127.0.0.1; non-loopback needs --allow-remote and a token)
  --control-token <t> Control shared secret (or DELTA_HEADLESS_CONTROL_TOKEN)
  --http-port <n>     Listen on a local HTTP/SSE control port
  --http-bind <ip>    HTTP control bind address (default: 127.0.0.1; non-loopback needs --allow-remote)
  --http-token <t>    HTTP bearer token (or DELTA_HEADLESS_HTTP_TOKEN)
  --allow-remote      Allow a non-loopback control bind (still token-protected)
  -h, --help          Show this help

Inbox options:
  --control <host:port>  Control address of a running headless task
  --token <token>        Control shared secret (or DELTA_HEADLESS_CONTROL_TOKEN)
  --state-dir <dir>      Read the Inbox directly when --control is omitted
  --session <id>         Filter by session
  --state <state>        Filter by pending/resolved state

The run command is unattended: approval, question, directory and plan requests
are parked in the Inbox. With --control-port, another process can list and
resolve them without a desktop UI; --http-port serves the same operations over
HTTP and streams runtime events as SSE (GET /events, GET /inbox,
POST /inbox/<id>/resolve; every request needs the bearer token). Otherwise the
timeout cancels the run.
Runtime events are JSON Lines on stdout. The last line is a JSON summary.

Exit codes: 0 completed, 1 failed or refused, 2 usage, 3 timed out or cancelled."
    );
}

#[cfg(test)]
mod control_tests {
    use super::*;

    #[test]
    fn control_lists_inbox_and_rejects_bad_tokens() {
        let state = tempfile::tempdir().unwrap();
        let plane = Arc::new(CoreControlPlane::open(state.path()).unwrap());
        let server = ControlServer::start(plane, "127.0.0.1:0", "secret".to_string()).unwrap();
        let address = server.address().to_string();

        let listed =
            send_control_request(&address, "secret", &json!({"op": "inbox.list"})).unwrap();
        assert_eq!(listed["ok"], true);
        assert!(listed["items"].as_array().unwrap().is_empty());

        let denied = send_control_request(&address, "wrong", &json!({"op": "inbox.list"})).unwrap();
        assert_eq!(denied["ok"], false);
        assert_eq!(denied["error"], "unauthorized");

        let missing = send_control_request(
            &address,
            "secret",
            &json!({"op": "inbox.resolve", "id": "missing", "resolution": "allow"}),
        )
        .unwrap();
        assert_eq!(missing["ok"], false);
        assert!(missing["error"].as_str().unwrap().contains("not found"));
    }

    #[test]
    fn only_loopback_binds_are_allowed_without_an_explicit_remote_choice() {
        assert!(is_loopback_bind("127.0.0.1"));
        assert!(is_loopback_bind("127.8.9.10"));
        assert!(is_loopback_bind("::1"));
        assert!(is_loopback_bind("localhost"));
        assert!(!is_loopback_bind("0.0.0.0"));
        assert!(!is_loopback_bind("192.168.1.10"));
        assert!(!is_loopback_bind("example.com"));
    }
}
