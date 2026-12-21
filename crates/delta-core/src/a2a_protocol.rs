//! A2A (Agent-to-Agent) protocol adapter.
//!
//! Locked to the A2A **v1.0.1** specification release (wire protocol version
//! `1.0`), JSON-RPC 2.0 over HTTP(S). The official `a2a-lf` crate supplies the
//! wire types; this module owns Delta's version negotiation, Agent Card and
//! skill exposure, and the error mapping. Transports stay in Delta's own
//! synchronous HTTP stack rather than pulling in an async runtime.
//!
//! Boundaries (see `docs/architecture/target-architecture.md`):
//! - ACP: client ↔ agent interaction;
//! - MCP: agent ↔ tools and resources;
//! - OpenAPI: agent ↔ external APIs;
//! - A2A: agent ↔ agent discovery, delegation and result delivery.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use url::Url;

/// The A2A specification release this adapter is written against.
pub const SPEC_RELEASE: &str = "v1.0.1";
/// The wire protocol version (the official SDK's `1.0`).
pub const PROTOCOL_VERSION: &str = a2a::VERSION;
/// The only transport implemented here: JSON-RPC 2.0 over HTTP(S).
pub const TRANSPORT_PROTOCOL: &str = a2a::TRANSPORT_PROTOCOL_JSONRPC;
/// Service parameter carrying the protocol version (`A2A-Version`).
pub const VERSION_PARAM: &str = a2a::SVC_PARAM_VERSION;

/// Negotiate the wire version from the `A2A-Version` service parameter.
///
/// An absent parameter means the first stable version, as the specification
/// requires. Anything but a supported `1.x` version is refused with the
/// protocol's own error instead of being silently downgraded.
pub fn check_version(version: Option<&str>) -> Result<(), a2a::A2AError> {
    match version.map(str::trim) {
        None | Some("") | Some("1.0") => Ok(()),
        Some(other) => Err(a2a::A2AError::version_not_supported(other)),
    }
}

/// Delta as an A2A agent: one JSON-RPC interface and the enabled skills.
///
/// Only the discovery surface is exposed. A skill's instructions, permissions
/// and scripts never leave the Runtime through the card.
pub fn agent_card(
    url: &str,
    version: &str,
    skills: Vec<a2a::AgentSkill>,
    supports_streaming: bool,
) -> a2a::AgentCard {
    a2a::AgentCard {
        name: "Delta".to_string(),
        description: "Local-first AI work agent for office work, research, content and coding."
            .to_string(),
        version: version.to_string(),
        supported_interfaces: vec![a2a::AgentInterface {
            url: url.to_string(),
            protocol_binding: TRANSPORT_PROTOCOL.to_string(),
            protocol_version: PROTOCOL_VERSION.to_string(),
            tenant: None,
        }],
        capabilities: a2a::AgentCapabilities {
            streaming: Some(supports_streaming),
            push_notifications: Some(false),
            extensions: None,
            extended_agent_card: Some(false),
        },
        default_input_modes: vec!["text/plain".to_string(), "application/json".to_string()],
        default_output_modes: vec!["text/plain".to_string(), "application/json".to_string()],
        skills,
        provider: Some(a2a::AgentProvider {
            organization: "Fongap Labs".to_string(),
            url: "https://github.com/fongap-labs/delta".to_string(),
        }),
        documentation_url: None,
        icon_url: None,
        security_schemes: Some(HashMap::from([(
            "bearer".to_string(),
            a2a::SecurityScheme::HttpAuth(a2a::HttpAuthSecurityScheme {
                scheme: "bearer".to_string(),
                description: Some("The bearer token configured for the control plane.".to_string()),
                bearer_format: Some("opaque".to_string()),
            }),
        )])),
        security_requirements: Some(vec![HashMap::from([("bearer".to_string(), Vec::new())])]),
        signatures: None,
    }
}

/// One enabled Delta skill as an A2A skill entry, or `None` when it cannot be
/// advertised (disabled, built-in without a folder, or missing a name).
pub fn skill_entry(row: &Value) -> Option<a2a::AgentSkill> {
    if row.get("enabled").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let name = row.get("name").and_then(Value::as_str)?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let description = row
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let mut tags: Vec<String> = row
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    tags.sort();
    tags.dedup();
    Some(a2a::AgentSkill {
        id: name.clone(),
        name,
        description,
        tags,
        examples: None,
        input_modes: None,
        output_modes: None,
        security_requirements: None,
    })
}

/// Every advertizable skill of a `SkillStore` listing.
pub fn skill_entries(rows: &[Value]) -> Vec<a2a::AgentSkill> {
    rows.iter().filter_map(skill_entry).collect()
}

/// Parse a JSON-RPC request body, mapping a malformed one to the protocol's own error.
pub fn parse_request(body: Value) -> Result<a2a::JsonRpcRequest, a2a::A2AError> {
    serde_json::from_value(body).map_err(|error| a2a::A2AError::invalid_request(error.to_string()))
}

/// An error answer as the JSON value the transport writes.
pub fn error_value(error: a2a::A2AError) -> Value {
    response_value(&a2a::JsonRpcResponse::error(
        a2a::JsonRpcId::Null,
        error.to_jsonrpc_error(),
    ))
}

/// A JSON-RPC response as the JSON value the transport writes.
pub fn response_value(response: &a2a::JsonRpcResponse) -> Value {
    serde_json::to_value(response).unwrap_or(Value::Null)
}

// ---- server ---------------------------------------------------------------------------------

/// The mandated discovery path for the Agent Card.
pub const AGENT_CARD_PATH: &str = "/.well-known/agent-card.json";
/// The JSON-RPC endpoint this server advertises in its card.
pub const RPC_PATH: &str = "/a2a";
/// JSON-RPC methods implemented by this server (A2A v1 uses PascalCase names).
pub const METHOD_SEND_MESSAGE: &str = "SendMessage";
pub const METHOD_SEND_STREAMING_MESSAGE: &str = "SendStreamingMessage";
pub const METHOD_GET_TASK: &str = "GetTask";
pub const METHOD_LIST_TASKS: &str = "ListTasks";
pub const METHOD_CANCEL_TASK: &str = "CancelTask";
pub const METHOD_SUBSCRIBE_TO_TASK: &str = "SubscribeToTask";

/// Where the service publishes Runtime frames for streaming subscribers.
pub type FramePublisher = std::sync::Arc<dyn Fn(Value) + Send + Sync>;

const TASKS_FILENAME: &str = "a2a-tasks.json";
const TASKS_VERSION: u32 = 1;
const MAX_TASKS: usize = 2000;
/// Delivered per task, inline, with a size cap: larger files stay in the workspace.
const MAX_TASK_ARTIFACTS: usize = 16;
const MAX_ARTIFACT_BYTES: usize = 256 * 1024;
const MAX_CONTEXT_CHARS: usize = 128;
/// The one workspace an A2A caller's runs may touch.
const A2A_WORKSPACE: &str = "a2a-workspace";
/// Namespace of A2A sends in the shared side-effect log.
const A2A_IDEM_RUN: &str = "a2a";
const A2A_IDEM_TOOL: &str = "a2a.send_message";
/// How many agent-to-agent hops one task may take before it is refused.
pub const MAX_DELEGATION_DEPTH: u32 = 3;
/// Message metadata carrying the hop count between Delta instances.
pub const DELEGATION_DEPTH_KEY: &str = "delta.delegationDepth";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct TaskEntry {
    session: String,
    context: String,
    created_at: f64,
    /// The Delta run of the latest turn; a follow-up message keeps the A2A task id.
    #[serde(default)]
    latest_run: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct TaskIndexFile {
    #[serde(default = "index_version")]
    version: u32,
    #[serde(default)]
    tasks: std::collections::BTreeMap<String, TaskEntry>,
}

fn index_version() -> u32 {
    TASKS_VERSION
}

impl Default for TaskIndexFile {
    fn default() -> Self {
        Self {
            version: TASKS_VERSION,
            tasks: Default::default(),
        }
    }
}

/// The A2A task id → Delta session mapping. It is an index over the Runtime's
/// own run state, not a second task engine: status always comes from the
/// Runtime handle or the run ledger.
struct TaskIndex {
    path: std::path::PathBuf,
    lock: std::sync::Mutex<()>,
}

impl TaskIndex {
    fn open(state_dir: &std::path::Path) -> Result<Self, String> {
        Ok(Self {
            path: state_dir.join(TASKS_FILENAME),
            lock: std::sync::Mutex::new(()),
        })
    }

    fn read(&self) -> Result<TaskIndexFile, String> {
        if !self.path.exists() {
            return Ok(TaskIndexFile::default());
        }
        let text = std::fs::read_to_string(&self.path).map_err(|error| error.to_string())?;
        let mut file: TaskIndexFile =
            serde_json::from_str(&text).map_err(|error| error.to_string())?;
        if file.version != TASKS_VERSION {
            return Err(format!(
                "unsupported A2A task index version: {}",
                file.version
            ));
        }
        file.tasks
            .retain(|id, entry| !id.is_empty() && !entry.session.is_empty());
        Ok(file)
    }

    fn write(&self, file: &TaskIndexFile) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|error| error.to_string())?;
        crate::durability::atomic_write(&self.path, &bytes).map_err(|error| error.to_string())
    }

    fn record(&self, task: &str, entry: TaskEntry) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "the A2A task index lock is poisoned".to_string())?;
        let mut file = self.read()?;
        file.tasks.insert(task.to_string(), entry);
        while file.tasks.len() > MAX_TASKS {
            let oldest = file
                .tasks
                .iter()
                .min_by(|left, right| left.1.created_at.total_cmp(&right.1.created_at))
                .map(|(id, _)| id.clone());
            match oldest {
                Some(id) => file.tasks.remove(&id),
                None => break,
            };
        }
        self.write(&file)
    }

    fn get(&self, task: &str) -> Result<Option<TaskEntry>, String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "the A2A task index lock is poisoned".to_string())?;
        Ok(self.read()?.tasks.get(task).cloned())
    }

    /// Every recorded task, newest bounded by `MAX_TASKS`.
    fn list(&self) -> Result<Vec<(String, TaskEntry)>, String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "the A2A task index lock is poisoned".to_string())?;
        Ok(self.read()?.tasks.into_iter().collect())
    }

    /// Point a task at the run of its newest turn (a follow-up keeps the task id).
    fn set_latest_run(&self, task: &str, run: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "the A2A task index lock is poisoned".to_string())?;
        let mut file = self.read()?;
        let entry = file
            .tasks
            .get_mut(task)
            .ok_or_else(|| format!("unknown A2A task: {task}"))?;
        entry.latest_run = run.to_string();
        self.write(&file)
    }
}

/// The A2A JSON-RPC service. Every call maps onto a `CoreControlPlane` port:
/// no policy, model routing or persistence is duplicated here.
pub struct A2aService {
    plane: std::sync::Arc<crate::CoreControlPlane>,
    index: TaskIndex,
    workspace: std::path::PathBuf,
    publish: FramePublisher,
    /// One send at a time, so the idempotency check and the run start cannot interleave.
    send_lock: std::sync::Mutex<()>,
}

impl A2aService {
    pub fn open(
        plane: std::sync::Arc<crate::CoreControlPlane>,
        publish: FramePublisher,
    ) -> Result<Self, String> {
        let state = plane.state_dir().to_path_buf();
        let workspace = state.join(A2A_WORKSPACE);
        std::fs::create_dir_all(&workspace).map_err(|error| error.to_string())?;
        Ok(Self {
            index: TaskIndex::open(&state)?,
            workspace,
            plane,
            publish,
            send_lock: std::sync::Mutex::new(()),
        })
    }

    /// The discovery card, with `url` as the advertised JSON-RPC endpoint.
    pub fn agent_card_for(&self, url: &str, supports_streaming: bool) -> a2a::AgentCard {
        let skills = self
            .plane
            .skills()
            .list(None)
            .map(|rows| skill_entries(&rows))
            .unwrap_or_default();
        agent_card(url, env!("CARGO_PKG_VERSION"), skills, supports_streaming)
    }

    /// Dispatch one JSON-RPC request.
    pub fn handle(&self, request: &a2a::JsonRpcRequest) -> a2a::JsonRpcResponse {
        let id = request.id.clone();
        let answer = match request.method.as_str() {
            METHOD_SEND_MESSAGE => self.send_message(request.params.as_ref()).and_then(|task| {
                serde_json::to_value(a2a::SendMessageResponse::Task(task))
                    .map_err(|error| a2a::A2AError::internal(error.to_string()))
            }),
            METHOD_GET_TASK => self.get_task(request.params.as_ref()).and_then(|task| {
                serde_json::to_value(task)
                    .map_err(|error| a2a::A2AError::internal(error.to_string()))
            }),
            METHOD_CANCEL_TASK => self.cancel_task(request.params.as_ref()).and_then(|task| {
                serde_json::to_value(task)
                    .map_err(|error| a2a::A2AError::internal(error.to_string()))
            }),
            METHOD_LIST_TASKS => self.list_tasks(request.params.as_ref()).and_then(|tasks| {
                serde_json::to_value(tasks)
                    .map_err(|error| a2a::A2AError::internal(error.to_string()))
            }),
            other => Err(a2a::A2AError::method_not_found(other)),
        };
        match answer {
            Ok(result) => a2a::JsonRpcResponse::success(id, result),
            Err(error) => a2a::JsonRpcResponse::error(id, error.to_jsonrpc_error()),
        }
    }

    fn send_message(&self, params: Option<&Value>) -> Result<a2a::Task, a2a::A2AError> {
        let (task, _) = self.start_task(params)?;
        Ok(task)
    }

    /// Start a task and return it with its context id; streaming callers need both.
    pub fn start_task(&self, params: Option<&Value>) -> Result<(a2a::Task, String), a2a::A2AError> {
        let request: a2a::SendMessageRequest = parse_params(params)?;
        if request
            .message
            .parts
            .iter()
            .any(|part| !matches!(part.content, a2a::PartContent::Text(_)))
        {
            return Err(a2a::A2AError::content_type_not_supported());
        }
        let text = message_text(&request.message);
        if text.trim().is_empty() {
            return Err(a2a::A2AError::invalid_params(
                "the message carries no text part",
            ));
        }
        // A delegation chain is bounded: a Delta that is called by a Delta that is called
        // by a Delta stops instead of recursing.
        let depth = request
            .message
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get(DELEGATION_DEPTH_KEY))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if depth > u64::from(MAX_DELEGATION_DEPTH) {
            return Err(a2a::A2AError::invalid_params(format!(
                "delegation depth {depth} exceeds the limit of {MAX_DELEGATION_DEPTH}"
            )));
        }
        // The message id is the idempotency key shared with the side-effect log: a retried
        // send replays the first task instead of starting a second run.
        let message_id = request.message.message_id.trim().to_string();
        if message_id.is_empty() {
            return Err(a2a::A2AError::invalid_params(
                "the message needs a message id",
            ));
        }
        let _send = self
            .send_lock
            .lock()
            .map_err(|_| a2a::A2AError::internal("the A2A send lock is poisoned"))?;
        let idempotency = self.plane.runtime_authorities().idempotency();
        let arguments = json!({"text": &text});
        {
            let reader = crate::idemlog::IdempotencyReader::open(
                self.plane.state_dir().join("side_effects.db"),
            )
            .map_err(|error| a2a::A2AError::internal(error.to_string()))?;
            let entries = reader
                .for_run(A2A_IDEM_RUN)
                .map_err(|error| a2a::A2AError::internal(error.to_string()))?;
            if let Some(entry) = entries
                .iter()
                .find(|entry| entry.tool_call_id == message_id)
            {
                if entry.state == crate::idemlog::SideEffectState::Committed {
                    if entry.args_sha256 != crate::idemlog::args_sha256(&arguments) {
                        return Err(a2a::A2AError::invalid_params(format!(
                            "message id {message_id} was already used with different content"
                        )));
                    }
                    let task_id = entry
                        .result
                        .get("task")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let task = self
                        .task(&task_id)?
                        .ok_or_else(|| a2a::A2AError::task_not_found(&task_id))?;
                    let context = task.context_id.clone();
                    return Ok((task, context));
                }
                return Err(a2a::A2AError::invalid_params(format!(
                    "message id {message_id} is already in flight or failed; use a new id"
                )));
            }
        }
        {
            let writer = idempotency
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            writer
                .record_planned(A2A_IDEM_RUN, &message_id, A2A_IDEM_TOOL, &arguments)
                .map_err(|error| a2a::A2AError::internal(error.to_string()))?;
        }
        // A message that names a task continues it in its own context; a message that
        // only names a context starts a new task in that session.
        let continued = request
            .message
            .task_id
            .clone()
            .filter(|id| !id.trim().is_empty());
        let context = match &continued {
            Some(task) => {
                self.index
                    .get(task)
                    .map_err(a2a::A2AError::internal)?
                    .ok_or_else(|| a2a::A2AError::task_not_found(task))?
                    .session
            }
            None => request
                .message
                .context_id
                .clone()
                .filter(|id| !id.trim().is_empty())
                .unwrap_or_else(|| format!("a2a-{}", uuid::Uuid::new_v4().simple())),
        };
        if context.chars().count() > MAX_CONTEXT_CHARS {
            return Err(a2a::A2AError::invalid_params("the context id is too long"));
        }
        let model = self
            .plane
            .default_model_id()
            .map_err(a2a::A2AError::internal)?;
        let started = self.plane.start_runtime(
            crate::RuntimeStartRequest {
                session_id: context.clone(),
                model_id: model,
                user_input: text,
                workspace: Some(self.workspace.to_string_lossy().to_string()),
                attachments: None,
                skill: None,
                mode: None,
                max_iterations: None,
                max_retries: None,
                source: Some(serde_json::json!({"transport": "a2a"})),
                resume: None,
            },
            std::sync::Arc::new(A2aSink {
                plane: self.plane.clone(),
                publish: self.publish.clone(),
            }),
        );
        if started.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(a2a::A2AError::internal(
                started
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("the runtime refused the message")
                    .to_string(),
            ));
        }
        let run = started
            .get("runId")
            .and_then(Value::as_str)
            .ok_or_else(|| a2a::A2AError::internal("the runtime returned no run id"))?
            .to_string();
        let task = match continued {
            Some(task) => {
                self.index
                    .set_latest_run(&task, &run)
                    .map_err(a2a::A2AError::internal)?;
                task
            }
            None => {
                self.index
                    .record(
                        &run,
                        TaskEntry {
                            session: context.clone(),
                            context: context.clone(),
                            created_at: now_seconds(),
                            latest_run: run.clone(),
                        },
                    )
                    .map_err(a2a::A2AError::internal)?;
                run
            }
        };
        {
            let writer = idempotency
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            writer
                .commit(
                    A2A_IDEM_RUN,
                    &message_id,
                    A2A_IDEM_TOOL,
                    &arguments,
                    &json!({"task": &task, "context": &context}),
                )
                .map_err(|error| a2a::A2AError::internal(error.to_string()))?;
        }
        let task = self
            .task(&task)?
            .ok_or_else(|| a2a::A2AError::task_not_found(&task))?;
        Ok((task, context))
    }

    fn get_task(&self, params: Option<&Value>) -> Result<a2a::Task, a2a::A2AError> {
        let request: a2a::GetTaskRequest = parse_params(params)?;
        self.task(&request.id)?
            .ok_or_else(|| a2a::A2AError::task_not_found(&request.id))
    }

    /// The tasks this server knows, newest bounded index, filtered by context or
    /// state and paged by an opaque offset token.
    fn list_tasks(&self, params: Option<&Value>) -> Result<a2a::ListTasksResponse, a2a::A2AError> {
        let request: a2a::ListTasksRequest = parse_params(params)?;
        let entries = self.index.list().map_err(a2a::A2AError::internal)?;
        let mut tasks = Vec::new();
        for (id, entry) in entries {
            if request
                .context_id
                .as_ref()
                .is_some_and(|context| context != &entry.context)
            {
                continue;
            }
            if let Ok(Some(task)) = self.task(&id) {
                tasks.push(task);
            }
        }
        if let Some(status) = request.status {
            tasks.retain(|task| task.status.state == status);
        }
        let total = tasks.len();
        let page_size = request.page_size.unwrap_or(50).clamp(1, 100) as usize;
        let offset = request
            .page_token
            .as_deref()
            .and_then(|token| token.parse::<usize>().ok())
            .unwrap_or(0)
            .min(total);
        let page: Vec<a2a::Task> = tasks.into_iter().skip(offset).take(page_size).collect();
        let next = offset + page.len();
        Ok(a2a::ListTasksResponse {
            tasks: page,
            next_page_token: if next < total {
                next.to_string()
            } else {
                String::new()
            },
            page_size: page_size as i32,
            total_size: total as i32,
        })
    }

    fn cancel_task(&self, params: Option<&Value>) -> Result<a2a::Task, a2a::A2AError> {
        let request: a2a::CancelTaskRequest = parse_params(params)?;
        let Some(entry) = self
            .index
            .get(&request.id)
            .map_err(a2a::A2AError::internal)?
        else {
            return Err(a2a::A2AError::task_not_found(&request.id));
        };
        let cancelled = self.plane.runtime_cancel(&entry.session);
        if cancelled.get("ok").and_then(Value::as_bool) != Some(true)
            || cancelled.get("cancelled").and_then(Value::as_bool) != Some(true)
        {
            return Err(a2a::A2AError::task_not_cancelable(&request.id));
        }
        self.task(&request.id)?
            .ok_or_else(|| a2a::A2AError::task_not_found(&request.id))
    }

    /// The task as the Runtime knows it, or `None` for an unknown id.
    pub fn task(&self, id: &str) -> Result<Option<a2a::Task>, a2a::A2AError> {
        let Some(entry) = self.index.get(id).map_err(a2a::A2AError::internal)? else {
            return Ok(None);
        };
        let live = self.plane.runtime_state(&entry.session);
        let active = live.get("active").and_then(Value::as_bool).unwrap_or(false);
        let live_state = live
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("idle")
            .to_string();
        // A task may span several turns; the latest run answers for its state.
        let latest = if entry.latest_run.is_empty() {
            id
        } else {
            entry.latest_run.as_str()
        };
        let ledger = self.ledger_status(latest);
        let state = if active {
            match live_state.as_str() {
                "waiting_approval" | "waiting_user" => a2a::TaskState::InputRequired,
                _ => a2a::TaskState::Working,
            }
        } else {
            match ledger.as_deref() {
                Some("running") => a2a::TaskState::Working,
                Some("ok") => a2a::TaskState::Completed,
                Some("failed") => a2a::TaskState::Failed,
                Some("interrupted") => a2a::TaskState::Canceled,
                _ => match live_state.as_str() {
                    "failed" => a2a::TaskState::Failed,
                    "interrupted" => a2a::TaskState::Canceled,
                    "completed" => a2a::TaskState::Completed,
                    _ => a2a::TaskState::Submitted,
                },
            }
        };
        Ok(Some(a2a::Task {
            id: id.to_string(),
            context_id: entry.context.clone(),
            status: a2a::TaskStatus {
                state,
                message: self.answer_message(&entry),
                timestamp: None,
            },
            artifacts: self.artifacts(&entry),
            history: None,
            metadata: None,
        }))
    }

    /// The latest run's registered artifacts, inline and hash-verified, bounded by count
    /// and size. Anything unreadable or outside the session workspace is left out.
    fn artifacts(&self, entry: &TaskEntry) -> Option<Vec<a2a::Artifact>> {
        let run = entry.latest_run.as_str();
        if run.is_empty() {
            return None;
        }
        let workspace =
            crate::control_plane::get_session_workspace(self.plane.state_dir(), &entry.session)
                .ok()?;
        let workspace = Path::new(&workspace).canonicalize().ok()?;
        let reader =
            crate::artifact::ArtifactReader::open(self.plane.state_dir().join("run_events.db"))
                .ok()?;
        let records = reader.list_for_run(run).ok()?;
        let mut delivered = Vec::new();
        for record in records.into_iter().take(MAX_TASK_ARTIFACTS) {
            if record.incomplete || record.size > MAX_ARTIFACT_BYTES as i64 {
                continue;
            }
            let path = PathBuf::from(&record.path);
            let path = if path.is_absolute() {
                path
            } else {
                workspace.join(path)
            };
            let Ok(path) = path.canonicalize() else {
                continue;
            };
            if !path.starts_with(&workspace) {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            // The recorded digest is the authority: never deliver different bytes.
            if crate::runtime_pack::sha256_hex(&bytes) != record.sha256 {
                continue;
            }
            let media = media_type(&path);
            let content = if media.starts_with("text/") || media == "application/json" {
                a2a::PartContent::Text(String::from_utf8_lossy(&bytes).to_string())
            } else {
                a2a::PartContent::Raw(bytes)
            };
            delivered.push(a2a::Artifact {
                artifact_id: record.sha256.chars().take(16).collect(),
                name: path
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string()),
                description: Some(record.kind.clone()),
                parts: vec![a2a::Part {
                    content,
                    filename: path
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string()),
                    media_type: Some(media.to_string()),
                    metadata: None,
                }],
                metadata: None,
                extensions: None,
            });
        }
        (!delivered.is_empty()).then_some(delivered)
    }

    /// The run's last lifecycle state from the ledger; it survives a restart.
    fn ledger_status(&self, task: &str) -> Option<String> {
        let ledger = self.plane.runtime_authorities().ledger();
        let guard = ledger
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let reader = guard.reader().ok()?;
        reader.run_status(task).ok()
    }

    /// The last assistant answer as an A2A message, for the task status.
    fn answer_message(&self, entry: &TaskEntry) -> Option<a2a::Message> {
        let messages = self.plane.session_messages(&entry.session).ok()?;
        let items = messages.get("messages")?.as_array()?;
        let last = items
            .iter()
            .rev()
            .find(|item| item.get("role").and_then(Value::as_str) == Some("assistant"))?;
        let text = last.get("content").and_then(Value::as_str)?;
        if text.trim().is_empty() {
            return None;
        }
        Some(a2a::Message {
            message_id: format!("m_{}", uuid::Uuid::new_v4().simple()),
            context_id: Some(entry.context.clone()),
            task_id: None,
            role: a2a::Role::Agent,
            parts: vec![a2a::Part::text(text)],
            metadata: None,
            extensions: None,
            reference_task_ids: None,
        })
    }
}

/// Relays Runtime frames into the durable session transcript and to stream subscribers.
struct A2aSink {
    plane: std::sync::Arc<crate::CoreControlPlane>,
    publish: FramePublisher,
}

impl crate::EventSink for A2aSink {
    fn emit(&self, frame: Value) -> Result<(), String> {
        let recorded = self.plane.record_runtime_event(&frame);
        (self.publish)(frame);
        recorded
    }
}

/// Addresses no agent ever runs on: link-local (cloud metadata) and unspecified.
fn is_never_an_agent(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(address) => address.is_link_local() || address.is_unspecified(),
        std::net::IpAddr::V6(address) => {
            (address.segments()[0] & 0xffc0) == 0xfe80 || address.is_unspecified()
        }
    }
}

/// The egress class of an A2A endpoint ("public", "private", …), refusing
/// resolved addresses that can never be a legitimate agent. Callers use it
/// when an endpoint is configured, before anything connects.
pub fn classify_a2a_endpoint(state_dir: &Path, url: &str) -> Result<String, String> {
    let info = crate::egress::classify_endpoint(state_dir, url)?;
    if info.addrs.iter().any(|addr| is_never_an_agent(addr.ip())) {
        return Err(format!(
            "the A2A endpoint {} resolves to an address no agent runs on",
            info.host
        ));
    }
    Ok(match info.class {
        crate::egress::EndpointClass::Private => "private",
        crate::egress::EndpointClass::MarkedPrivate => "marked_private",
        crate::egress::EndpointClass::Approved => "approved",
        crate::egress::EndpointClass::Public => "public",
    }
    .to_string())
}

fn media_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "html" => "text/html",
        "txt" => "text/plain",
        "png" => "image/png",
        _ => "application/octet-stream",
    }
}

fn parse_params<T: serde::de::DeserializeOwned>(
    params: Option<&Value>,
) -> Result<T, a2a::A2AError> {
    serde_json::from_value(params.cloned().unwrap_or(Value::Null))
        .map_err(|error| a2a::A2AError::invalid_params(error.to_string()))
}

fn message_text(message: &a2a::Message) -> String {
    message
        .parts
        .iter()
        .filter_map(|part| match &part.content {
            a2a::PartContent::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// ---- client ---------------------------------------------------------------------------------

/// A synchronous A2A client for one remote agent.
///
/// Discovery validates the card before anything is called: exactly the JSON-RPC
/// interface, a supported protocol version, and no redirects (the credential
/// stays on the configured origin). Reads retry transport failures a bounded
/// number of times; a message send never retries blindly, because the remote
/// side may already have executed it.
pub struct A2aClient {
    base_url: String,
    token: String,
    agent: ureq::Agent,
    /// The JSON-RPC endpoint from the Agent Card, once it has been read. A card may
    /// advertise any path, so the client never assumes `/a2a`.
    endpoint: std::sync::Mutex<String>,
}

impl A2aClient {
    pub fn new(base_url: &str, token: &str, proxy: Option<ureq::Proxy>) -> Result<Self, String> {
        let base_url = base_url.trim().trim_end_matches('/').to_string();
        let parsed =
            Url::parse(&base_url).map_err(|error| format!("invalid A2A base URL: {error}"))?;
        if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
            return Err("the A2A base URL must be http(s) with a host".to_string());
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("the A2A base URL must not carry credentials; use the token".to_string());
        }
        // A literal metadata / link-local address is never an agent, whatever the config says.
        // host_str() keeps IPv6 brackets, so strip them before parsing.
        if let Some(ip) = parsed
            .host_str()
            .map(|host| host.trim_start_matches('[').trim_end_matches(']'))
            .and_then(|host| host.parse().ok())
        {
            if is_never_an_agent(ip) {
                return Err("the A2A base URL points at a link-local address".to_string());
            }
        }
        let mut builder = ureq::Agent::config_builder()
            .user_agent(concat!("Delta/", env!("CARGO_PKG_VERSION")))
            .max_redirects(0)
            .timeout_connect(Some(std::time::Duration::from_secs(10)))
            .timeout_recv_body(Some(std::time::Duration::from_secs(120)));
        if let Some(proxy) = proxy {
            builder = builder.proxy(Some(proxy));
        }
        Ok(Self {
            endpoint: std::sync::Mutex::new(format!("{base_url}{RPC_PATH}")),
            base_url,
            token: token.to_string(),
            agent: builder.build().into(),
        })
    }

    fn endpoint(&self) -> String {
        self.endpoint
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn authorization(&self) -> String {
        format!("Bearer {}", self.token)
    }

    /// Fetch and validate the remote card.
    pub fn fetch_agent_card(&self) -> Result<a2a::AgentCard, String> {
        let url = format!("{}{}", self.base_url, AGENT_CARD_PATH);
        let text = self.read(&url)?;
        let card: a2a::AgentCard = serde_json::from_str(&text)
            .map_err(|error| format!("the A2A Agent Card is invalid: {error}"))?;
        self.validate_card(&card)?;
        Ok(card)
    }

    /// The remote card must offer one JSON-RPC interface speaking a supported version.
    /// Its advertised URL becomes the endpoint for every later call.
    pub fn validate_card(&self, card: &a2a::AgentCard) -> Result<(), String> {
        let interface = card
            .supported_interfaces
            .iter()
            .find(|interface| interface.protocol_binding == TRANSPORT_PROTOCOL)
            .ok_or_else(|| {
                format!("the A2A Agent Card offers no {TRANSPORT_PROTOCOL} interface")
            })?;
        check_version(Some(&interface.protocol_version))
            .map_err(|error| error.to_jsonrpc_error().message)?;
        let url = interface.url.trim();
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err("the A2A Agent Card interface URL must be absolute http(s)".to_string());
        }
        *self
            .endpoint
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = url.to_string();
        Ok(())
    }

    pub fn send_message(&self, message: a2a::Message) -> Result<a2a::Task, String> {
        let params = serde_json::to_value(a2a::SendMessageRequest {
            message,
            configuration: None,
            metadata: None,
            tenant: None,
        })
        .map_err(|error| error.to_string())?;
        let result = self.rpc(METHOD_SEND_MESSAGE, params)?;
        let task = result
            .get("task")
            .cloned()
            .ok_or_else(|| "the A2A server answered with a bare message, not a task".to_string())?;
        serde_json::from_value(task)
            .map_err(|error| format!("the A2A server answered an invalid task: {error}"))
    }

    pub fn get_task(&self, id: &str) -> Result<a2a::Task, String> {
        let result = self.rpc(METHOD_GET_TASK, json!({"id": id}))?;
        serde_json::from_value(result)
            .map_err(|error| format!("the A2A server answered an invalid task: {error}"))
    }

    pub fn cancel_task(&self, id: &str) -> Result<a2a::Task, String> {
        let result = self.rpc(METHOD_CANCEL_TASK, json!({"id": id}))?;
        serde_json::from_value(result)
            .map_err(|error| format!("the A2A server answered an invalid task: {error}"))
    }

    /// Follow one task's SSE stream until it ends or `on_event` returns false.
    pub fn subscribe(
        &self,
        task_id: &str,
        mut on_event: impl FnMut(Value) -> bool,
    ) -> Result<(), String> {
        let body = json!({
            "jsonrpc": "2.0", "id": 1,
            "method": METHOD_SUBSCRIBE_TO_TASK, "params": {"id": task_id},
        })
        .to_string();
        let response = self
            .agent
            .post(self.endpoint())
            .header("Authorization", &self.authorization())
            .header("Content-Type", "application/json")
            .header(VERSION_PARAM, PROTOCOL_VERSION)
            .send(body.as_str())
            .map_err(|error| format!("the A2A subscription failed: {error}"))?;
        let mut reader = std::io::BufReader::new(response.into_body().into_reader());
        let mut line = String::new();
        loop {
            line.clear();
            match std::io::BufRead::read_line(&mut reader, &mut line) {
                Ok(0) => return Ok(()),
                Ok(_) => {
                    if let Some(data) = line.strip_prefix("data: ") {
                        if let Ok(value) = serde_json::from_str::<Value>(data.trim_end()) {
                            if !on_event(value) {
                                return Ok(());
                            }
                        }
                    }
                }
                Err(error) => return Err(format!("the A2A stream failed: {error}")),
            }
        }
    }

    /// A bounded, backed-off read: three attempts at most.
    fn read(&self, url: &str) -> Result<String, String> {
        let mut attempt = 0_u32;
        loop {
            attempt += 1;
            match self
                .agent
                .get(url)
                .header("Authorization", self.authorization())
                .call()
            {
                Ok(response) => {
                    return response
                        .into_body()
                        .read_to_string()
                        .map_err(|error| error.to_string())
                }
                Err(error) if attempt < 3 => {
                    std::thread::sleep(std::time::Duration::from_millis(200 * u64::from(attempt)));
                    let _ = error;
                }
                Err(error) => return Err(format!("the A2A Agent Card could not be read: {error}")),
            }
        }
    }

    fn rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        let response = self
            .agent
            .post(self.endpoint())
            .header("Authorization", self.authorization())
            .header("Content-Type", "application/json")
            .header(VERSION_PARAM, PROTOCOL_VERSION)
            .send(body.to_string().as_str())
            .map_err(|error| format!("the A2A {method} request failed: {error}"))?;
        let text = response
            .into_body()
            .read_to_string()
            .map_err(|error| error.to_string())?;
        let value: Value = serde_json::from_str(&text)
            .map_err(|error| format!("the A2A server answered invalid JSON: {error}"))?;
        if let Some(error) = value.get("error") {
            return Err(format!("the A2A {method} request was refused: {error}"));
        }
        Ok(value.get("result").cloned().unwrap_or(Value::Null))
    }
}

// ---- remote agent configuration --------------------------------------------------------------

pub const A2A_AGENTS_FILENAME: &str = "a2a-agents.json";
const A2A_AGENTS_VERSION: u32 = 1;
const MAX_A2A_AGENTS: usize = 32;
const MAX_TOKEN_CHARS: usize = 4096;
const MAX_TITLE_CHARS: usize = 120;

fn agents_version() -> u32 {
    A2A_AGENTS_VERSION
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct RemoteAgent {
    title: String,
    url: String,
    /// The bearer token. Never returned by `list`.
    #[serde(default)]
    token: String,
    #[serde(default = "default_true")]
    enabled: bool,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct RemoteAgentsFile {
    #[serde(default = "agents_version")]
    version: u32,
    #[serde(default)]
    agents: std::collections::BTreeMap<String, RemoteAgent>,
}

impl Default for RemoteAgentsFile {
    fn default() -> Self {
        Self {
            version: A2A_AGENTS_VERSION,
            agents: Default::default(),
        }
    }
}

/// The configured remote A2A agents. The file is owner-only like the other
/// credential-bearing authorities, and a token leaves it only to build a client.
pub struct A2aAgentStore {
    path: PathBuf,
    state_dir: PathBuf,
    lock: std::sync::Mutex<()>,
}

impl A2aAgentStore {
    pub fn open(state_dir: impl AsRef<Path>) -> Result<Self, crate::ShadowReadError> {
        std::fs::create_dir_all(state_dir.as_ref())?;
        Ok(Self {
            path: state_dir.as_ref().join(A2A_AGENTS_FILENAME),
            state_dir: state_dir.as_ref().to_path_buf(),
            lock: std::sync::Mutex::new(()),
        })
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.lock
            .lock()
            .map_err(|_| "the A2A agent store lock is poisoned".to_string())
    }

    fn read(&self) -> Result<RemoteAgentsFile, String> {
        if !self.path.exists() {
            return Ok(RemoteAgentsFile::default());
        }
        let text = std::fs::read_to_string(&self.path).map_err(|error| error.to_string())?;
        let mut file: RemoteAgentsFile =
            serde_json::from_str(&text).map_err(|error| error.to_string())?;
        if file.version != A2A_AGENTS_VERSION {
            return Err(format!(
                "unsupported A2A agent store version: {}",
                file.version
            ));
        }
        // A stored entry is only usable when its id, URL and token still make sense.
        file.agents.retain(|id, agent| {
            !id.is_empty()
                && id.len() <= 64
                && A2aClient::new(&agent.url, &agent.token, None).is_ok()
        });
        Ok(file)
    }

    fn write(&self, file: &RemoteAgentsFile) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|error| error.to_string())?;
        crate::durability::atomic_write_private(&self.path, &bytes)
            .map_err(|error| error.to_string())
    }

    /// The configured agents, without their tokens.
    fn view(file: &RemoteAgentsFile) -> Value {
        let agents: Vec<Value> = file
            .agents
            .iter()
            .map(|(id, agent)| {
                json!({
                    "id": id,
                    "title": agent.title,
                    "url": agent.url,
                    "enabled": agent.enabled,
                    "has_token": !agent.token.is_empty(),
                })
            })
            .collect();
        json!({"agents": agents})
    }

    /// The configured agents, without their tokens.
    pub fn list(&self) -> Result<Value, String> {
        let _guard = self.lock()?;
        Ok(Self::view(&self.read()?))
    }

    pub fn register(&self, id: &str, title: &str, url: &str, token: &str) -> Result<Value, String> {
        let id = id.trim();
        if id.is_empty()
            || id.len() > 64
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
        {
            return Err("an A2A agent id is 1-64 letters, digits, '.', '-' or '_'".to_string());
        }
        let title = title.trim();
        if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS {
            return Err(format!(
                "an A2A agent title is required and limited to {MAX_TITLE_CHARS} characters"
            ));
        }
        // Validates scheme, host and that no credential hides in the URL, then the
        // egress class of where it resolves (a metadata address is refused).
        A2aClient::new(url, token, None)?;
        classify_a2a_endpoint(&self.state_dir, url)?;
        let token = token.trim();
        if token.is_empty() || token.chars().count() > MAX_TOKEN_CHARS {
            return Err(format!(
                "an A2A agent token is required and limited to {MAX_TOKEN_CHARS} characters"
            ));
        }
        let _guard = self.lock()?;
        let mut file = self.read()?;
        if !file.agents.contains_key(id) && file.agents.len() >= MAX_A2A_AGENTS {
            return Err(format!("at most {MAX_A2A_AGENTS} A2A agents are supported"));
        }
        let enabled = file
            .agents
            .get(id)
            .map(|agent| agent.enabled)
            .unwrap_or(true);
        file.agents.insert(
            id.to_string(),
            RemoteAgent {
                title: title.to_string(),
                url: url.trim().to_string(),
                token: token.to_string(),
                enabled,
            },
        );
        self.write(&file)?;
        Ok(Self::view(&file))
    }

    pub fn remove(&self, id: &str) -> Result<Value, String> {
        let _guard = self.lock()?;
        let mut file = self.read()?;
        if file.agents.remove(id).is_none() {
            return Err(format!("unknown A2A agent: {id}"));
        }
        self.write(&file)?;
        Ok(Self::view(&file))
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<Value, String> {
        let _guard = self.lock()?;
        let mut file = self.read()?;
        let agent = file
            .agents
            .get_mut(id)
            .ok_or_else(|| format!("unknown A2A agent: {id}"))?;
        agent.enabled = enabled;
        self.write(&file)?;
        Ok(Self::view(&file))
    }

    /// Register every enabled agent as an adapter for Delegate/Team.
    pub fn register_enabled(
        &self,
        registry: &mut crate::agent_adapter::AgentAdapterRegistry,
    ) -> Result<usize, String> {
        let _guard = self.lock()?;
        let file = self.read()?;
        let mut count = 0;
        for (id, agent) in file.agents.iter().filter(|(_, agent)| agent.enabled) {
            let client = A2aClient::new(&agent.url, &agent.token, None)?;
            let descriptor = crate::agent_adapter::AgentDescriptor {
                id: id.clone(),
                title: agent.title.clone(),
                version: "0.1.0".to_string(),
                protocols: vec![crate::agent_adapter::AgentProtocol::A2a],
                capabilities: crate::agent_adapter::AgentCapabilities {
                    streaming: true,
                    cancel: true,
                    approvals: false,
                    tools: false,
                    budget: true,
                    resume: false,
                },
            };
            registry
                .register(std::sync::Arc::new(A2aAgentAdapter::new(
                    descriptor, client,
                )))
                .map_err(|error| error.to_string())?;
            count += 1;
        }
        Ok(count)
    }
}

// ---- agent adapter ---------------------------------------------------------------------------

/// An external A2A agent as Delta's [`crate::agent_adapter::AgentAdapter`], so the
/// existing Delegate and Team machinery can drive it without an A2A-specific
/// orchestrator.
pub struct A2aAgentAdapter {
    descriptor: crate::agent_adapter::AgentDescriptor,
    client: std::sync::Arc<A2aClient>,
}

impl A2aAgentAdapter {
    pub fn new(descriptor: crate::agent_adapter::AgentDescriptor, client: A2aClient) -> Self {
        Self {
            descriptor,
            client: std::sync::Arc::new(client),
        }
    }
}

impl crate::agent_adapter::AgentAdapter for A2aAgentAdapter {
    fn descriptor(&self) -> &crate::agent_adapter::AgentDescriptor {
        &self.descriptor
    }

    fn start(
        &self,
        request: crate::agent_adapter::AgentStartRequest,
    ) -> Result<Box<dyn crate::agent_adapter::AgentSession>, crate::agent_adapter::AgentAdapterError>
    {
        use crate::agent_adapter::AgentAdapterError;

        // Carry the hop count so a chain of Delta instances terminates.
        let depth = request
            .context
            .pointer("/agent_context/delegation_depth")
            .and_then(Value::as_u64)
            .or_else(|| {
                request
                    .context
                    .get("delegation_depth")
                    .and_then(Value::as_u64)
            })
            .unwrap_or(0)
            + 1;
        // A resume point from an earlier A2A session continues its task instead of
        // starting a new one.
        let resumed = request.resume.as_ref().and_then(|point| {
            point
                .checkpoint
                .get("task_id")
                .and_then(Value::as_str)
                .map(|task| (point.session_id.clone(), task.to_string()))
        });
        let message = a2a::Message {
            message_id: format!("m_{}", uuid::Uuid::new_v4().simple()),
            context_id: resumed
                .as_ref()
                .map(|(context, _)| context.clone())
                .or_else(|| Some(request.session_id.clone())),
            task_id: resumed.as_ref().map(|(_, task)| task.clone()),
            role: a2a::Role::User,
            parts: vec![a2a::Part::text(request.prompt)],
            metadata: Some(HashMap::from([(
                DELEGATION_DEPTH_KEY.to_string(),
                json!(depth),
            )])),
            extensions: None,
            reference_task_ids: None,
        };
        let task = self
            .client
            .send_message(message)
            .map_err(AgentAdapterError::Protocol)?;
        let (sender, events) = std::sync::mpsc::channel();
        let client = self.client.clone();
        let streamed = task.id.clone();
        std::thread::Builder::new()
            .name("delta-a2a-subscribe".to_string())
            .spawn(move || {
                let _ = client.subscribe(&streamed, |value| sender.send(value).is_ok());
            })
            .map_err(|error| AgentAdapterError::Spawn(error.to_string()))?;
        Ok(Box::new(A2aAgentSession {
            session_id: request.session_id,
            context_id: task.context_id.clone(),
            task_id: task.id,
            client: self.client.clone(),
            budget: request.budget,
            started: std::time::Instant::now(),
            usage: crate::agent_adapter::AgentBudgetUsage::default(),
            events,
            pending: std::collections::VecDeque::new(),
            answer: String::new(),
            is_terminal: false,
        }))
    }
}

struct A2aAgentSession {
    session_id: String,
    context_id: String,
    task_id: String,
    client: std::sync::Arc<A2aClient>,
    budget: crate::agent_adapter::AgentBudget,
    started: std::time::Instant,
    usage: crate::agent_adapter::AgentBudgetUsage,
    events: std::sync::mpsc::Receiver<Value>,
    pending: std::collections::VecDeque<crate::agent_adapter::AgentEvent>,
    answer: String,
    is_terminal: bool,
}

impl A2aAgentSession {
    fn observe(&mut self, value: Value) {
        if self.is_terminal {
            return;
        }
        for event in events_for_stream_value(&value, &mut self.answer) {
            if matches!(
                event,
                crate::agent_adapter::AgentEvent::Completed { .. }
                    | crate::agent_adapter::AgentEvent::Failed { .. }
                    | crate::agent_adapter::AgentEvent::Cancelled
            ) {
                self.is_terminal = true;
            }
            self.pending.push_back(event);
        }
    }
}

fn push_text(
    answer: &mut String,
    events: &mut Vec<crate::agent_adapter::AgentEvent>,
    text: Option<&str>,
) {
    let Some(text) = text.filter(|text| !text.is_empty()) else {
        return;
    };
    if answer.ends_with(text) {
        return;
    }
    answer.push_str(text);
    events.push(crate::agent_adapter::AgentEvent::TextDelta {
        text: text.to_string(),
    });
}

fn push_state(
    answer: &mut String,
    events: &mut Vec<crate::agent_adapter::AgentEvent>,
    state: Option<&str>,
) {
    use crate::agent_adapter::AgentEvent;

    match state {
        Some("TASK_STATE_COMPLETED") => events.push(AgentEvent::Completed {
            final_text: std::mem::take(answer),
        }),
        Some(state @ ("TASK_STATE_FAILED" | "TASK_STATE_REJECTED")) => {
            events.push(AgentEvent::Failed {
                error: format!("the remote A2A task ended: {state}"),
            })
        }
        Some("TASK_STATE_CANCELED") => events.push(AgentEvent::Cancelled),
        _ => {}
    }
}

/// The Delta events one A2A `StreamResponse` carries. Text accumulates in
/// `answer`; binary artifact parts become [`crate::agent_adapter::AgentEvent::Artifact`].
pub fn events_for_stream_value(
    value: &Value,
    answer: &mut String,
) -> Vec<crate::agent_adapter::AgentEvent> {
    let mut events = Vec::new();
    let result = value.get("result").cloned().unwrap_or(Value::Null);
    if let Some(task) = result.get("task") {
        push_text(
            answer,
            &mut events,
            task.pointer("/status/message/parts/0/text")
                .and_then(Value::as_str),
        );
        // The task snapshot is where registered binary artifacts arrive.
        for artifact in task
            .get("artifacts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            push_parts(answer, &mut events, artifact.get("parts"));
        }
        push_state(
            answer,
            &mut events,
            task.pointer("/status/state").and_then(Value::as_str),
        );
    }
    if let Some(update) = result.get("statusUpdate") {
        push_text(
            answer,
            &mut events,
            update
                .pointer("/status/message/parts/0/text")
                .and_then(Value::as_str),
        );
        push_state(
            answer,
            &mut events,
            update.pointer("/status/state").and_then(Value::as_str),
        );
    }
    if let Some(update) = result.get("artifactUpdate") {
        push_parts(answer, &mut events, update.pointer("/artifact/parts"));
    }
    events
}

/// Text parts append to the answer; binary parts become artifact events.
fn push_parts(
    answer: &mut String,
    events: &mut Vec<crate::agent_adapter::AgentEvent>,
    parts: Option<&Value>,
) {
    use crate::agent_adapter::AgentEvent;

    for part in parts.and_then(Value::as_array).into_iter().flatten() {
        if let Some(text) = part.get("text").and_then(Value::as_str) {
            push_text(answer, events, Some(text));
        } else if let Some(raw) = part.get("raw").and_then(Value::as_str) {
            events.push(AgentEvent::Artifact {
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

impl crate::agent_adapter::AgentSession for A2aAgentSession {
    fn session_id(&self) -> &str {
        &self.session_id
    }

    fn next_event(
        &mut self,
        timeout: std::time::Duration,
    ) -> Result<Option<crate::agent_adapter::AgentEvent>, crate::agent_adapter::AgentAdapterError>
    {
        use crate::agent_adapter::AgentAdapterError;

        let deadline = std::time::Instant::now() + timeout;
        loop {
            if let Some(event) = self.pending.pop_front() {
                return Ok(Some(event));
            }
            if self.is_terminal {
                return Ok(None);
            }
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            match self.events.recv_timeout(left) {
                // A frame that maps to no Delta event (for example the first Task
                // replay in `working`) is not the end of the wait.
                Ok(value) => self.observe(value),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => return Ok(None),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(AgentAdapterError::Exited(None))
                }
            }
        }
    }

    fn approve(
        &mut self,
        approval_id: &str,
        _decision: crate::agent_adapter::AgentApprovalDecision,
    ) -> Result<(), crate::agent_adapter::AgentAdapterError> {
        Err(crate::agent_adapter::AgentAdapterError::Refused(format!(
            "the A2A task has no Delta approval {approval_id}; answer it on the remote agent"
        )))
    }

    fn cancel(&mut self) -> Result<(), crate::agent_adapter::AgentAdapterError> {
        self.client
            .cancel_task(&self.task_id)
            .map(|_| ())
            .map_err(crate::agent_adapter::AgentAdapterError::Protocol)
    }

    fn resume(&mut self) -> Result<(), crate::agent_adapter::AgentAdapterError> {
        Err(crate::agent_adapter::AgentAdapterError::Refused(
            "an A2A session cannot be resumed in place; start a new session with its resume point"
                .to_string(),
        ))
    }

    fn resume_point(&self) -> Option<crate::agent_adapter::AgentResumePoint> {
        Some(crate::agent_adapter::AgentResumePoint {
            session_id: self.context_id.clone(),
            checkpoint: json!({"protocol": "a2a", "task_id": self.task_id}),
        })
    }

    fn budget(&self) -> &crate::agent_adapter::AgentBudget {
        &self.budget
    }

    fn usage(&self) -> crate::agent_adapter::AgentBudgetUsage {
        let mut usage = self.usage;
        usage.wall_ms = self.started.elapsed().as_millis() as u64;
        usage
    }
}

fn now_seconds() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64())
        .unwrap_or_default()
}

/// One Runtime frame as an A2A stream response, with whether it ends the task stream.
///
/// A2A v1 status updates carry no `final` flag: the stream ends when the task
/// reaches a terminal state.
pub fn stream_event(frame: &Value, task_id: &str, context_id: &str) -> Option<(Value, bool)> {
    let event_type = frame.get("type").and_then(Value::as_str)?;
    let payload = frame.get("payload").cloned().unwrap_or(Value::Null);
    let status = |state: a2a::TaskState| {
        a2a::StreamResponse::StatusUpdate(a2a::TaskStatusUpdateEvent {
            task_id: task_id.to_string(),
            context_id: context_id.to_string(),
            status: a2a::TaskStatus {
                state,
                message: None,
                timestamp: None,
            },
            metadata: None,
        })
    };
    let (response, terminal) = match event_type {
        "turn_start" => (status(a2a::TaskState::Working), false),
        "assistant_message" => {
            let text = payload
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if text.is_empty() {
                return None;
            }
            let event = a2a::StreamResponse::ArtifactUpdate(a2a::TaskArtifactUpdateEvent {
                task_id: task_id.to_string(),
                context_id: context_id.to_string(),
                artifact: a2a::Artifact {
                    artifact_id: format!("{task_id}-answer"),
                    name: Some("answer".to_string()),
                    description: None,
                    parts: vec![a2a::Part::text(text)],
                    metadata: None,
                    extensions: None,
                },
                append: Some(false),
                last_chunk: Some(true),
                metadata: None,
            });
            (event, false)
        }
        "turn_end" => {
            let state = match payload.get("status").and_then(Value::as_str) {
                Some("completed") => a2a::TaskState::Completed,
                Some("interrupted") => a2a::TaskState::Canceled,
                _ => a2a::TaskState::Failed,
            };
            let terminal = state.is_terminal();
            (status(state), terminal)
        }
        "interrupted" => (status(a2a::TaskState::Canceled), true),
        "error" if payload.get("terminal").and_then(Value::as_bool) == Some(true) => {
            (status(a2a::TaskState::Failed), true)
        }
        _ => return None,
    };
    Some((serde_json::to_value(response).ok()?, terminal))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_version_parameter_is_negotiated() {
        assert!(check_version(None).is_ok());
        assert!(check_version(Some("")).is_ok());
        assert!(check_version(Some("1.0")).is_ok());
        assert!(check_version(Some(" 1.0 ")).is_ok());
        let error = check_version(Some("2.0")).unwrap_err();
        assert_eq!(
            error.to_jsonrpc_error().code,
            a2a::error_code::VERSION_NOT_SUPPORTED
        );
    }

    #[test]
    fn the_card_describes_one_jsonrpc_interface_and_never_leaks_instructions() {
        let rows = vec![json!({
            "name": "weekly-report",
            "description": "Write the weekly report",
            "enabled": true,
            "capabilities": ["file.write", "file.read"],
            "instructions": "SECRET INSTRUCTIONS",
            "permissions": ["workspace.write"],
        })];
        let card = agent_card(
            "http://127.0.0.1:8766/",
            "0.1.0",
            skill_entries(&rows),
            true,
        );
        let value = serde_json::to_value(&card).unwrap();
        assert_eq!(value["name"], "Delta");
        assert_eq!(
            value["supportedInterfaces"][0]["protocolBinding"],
            "JSONRPC"
        );
        assert_eq!(value["supportedInterfaces"][0]["protocolVersion"], "1.0");
        assert_eq!(value["capabilities"]["streaming"], true);
        assert_eq!(value["skills"][0]["id"], "weekly-report");
        assert_eq!(
            value["skills"][0]["tags"],
            json!(["file.read", "file.write"])
        );
        let text = value.to_string();
        assert!(!text.contains("SECRET INSTRUCTIONS"), "{text}");
        assert!(!text.contains("workspace.write"), "{text}");
    }

    #[test]
    fn a_client_url_must_be_plain_http() {
        assert!(A2aClient::new("http://user:pass@127.0.0.1:1", "t", None).is_err());
        assert!(A2aClient::new("ftp://127.0.0.1", "t", None).is_err());
        assert!(A2aClient::new("http://169.254.169.254/latest", "t", None).is_err());
        assert!(A2aClient::new("http://[::]:80", "t", None).is_err());
        assert!(A2aClient::new("http://127.0.0.1:1", "t", None).is_ok());
    }

    #[test]
    fn a_stream_value_maps_to_delta_events() {
        use crate::agent_adapter::AgentEvent;

        let mut answer = String::new();
        let events = events_for_stream_value(
            &json!({"result": {"artifactUpdate": {"artifact": {"parts": [{"text": "hello"}]}}}}),
            &mut answer,
        );
        assert_eq!(
            events,
            vec![AgentEvent::TextDelta {
                text: "hello".to_string()
            }]
        );

        let events = events_for_stream_value(
            &json!({"result": {"artifactUpdate": {"artifact": {"parts": [
                {"raw": "UEs=", "filename": "a.docx", "mediaType": "application/x-test"}
            ]}}}}),
            &mut answer,
        );
        assert_eq!(
            events,
            vec![AgentEvent::Artifact {
                filename: "a.docx".to_string(),
                media_type: "application/x-test".to_string(),
                data: "UEs=".to_string(),
            }]
        );

        // A task snapshot carries the registered binary artifacts.
        let events = events_for_stream_value(
            &json!({"result": {"task": {"id": "t", "status": {"state": "TASK_STATE_WORKING"},
            "artifacts": [{"artifactId": "a", "parts": [
                {"raw": "UEs=", "filename": "r.docx", "mediaType": "application/x-test"}
            ]}]}}}),
            &mut answer,
        );
        assert!(
            events.iter().any(|event| matches!(
                event,
                AgentEvent::Artifact { filename, .. } if filename == "r.docx"
            )),
            "{events:?}"
        );

        let events = events_for_stream_value(
            &json!({"result": {"statusUpdate": {"status": {"state": "TASK_STATE_COMPLETED"}}}}),
            &mut answer,
        );
        assert!(
            matches!(events.as_slice(), [AgentEvent::Completed { .. }]),
            "{events:?}"
        );
    }

    #[test]
    fn remote_agents_round_trip_without_exposing_tokens() {
        let temp = tempfile::tempdir().unwrap();
        {
            let store = A2aAgentStore::open(temp.path()).unwrap();
            let listed = store
                .register(
                    "local",
                    "Local agent",
                    "http://127.0.0.1:9999",
                    "secret-token",
                )
                .unwrap();
            assert_eq!(listed["agents"][0]["id"], "local");
            assert_eq!(listed["agents"][0]["has_token"], true);
            assert!(
                !listed.to_string().contains("secret-token"),
                "a token must never be listed: {listed}"
            );
            assert!(store
                .register("bad", "Bad", "ftp://127.0.0.1", "token")
                .is_err());
            assert!(store
                .register("bad", "Bad", "http://user:pass@127.0.0.1", "token")
                .is_err());
            assert!(store
                .register("bad", "Bad", "http://127.0.0.1", "")
                .is_err());
            let metadata = store
                .register("meta", "Metadata", "http://169.254.169.254/latest", "token")
                .unwrap_err();
            assert!(
                metadata.contains("link-local") || metadata.contains("no agent runs on"),
                "{metadata}"
            );
            assert_eq!(
                classify_a2a_endpoint(temp.path(), "http://127.0.0.1:9").unwrap(),
                "private"
            );
        }
        let reopened = A2aAgentStore::open(temp.path()).unwrap();
        assert_eq!(reopened.list().unwrap()["agents"][0]["enabled"], true);
        reopened.set_enabled("local", false).unwrap();
        let mut registry = crate::agent_adapter::AgentAdapterRegistry::default();
        assert_eq!(reopened.register_enabled(&mut registry).unwrap(), 0);
        reopened.set_enabled("local", true).unwrap();
        assert_eq!(reopened.register_enabled(&mut registry).unwrap(), 1);
        assert_eq!(registry.discover()[0].id, "local");
        reopened.remove("local").unwrap();
        assert_eq!(reopened.list().unwrap()["agents"], json!([]));
    }

    /// A real external A2A agent: DELTA_A2A_TEST_SERVER is its base URL.
    #[test]
    #[ignore = "needs an independent A2A server: set DELTA_A2A_TEST_SERVER"]
    fn a_real_external_agent_answers_a_client_task() {
        let Some(url) = std::env::var_os("DELTA_A2A_TEST_SERVER") else {
            eprintln!("skipped: DELTA_A2A_TEST_SERVER is not set");
            return;
        };
        let client = A2aClient::new(&url.to_string_lossy(), "unused", None).unwrap();
        let card = client.fetch_agent_card().unwrap();
        assert!(!card.name.is_empty());
        let task = client
            .send_message(a2a::Message::new(
                a2a::Role::User,
                vec![a2a::Part::text("hello")],
            ))
            .unwrap();
        assert!(!task.id.is_empty());
        let mut state = task.status.state;
        for _ in 0..100 {
            if state == a2a::TaskState::Completed {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
            state = client.get_task(&task.id).unwrap().status.state;
        }
        panic!("the external agent did not complete the task: {state:?}");
    }

    #[test]
    fn only_enabled_named_skills_are_advertised() {
        let rows = vec![
            json!({"name": "on", "description": "enabled", "enabled": true}),
            json!({"name": "off", "description": "disabled", "enabled": false}),
            json!({"name": "", "description": "nameless", "enabled": true}),
        ];
        let entries = skill_entries(&rows);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "on");
    }
}
