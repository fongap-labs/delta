//! Protocol-neutral contract for external agent adapters.
//!
//! An adapter owns discovery, process/protocol mechanics and the typed event stream
//! of one agent runtime. It never owns Delta's permissions, workspace grants or
//! egress: an orchestrator that drives a session still routes every tool call,
//! approval and budget decision through Delta's trusted control plane.
//!
//! The contract is deliberately transport-agnostic: a concrete implementation may
//! speak a CLI, JSON-RPC, ACP or an official SDK. [`ProcessAgentAdapter`] is the
//! first implementation: a supervised child process exchanging JSON lines.
//!
//! Wire contract (JSON lines, one object per line):
//!
//! Parent to child ([`AgentCommand`]): `start`, `approve`, `cancel`, `resume`.
//! Child to parent ([`AgentEvent`]): `started`, `resumed`, `text_delta`,
//! `reasoning_delta`, `tool_proposed`, `approval_required`, `tool_finished`,
//! `usage`, `completed`, `failed`, `cancelled`.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Version of the adapter contract and of the JSON-lines process protocol.
pub const AGENT_ADAPTER_CONTRACT_VERSION: u32 = 1;

/// Longest a session waits for the child to exit after a cancel before killing it.
const CANCEL_GRACE: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentProtocol {
    Cli,
    JsonRpc,
    Acp,
    A2a,
    Sdk,
}

/// What an adapter can actually do. A mode the adapter cannot support must be
/// refused by the orchestrator, never emulated.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCapabilities {
    #[serde(default)]
    pub streaming: bool,
    #[serde(default)]
    pub cancel: bool,
    #[serde(default)]
    pub resume: bool,
    #[serde(default)]
    pub approvals: bool,
    #[serde(default)]
    pub tools: bool,
    #[serde(default)]
    pub budget: bool,
}

impl AgentCapabilities {
    /// Every capability `required` asks for that `self` does not declare, in a stable order.
    pub fn missing(&self, required: &Self) -> Vec<&'static str> {
        required
            .required_names()
            .into_iter()
            .filter(|name| !match *name {
                "streaming" => self.streaming,
                "cancel" => self.cancel,
                "resume" => self.resume,
                "approvals" => self.approvals,
                "tools" => self.tools,
                _ => self.budget,
            })
            .collect()
    }

    pub fn supports(&self, required: &Self) -> bool {
        self.missing(required).is_empty()
    }

    /// The names of the capabilities this value declares, in a stable order.
    pub fn required_names(&self) -> Vec<&'static str> {
        [
            (self.streaming, "streaming"),
            (self.cancel, "cancel"),
            (self.resume, "resume"),
            (self.approvals, "approvals"),
            (self.tools, "tools"),
            (self.budget, "budget"),
        ]
        .into_iter()
        .filter_map(|(is_set, name)| is_set.then_some(name))
        .collect()
    }
}

/// The discovery record of one adapter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentDescriptor {
    pub id: String,
    pub title: String,
    pub version: String,
    #[serde(default)]
    pub protocols: Vec<AgentProtocol>,
    #[serde(default)]
    pub capabilities: AgentCapabilities,
}

/// Limits an agent session may spend. Every field is optional; `None` means the
/// orchestrator set no limit for that resource.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentBudget {
    #[serde(default)]
    pub max_wall_ms: Option<u64>,
    #[serde(default)]
    pub max_tokens: Option<u64>,
    #[serde(default)]
    pub max_cost_micros: Option<u64>,
    #[serde(default)]
    pub max_tool_calls: Option<u64>,
}

/// What a session has spent so far. The agent process reports the counters; the
/// adapter fills in wall time from its own clock.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentBudgetUsage {
    #[serde(default)]
    pub wall_ms: u64,
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default)]
    pub cost_micros: u64,
    #[serde(default)]
    pub tool_calls: u64,
}

impl AgentBudgetUsage {
    pub fn tokens(&self) -> u64 {
        self.input_tokens + self.output_tokens
    }

    /// The first budget this usage exceeds, or `None` while it fits.
    pub fn exceeds(&self, budget: &AgentBudget) -> Option<&'static str> {
        if budget.max_tokens.is_some_and(|max| self.tokens() > max) {
            return Some("tokens");
        }
        if budget
            .max_cost_micros
            .is_some_and(|max| self.cost_micros > max)
        {
            return Some("cost");
        }
        if budget
            .max_tool_calls
            .is_some_and(|max| self.tool_calls > max)
        {
            return Some("tool_calls");
        }
        if budget.max_wall_ms.is_some_and(|max| self.wall_ms > max) {
            return Some("wall_time");
        }
        None
    }
}

/// A saved point an agent can continue from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentResumePoint {
    pub session_id: String,
    #[serde(default)]
    pub checkpoint: Value,
}

/// Everything an adapter needs to start one session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentStartRequest {
    pub session_id: String,
    #[serde(default)]
    pub workspace: Option<PathBuf>,
    pub prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub budget: AgentBudget,
    #[serde(default)]
    pub resume: Option<AgentResumePoint>,
    /// Opaque, protocol-neutral context; the adapter decides what its agent can use.
    #[serde(default)]
    pub context: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentApprovalRequest {
    pub id: String,
    pub tool: String,
    #[serde(default)]
    pub arguments: Value,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentApprovalDecision {
    AllowOnce,
    AllowAlways,
    Deny,
}

/// One frame of the agent event stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    Started {
        agent_id: String,
        session_id: String,
    },
    Resumed {
        session_id: String,
    },
    TextDelta {
        text: String,
    },
    ReasoningDelta {
        text: String,
    },
    ToolProposed {
        tool_call_id: String,
        name: String,
        arguments: Value,
    },
    ApprovalRequired {
        request: AgentApprovalRequest,
    },
    ToolFinished {
        tool_call_id: String,
        ok: bool,
        #[serde(default)]
        preview: Option<String>,
    },
    /// A binary artifact produced by the agent; `data` is base64.
    Artifact {
        filename: String,
        media_type: String,
        data: String,
    },
    /// Cumulative usage reported by the agent process.
    Usage {
        usage: AgentBudgetUsage,
    },
    Completed {
        final_text: String,
    },
    Failed {
        error: String,
    },
    Cancelled,
}

impl AgentEvent {
    fn is_terminal(&self) -> bool {
        matches!(
            self,
            AgentEvent::Completed { .. } | AgentEvent::Failed { .. } | AgentEvent::Cancelled
        )
    }
}

/// The parent-to-child side of the process protocol.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum AgentCommand {
    Start {
        request: Box<AgentStartRequest>,
    },
    Approve {
        approval_id: String,
        decision: AgentApprovalDecision,
    },
    Cancel,
    Resume,
}

#[derive(Debug)]
pub enum AgentAdapterError {
    UnknownAdapter(String),
    DuplicateAdapter(String),
    Spawn(String),
    Io(String),
    Protocol(String),
    Refused(String),
    /// The child ended without a terminal event; carries its exit code when known.
    Exited(Option<i32>),
}

impl fmt::Display for AgentAdapterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AgentAdapterError::UnknownAdapter(id) => write!(f, "unknown agent adapter: {id}"),
            AgentAdapterError::DuplicateAdapter(id) => write!(f, "duplicate agent adapter: {id}"),
            AgentAdapterError::Spawn(error) => {
                write!(f, "could not start the agent process: {error}")
            }
            AgentAdapterError::Io(error) => write!(f, "agent transport error: {error}"),
            AgentAdapterError::Protocol(error) => write!(f, "agent protocol error: {error}"),
            AgentAdapterError::Refused(error) => write!(f, "agent request refused: {error}"),
            AgentAdapterError::Exited(Some(code)) => {
                write!(f, "the agent process exited with code {code}")
            }
            AgentAdapterError::Exited(None) => write!(f, "the agent process exited"),
        }
    }
}

impl std::error::Error for AgentAdapterError {}

/// A live conversation with one external agent.
pub trait AgentSession: Send {
    fn session_id(&self) -> &str;
    /// The next event, or `None` when the timeout passed with no event.
    fn next_event(&mut self, timeout: Duration) -> Result<Option<AgentEvent>, AgentAdapterError>;
    fn approve(
        &mut self,
        approval_id: &str,
        decision: AgentApprovalDecision,
    ) -> Result<(), AgentAdapterError>;
    fn cancel(&mut self) -> Result<(), AgentAdapterError>;
    fn resume(&mut self) -> Result<(), AgentAdapterError>;

    /// A point another session can resume from, when the agent supports it.
    fn resume_point(&self) -> Option<AgentResumePoint> {
        None
    }
    fn budget(&self) -> &AgentBudget;
    fn usage(&self) -> AgentBudgetUsage;
}

/// One way to run an external agent.
pub trait AgentAdapter: Send + Sync {
    fn descriptor(&self) -> &AgentDescriptor;
    fn start(&self, request: AgentStartRequest)
        -> Result<Box<dyn AgentSession>, AgentAdapterError>;
}

/// The discovery surface: adapters register once and are looked up by id.
#[derive(Default)]
pub struct AgentAdapterRegistry {
    adapters: BTreeMap<String, Arc<dyn AgentAdapter>>,
}

impl AgentAdapterRegistry {
    pub fn register(&mut self, adapter: Arc<dyn AgentAdapter>) -> Result<(), AgentAdapterError> {
        let id = adapter.descriptor().id.clone();
        if self.adapters.insert(id.clone(), adapter).is_some() {
            return Err(AgentAdapterError::DuplicateAdapter(id));
        }
        Ok(())
    }

    /// Every registered adapter, ordered by id.
    pub fn discover(&self) -> Vec<AgentDescriptor> {
        self.adapters
            .values()
            .map(|adapter| adapter.descriptor().clone())
            .collect()
    }

    pub fn get(&self, id: &str) -> Option<Arc<dyn AgentAdapter>> {
        self.adapters.get(id).cloned()
    }
}

/// Which of the child's streams carries the JSON-lines event protocol.
///
/// Structured agent CLIs usually write events to stdout; a wrapped tool that
/// reserves stdout for its own output can speak the protocol on stderr instead.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventStream {
    #[default]
    Stdout,
    Stderr,
}

/// A command line the process adapter supervises.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// The complete child environment: the adapter clears everything else.
    pub env: BTreeMap<String, String>,
    pub event_stream: EventStream,
}

impl ProcessCommand {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            args: Vec::new(),
            env: BTreeMap::new(),
            event_stream: EventStream::Stdout,
        }
    }
}

/// Supervises one agent CLI over the JSON-lines contract.
pub struct ProcessAgentAdapter {
    descriptor: AgentDescriptor,
    command: ProcessCommand,
}

impl ProcessAgentAdapter {
    pub fn new(descriptor: AgentDescriptor, command: ProcessCommand) -> Self {
        Self {
            descriptor,
            command,
        }
    }
}

impl AgentAdapter for ProcessAgentAdapter {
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
                EventStream::Stdout => (
                    Box::new(child.stdout.take().ok_or_else(|| {
                        AgentAdapterError::Spawn("agent stdout is unavailable".to_string())
                    })?),
                    child.stderr.take().map(|stream| Box::new(stream) as _),
                ),
                EventStream::Stderr => (
                    Box::new(child.stderr.take().ok_or_else(|| {
                        AgentAdapterError::Spawn("agent stderr is unavailable".to_string())
                    })?),
                    child.stdout.take().map(|stream| Box::new(stream) as _),
                ),
            };
        // The non-protocol stream stays visible: it is where a CLI writes its logs.
        if let Some(other) = other {
            thread::spawn(move || {
                let mut reader = BufReader::new(other);
                let mut sink = [0_u8; 4096];
                while matches!(reader.read(&mut sink), Ok(count) if count > 0) {}
            });
        }
        let (events, reader) = spawn_line_reader(stream);
        let mut session = ProcessAgentSession {
            session_id: request.session_id.clone(),
            budget: request.budget.clone(),
            usage: AgentBudgetUsage::default(),
            started: Instant::now(),
            stdin,
            child,
            events,
            reader: Some(reader),
            pending: VecDeque::new(),
            pending_approvals: BTreeSet::new(),
            is_terminal: false,
        };
        session.send(&AgentCommand::Start {
            request: Box::new(request),
        })?;
        Ok(Box::new(session))
    }
}

fn spawn_line_reader(stream: Box<dyn Read + Send>) -> (Receiver<String>, JoinHandle<()>) {
    let (tx, rx) = mpsc::channel();
    let handle = thread::Builder::new()
        .name("delta-agent-adapter-reader".to_string())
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
        })
        .expect("spawn the agent adapter reader");
    (rx, handle)
}

struct ProcessAgentSession {
    session_id: String,
    budget: AgentBudget,
    usage: AgentBudgetUsage,
    started: Instant,
    stdin: ChildStdin,
    child: Child,
    events: Receiver<String>,
    reader: Option<JoinHandle<()>>,
    pending: VecDeque<AgentEvent>,
    pending_approvals: BTreeSet<String>,
    is_terminal: bool,
}

impl ProcessAgentSession {
    fn send(&mut self, command: &AgentCommand) -> Result<(), AgentAdapterError> {
        let mut line = serde_json::to_string(command)
            .map_err(|error| AgentAdapterError::Protocol(error.to_string()))?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|()| self.stdin.flush())
            .map_err(|error| AgentAdapterError::Io(error.to_string()))
    }

    fn observe(&mut self, event: &AgentEvent) {
        match event {
            AgentEvent::Usage { usage } => {
                // Cumulative by contract: the newest report replaces the counters.
                self.usage.input_tokens = usage.input_tokens;
                self.usage.output_tokens = usage.output_tokens;
                self.usage.cost_micros = usage.cost_micros;
                self.usage.tool_calls = usage.tool_calls;
            }
            AgentEvent::ApprovalRequired { request } => {
                self.pending_approvals.insert(request.id.clone());
            }
            AgentEvent::ToolFinished { tool_call_id, .. } => {
                self.pending_approvals.remove(tool_call_id);
            }
            _ => {}
        }
        if event.is_terminal() {
            self.is_terminal = true;
        }
    }
}

impl AgentSession for ProcessAgentSession {
    fn session_id(&self) -> &str {
        &self.session_id
    }

    fn next_event(&mut self, timeout: Duration) -> Result<Option<AgentEvent>, AgentAdapterError> {
        if let Some(event) = self.pending.pop_front() {
            return Ok(Some(event));
        }
        match self.events.recv_timeout(timeout) {
            Ok(line) => {
                let event: AgentEvent = serde_json::from_str(&line).map_err(|error| {
                    AgentAdapterError::Protocol(format!("invalid event line: {error}"))
                })?;
                self.observe(&event);
                Ok(Some(event))
            }
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                let code = self.child.wait().ok().and_then(|status| status.code());
                Err(AgentAdapterError::Exited(code))
            }
        }
    }

    fn approve(
        &mut self,
        approval_id: &str,
        decision: AgentApprovalDecision,
    ) -> Result<(), AgentAdapterError> {
        if !self.pending_approvals.contains(approval_id) {
            return Err(AgentAdapterError::Refused(format!(
                "no pending approval {approval_id}"
            )));
        }
        self.send(&AgentCommand::Approve {
            approval_id: approval_id.to_string(),
            decision,
        })
    }

    fn cancel(&mut self) -> Result<(), AgentAdapterError> {
        self.send(&AgentCommand::Cancel)?;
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
        self.send(&AgentCommand::Resume)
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

impl Drop for ProcessAgentSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    fn descriptor() -> AgentDescriptor {
        AgentDescriptor {
            id: "mock-process".to_string(),
            title: "Mock process agent".to_string(),
            version: "0.1.0".to_string(),
            protocols: vec![AgentProtocol::JsonRpc],
            capabilities: AgentCapabilities {
                streaming: true,
                cancel: true,
                resume: true,
                approvals: true,
                tools: true,
                budget: true,
            },
        }
    }

    pub(crate) fn mock_command(script: &str) -> ProcessCommand {
        let mut command = ProcessCommand::new(std::env::current_exe().unwrap());
        command.args = vec![
            "--exact".to_string(),
            "agent_adapter::tests::mock_agent_child".to_string(),
            "--ignored".to_string(),
            "--quiet".to_string(),
            "--nocapture".to_string(),
        ];
        command
            .env
            .insert("DELTA_MOCK_AGENT_CHILD".to_string(), "1".to_string());
        command
            .env
            .insert("DELTA_MOCK_SCRIPT".to_string(), script.to_string());
        // libtest owns stdout in the child; the mock protocol uses stderr.
        command.event_stream = EventStream::Stderr;
        command
    }

    pub(crate) fn mock_adapter(script: &str) -> ProcessAgentAdapter {
        ProcessAgentAdapter::new(descriptor(), mock_command(script))
    }

    fn request() -> AgentStartRequest {
        AgentStartRequest {
            session_id: "session-1".to_string(),
            workspace: None,
            prompt: "do the thing".to_string(),
            model: None,
            budget: AgentBudget::default(),
            resume: None,
            context: Value::Null,
        }
    }

    fn start(script: &str, request: AgentStartRequest) -> Box<dyn AgentSession> {
        mock_adapter(script).start(request).unwrap()
    }

    fn next_until(
        session: &mut Box<dyn AgentSession>,
        mut wanted: impl FnMut(&AgentEvent) -> bool,
    ) -> AgentEvent {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            match session.next_event(Duration::from_millis(200)).unwrap() {
                Some(event) if wanted(&event) => return event,
                Some(_) => {}
                None => {}
            }
        }
        panic!("timed out waiting for the expected agent event");
    }

    #[test]
    fn discovery_lists_registered_adapters_and_rejects_duplicates() {
        let mut registry = AgentAdapterRegistry::default();
        registry
            .register(Arc::new(mock_adapter("complete")))
            .unwrap();
        assert_eq!(registry.discover(), vec![descriptor()]);
        assert!(matches!(
            registry.register(Arc::new(mock_adapter("complete"))),
            Err(AgentAdapterError::DuplicateAdapter(_))
        ));
        assert!(registry.get("mock-process").is_some());
        assert!(registry.get("missing").is_none());
    }

    #[test]
    fn a_complete_session_streams_text_and_finishes() {
        let mut session = start("complete", request());
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        assert_eq!(
            event,
            AgentEvent::TextDelta {
                text: "hello".to_string()
            }
        );
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Completed { .. })
        });
    }

    #[test]
    fn an_approval_round_trip_reaches_the_child() {
        let mut session = start("approval", request());
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::ApprovalRequired { .. })
        });
        let AgentEvent::ApprovalRequired { request } = event else {
            unreachable!()
        };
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
    fn cancel_is_acknowledged_and_the_process_ends() {
        let mut session = start("hang", request());
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Started { .. })
        });
        session.cancel().unwrap();
        next_until(&mut session, |event| matches!(event, AgentEvent::Cancelled));
    }

    #[test]
    fn usage_is_accounted_against_the_budget() {
        let mut request = request();
        request.budget = AgentBudget {
            max_tokens: Some(12),
            max_cost_micros: Some(100),
            ..AgentBudget::default()
        };
        let mut session = start("usage", request);
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Usage { .. })
        });
        let usage = session.usage();
        assert_eq!(usage.tokens(), 15);
        assert_eq!(usage.cost_micros, 7);
        assert_eq!(usage.tool_calls, 1);
        assert_eq!(usage.exceeds(session.budget()), Some("tokens"));
    }

    #[test]
    fn resume_is_forwarded_to_the_child() {
        let mut request = request();
        request.resume = Some(AgentResumePoint {
            session_id: "previous".to_string(),
            checkpoint: json!({"step": 3}),
        });
        let mut session = start("complete", request);
        let resumed = next_until(&mut session, |event| {
            matches!(event, AgentEvent::Resumed { .. })
        });
        assert_eq!(
            resumed,
            AgentEvent::Resumed {
                session_id: "previous".to_string()
            }
        );
    }

    #[test]
    fn a_crashed_child_is_reported_as_exited() {
        let mut session = start("crash", request());
        next_until(&mut session, |event| {
            matches!(event, AgentEvent::Started { .. })
        });
        let error = loop {
            match session.next_event(Duration::from_millis(200)) {
                Ok(Some(event)) => panic!("unexpected event before the crash: {event:?}"),
                Ok(None) => {}
                Err(error) => break error,
            }
        };
        assert!(
            matches!(error, AgentAdapterError::Exited(Some(7))),
            "{error:?}"
        );
    }

    #[test]
    fn the_child_environment_is_cleared() {
        let mut session = start("env", request());
        let event = next_until(&mut session, |event| {
            matches!(event, AgentEvent::TextDelta { .. })
        });
        let AgentEvent::TextDelta { text } = event else {
            unreachable!()
        };
        assert_eq!(text, "path:absent");
    }

    /// The controlled child process used by the tests above. It is ignored so a
    /// normal run never executes it, and inert unless the adapter set its marker.
    #[test]
    #[ignore = "child process for the process adapter contract tests"]
    fn mock_agent_child() {
        if std::env::var("DELTA_MOCK_AGENT_CHILD").as_deref() != Ok("1") {
            return;
        }
        let script = std::env::var("DELTA_MOCK_SCRIPT").unwrap_or_default();
        let mut out = std::io::stderr();
        let mut emit = |event: AgentEvent| {
            let _ = writeln!(out, "{}", serde_json::to_string(&event).unwrap());
            let _ = out.flush();
        };
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            let Ok(command) = serde_json::from_str::<AgentCommand>(&line) else {
                continue;
            };
            match command {
                AgentCommand::Start { request } => {
                    emit(AgentEvent::Started {
                        agent_id: "mock-process".to_string(),
                        session_id: request.session_id.clone(),
                    });
                    if let Some(point) = &request.resume {
                        emit(AgentEvent::Resumed {
                            session_id: point.session_id.clone(),
                        });
                    }
                    if let Some(text) = script.strip_prefix("complete:") {
                        emit(AgentEvent::TextDelta {
                            text: text.to_string(),
                        });
                        emit(AgentEvent::Completed {
                            final_text: text.to_string(),
                        });
                        return;
                    }
                    match script.as_str() {
                        "complete" => {
                            emit(AgentEvent::TextDelta {
                                text: "hello".to_string(),
                            });
                            emit(AgentEvent::Completed {
                                final_text: "hello".to_string(),
                            });
                            return;
                        }
                        "approval" => emit(AgentEvent::ApprovalRequired {
                            request: AgentApprovalRequest {
                                id: "approval-1".to_string(),
                                tool: "write_file".to_string(),
                                arguments: json!({"path": "a.txt", "content": "x"}),
                                reason: "test approval".to_string(),
                            },
                        }),
                        "usage" => {
                            emit(AgentEvent::Usage {
                                usage: AgentBudgetUsage {
                                    wall_ms: 0,
                                    input_tokens: 10,
                                    output_tokens: 5,
                                    cost_micros: 7,
                                    tool_calls: 1,
                                },
                            });
                            emit(AgentEvent::Completed {
                                final_text: "used".to_string(),
                            });
                            return;
                        }
                        "env" => {
                            let path = std::env::var("PATH").map(|_| "present").unwrap_or("absent");
                            emit(AgentEvent::TextDelta {
                                text: format!("path:{path}"),
                            });
                            emit(AgentEvent::Completed {
                                final_text: "checked".to_string(),
                            });
                            return;
                        }
                        "crash" => std::process::exit(7),
                        "hang" => {}
                        _ => {
                            emit(AgentEvent::Completed {
                                final_text: String::new(),
                            });
                            return;
                        }
                    }
                }
                AgentCommand::Approve {
                    approval_id,
                    decision,
                } => {
                    emit(AgentEvent::ToolFinished {
                        tool_call_id: approval_id,
                        ok: decision != AgentApprovalDecision::Deny,
                        preview: Some(format!("{decision:?}")),
                    });
                    emit(AgentEvent::Completed {
                        final_text: "approved".to_string(),
                    });
                    return;
                }
                AgentCommand::Cancel => {
                    emit(AgentEvent::Cancelled);
                    return;
                }
                AgentCommand::Resume => emit(AgentEvent::Resumed {
                    session_id: "live".to_string(),
                }),
            }
        }
    }
}
