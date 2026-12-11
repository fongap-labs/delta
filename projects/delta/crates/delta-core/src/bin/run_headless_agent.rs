//! Headless product shell for the Delta Core runtime.
//!
//! This entry point proves the authoritative Rust core can be driven without
//! Tauri: it opens the same `CoreControlPlane`, runs the same self-test and
//! starts the same `RuntimeHost`. It only uses the public `delta_core` API.
//!
//! Events are emitted as JSON Lines on stdout. The final summary is a single
//! JSON object, so a supervisor can consume the stream without parsing text.

use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use delta_core::{default_state_dir, CoreControlPlane, EventSink, RuntimeStartRequest};
use serde_json::{json, Value};
use uuid::Uuid;

const DEFAULT_TIMEOUT_SECONDS: u64 = 900;
const MAX_TIMEOUT_SECONDS: u64 = 86_400;
const CANCEL_GRACE: Duration = Duration::from_secs(5);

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
}

struct CommonArgs {
    state_dir: Option<PathBuf>,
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
    let plane = CoreControlPlane::open(&state_dir).map_err(|error| (1, error))?;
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

    let (tx, rx) = mpsc::channel();
    let sink = Arc::new(JsonLineSink {
        is_quiet: args.is_quiet,
        tx: Mutex::new(tx),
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
}

impl EventSink for JsonLineSink {
    fn emit(&self, frame: Value) -> Result<(), String> {
        if !self.is_quiet {
            let mut stdout = io::stdout().lock();
            writeln!(stdout, "{frame}").map_err(|error| error.to_string())?;
            stdout.flush().map_err(|error| error.to_string())?;
        }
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
  delta-headless help
  delta-headless version

Self-test opens the core against a temporary state directory by default,
checks its authorities and native read capability, and never uses the network.

Run options:
  --state-dir <dir>   State directory (default: DELTA_STATE_DIR or platform config dir)
  --session <id>      Session to use (default: a new headless-<uuid> session)
  --model <id>        Routed model id (default: the configured default model)
  --workspace <dir>   Workspace boundary for tools
  --timeout <secs>    Cancel and exit after this many seconds (default: 900, max: 86400)
  --plan              Start in plan mode (read-only until a plan is approved)
  --quiet             Do not print runtime event frames
  --json              Print only the final summary (implies --quiet)
  -h, --help          Show this help

The run command is unattended: approval, question, directory and plan requests
are parked in the Inbox. Resolve them from Delta, or let the timeout cancel the run.
Runtime events are JSON Lines on stdout. The last line is a JSON summary.

Exit codes: 0 completed, 1 failed or refused, 2 usage, 3 timed out or cancelled."
    );
}
