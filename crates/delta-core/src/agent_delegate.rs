//! Controlled Delegate execution loop.
//!
//! Native leads: the orchestrator chooses one external agent, and this runner
//! drives that agent's session while Delta keeps the authority. Every approval
//! the external agent asks for is routed to a [`DelegateApproval`] implementation
//! (the Runtime's Inbox in production, never an automatic yes), and the run stops
//! when the session's budget is exceeded.
//!
//! The runner does not give the delegate tools, filesystem access or network
//! permission of its own: those are whatever the adapter's process was
//! configured with, and the external agent remains governed by Delta's policy
//! when its calls are routed back.

use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::agent_adapter::{
    AgentAdapterError, AgentApprovalDecision, AgentApprovalRequest, AgentBudgetUsage,
    AgentCapabilities, AgentEvent, AgentSession, AgentStartRequest,
};
use crate::agent_orchestrator::{
    AgentOrchestrator, OrchestrationError, OrchestrationMode, OrchestrationPlan,
    OrchestrationRequest,
};
use crate::inbox::InboxStore;

/// Most events one delegated run may produce before it is stopped.
pub const DELEGATE_MAX_EVENTS: usize = 10_000;
/// How often the Inbox approval polls for a user decision.
pub const INBOX_APPROVAL_POLL: Duration = Duration::from_millis(100);

/// Who answers an external agent's approval request. The Runtime implements
/// this by parking the request in the Inbox and waiting for the user.
pub trait DelegateApproval {
    fn decide(&mut self, request: &AgentApprovalRequest) -> Result<AgentApprovalDecision, String>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DelegateState {
    Completed,
    Cancelled,
}

#[derive(Debug, Clone)]
pub struct DelegateOutcome {
    pub plan: OrchestrationPlan,
    pub state: DelegateState,
    pub events: Vec<AgentEvent>,
    pub usage: AgentBudgetUsage,
    pub approvals: usize,
    pub final_text: String,
    /// Where a later session can resume this agent, when it supports that.
    pub resume: Option<crate::agent_adapter::AgentResumePoint>,
}

#[derive(Debug)]
pub enum DelegateError {
    Selection(OrchestrationError),
    Adapter(AgentAdapterError),
    Approval(String),
    BudgetExceeded(&'static str),
    NoDelegate,
    NoAuthority,
    EventLimit,
    TimedOut,
}

impl fmt::Display for DelegateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DelegateError::Selection(error) => write!(f, "agent selection failed: {error}"),
            DelegateError::Adapter(error) => write!(f, "delegate adapter failed: {error}"),
            DelegateError::Approval(error) => write!(f, "approval failed: {error}"),
            DelegateError::BudgetExceeded(reason) => {
                write!(f, "the delegated run exceeded its budget: {reason}")
            }
            DelegateError::NoDelegate => write!(f, "the selection named no delegate"),
            DelegateError::NoAuthority => {
                write!(f, "the session has no state directory for approvals")
            }
            DelegateError::EventLimit => write!(
                f,
                "the delegated run produced more than {DELEGATE_MAX_EVENTS} events"
            ),
            DelegateError::TimedOut => write!(f, "the delegated run produced no event in time"),
        }
    }
}

impl std::error::Error for DelegateError {}

impl From<OrchestrationError> for DelegateError {
    fn from(error: OrchestrationError) -> Self {
        DelegateError::Selection(error)
    }
}

impl From<AgentAdapterError> for DelegateError {
    fn from(error: AgentAdapterError) -> Self {
        DelegateError::Adapter(error)
    }
}

/// Drives one delegate session chosen by the orchestrator.
pub struct DelegateRunner {
    plan: OrchestrationPlan,
    session: Box<dyn AgentSession>,
}

impl fmt::Debug for DelegateRunner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DelegateRunner")
            .field("plan", &self.plan)
            .field("session", &self.session.session_id())
            .finish()
    }
}

impl DelegateRunner {
    /// Select a delegate for `request` and start its session.
    pub fn start(
        orchestrator: &AgentOrchestrator,
        required: AgentCapabilities,
        request: AgentStartRequest,
    ) -> Result<Self, DelegateError> {
        let mut selection = OrchestrationRequest::new(OrchestrationMode::Delegate);
        selection.required = required;
        let plan = orchestrator.select(&selection)?;
        let delegate_id = plan
            .delegates
            .first()
            .ok_or(DelegateError::NoDelegate)?
            .clone();
        let adapter = orchestrator
            .registry()
            .get(&delegate_id)
            .ok_or(DelegateError::NoDelegate)?;
        let context = json!({"orchestration": &plan, "agent_context": request.context});
        let session = adapter.start(AgentStartRequest { context, ..request })?;
        Ok(Self { plan, session })
    }

    /// Start a session for a named adapter without running selection (a team member).
    pub fn start_for(
        orchestrator: &AgentOrchestrator,
        agent_id: &str,
        request: AgentStartRequest,
    ) -> Result<Self, DelegateError> {
        let adapter = orchestrator.registry().get(agent_id).ok_or_else(|| {
            DelegateError::Adapter(AgentAdapterError::UnknownAdapter(agent_id.to_string()))
        })?;
        let plan = OrchestrationPlan {
            mode: OrchestrationMode::Team,
            primary: crate::agent_orchestrator::NATIVE_AGENT_ID.to_string(),
            delegates: vec![agent_id.to_string()],
            reason: "team member".to_string(),
        };
        let session = adapter.start(request)?;
        Ok(Self { plan, session })
    }

    pub fn plan(&self) -> &OrchestrationPlan {
        &self.plan
    }

    /// Read and act on events until the session ends, its budget is exceeded, or
    /// an approval cannot be answered. `timeout` bounds each wait for an event.
    pub fn run(
        &mut self,
        approval: &mut dyn DelegateApproval,
        timeout: Duration,
    ) -> Result<DelegateOutcome, DelegateError> {
        self.run_with(approval, timeout, &|| false, &mut |_| {})
    }

    /// [`Self::run`] with the Runtime's hooks: `should_cancel` is checked between
    /// events, and every observed event is handed to `on_event` before it is acted on.
    pub fn run_with(
        &mut self,
        approval: &mut dyn DelegateApproval,
        timeout: Duration,
        should_cancel: &dyn Fn() -> bool,
        on_event: &mut dyn FnMut(&AgentEvent),
    ) -> Result<DelegateOutcome, DelegateError> {
        let mut events = Vec::new();
        let mut approvals = 0_usize;
        loop {
            if should_cancel() {
                let _ = self.session.cancel();
                return Ok(DelegateOutcome {
                    plan: self.plan.clone(),
                    state: DelegateState::Cancelled,
                    events,
                    usage: self.session.usage(),
                    approvals,
                    final_text: String::new(),
                    resume: self.session.resume_point(),
                });
            }
            let Some(event) = self.session.next_event(timeout)? else {
                return Err(DelegateError::TimedOut);
            };
            if let AgentEvent::ApprovalRequired { request } = &event {
                approvals += 1;
                let decision = match approval.decide(request) {
                    Ok(decision) => decision,
                    Err(error) => {
                        let _ = self.session.cancel();
                        return Err(DelegateError::Approval(error));
                    }
                };
                self.session.approve(&request.id, decision)?;
            }
            events.push(event.clone());
            on_event(&event);
            if events.len() > DELEGATE_MAX_EVENTS {
                let _ = self.session.cancel();
                return Err(DelegateError::EventLimit);
            }
            let usage = self.session.usage();
            if let Some(reason) = usage.exceeds(self.session.budget()) {
                let _ = self.session.cancel();
                return Err(DelegateError::BudgetExceeded(reason));
            }
            match event {
                AgentEvent::Completed { final_text } => {
                    return Ok(DelegateOutcome {
                        plan: self.plan.clone(),
                        state: DelegateState::Completed,
                        events,
                        usage,
                        approvals,
                        final_text,
                        resume: self.session.resume_point(),
                    })
                }
                AgentEvent::Cancelled => {
                    return Ok(DelegateOutcome {
                        plan: self.plan.clone(),
                        state: DelegateState::Cancelled,
                        events,
                        usage,
                        approvals,
                        final_text: String::new(),
                        resume: self.session.resume_point(),
                    })
                }
                AgentEvent::Failed { error } => {
                    return Err(DelegateError::Adapter(AgentAdapterError::Protocol(error)))
                }
                _ => {}
            }
        }
    }

    pub fn cancel(&mut self) -> Result<(), DelegateError> {
        self.session.cancel().map_err(Into::into)
    }
}

/// Routes approvals through Delta's durable Inbox and waits for the user.
///
/// The item is written to the same `inbox.json` the Runtime and UI read, so a
/// decision made anywhere in the product answers it. Nothing is auto-approved:
/// a missing decision times out and the delegate is refused.
pub struct InboxApproval {
    store: Arc<InboxStore>,
    session_id: String,
    namespace: Option<String>,
    timeout: Duration,
    poll: Duration,
}

impl InboxApproval {
    /// Use the Runtime's Inbox authority (one shared store, not one per thread).
    pub fn new(store: Arc<InboxStore>, session_id: impl Into<String>) -> Self {
        Self {
            store,
            session_id: session_id.into(),
            namespace: None,
            timeout: Duration::from_secs(300),
            poll: INBOX_APPROVAL_POLL,
        }
    }

    /// Prefix the tool-call id, so two agents that both call their request
    /// "approval-1" do not share one Inbox item.
    pub fn with_namespace(mut self, namespace: impl Into<String>) -> Self {
        self.namespace = Some(namespace.into());
        self
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }
}

fn decision_from_resolution(resolution: &str) -> Result<AgentApprovalDecision, String> {
    match resolution.trim().to_ascii_lowercase().as_str() {
        "allow" | "approve" | "approved" | "yes" | "once" => Ok(AgentApprovalDecision::AllowOnce),
        "always_tool" | "always_command" | "always_task" | "always_workspace" => {
            Ok(AgentApprovalDecision::AllowAlways)
        }
        "deny" | "reject" | "no" => Ok(AgentApprovalDecision::Deny),
        other => Err(format!("unsupported approval resolution: {other}")),
    }
}

impl DelegateApproval for InboxApproval {
    fn decide(&mut self, request: &AgentApprovalRequest) -> Result<AgentApprovalDecision, String> {
        let tool_call_id = match &self.namespace {
            Some(namespace) => format!("{namespace}:{}", request.id),
            None => request.id.clone(),
        };
        let item = self
            .store
            .add_approval(
                &self.session_id,
                &tool_call_id,
                &request.tool,
                &request.arguments,
                &request.reason,
            )
            .map_err(|error| error.to_string())?;
        let deadline = Instant::now() + self.timeout;
        loop {
            let current = self
                .store
                .get(&item.id)
                .ok_or_else(|| "the approval disappeared from the Inbox".to_string())?;
            if current.state != "pending" {
                let resolution = current.resolution.unwrap_or_default();
                return decision_from_resolution(&resolution);
            }
            if Instant::now() >= deadline {
                return Err(format!("approval {} timed out", item.id));
            }
            std::thread::sleep(self.poll);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::sync::Arc;

    use crate::agent_adapter::{AgentAdapterRegistry, AgentBudget};

    fn orchestrator(script: &str) -> AgentOrchestrator {
        let mut registry = AgentAdapterRegistry::default();
        registry
            .register(Arc::new(crate::agent_adapter::tests::mock_adapter(script)))
            .unwrap();
        AgentOrchestrator::new(registry)
    }

    fn start(script: &str, budget: AgentBudget) -> DelegateRunner {
        let request = AgentStartRequest {
            session_id: "delegate-1".to_string(),
            workspace: None,
            prompt: "do the subtask".to_string(),
            model: None,
            budget,
            resume: None,
            context: Value::Null,
        };
        DelegateRunner::start(&orchestrator(script), AgentCapabilities::default(), request).unwrap()
    }

    struct Recording {
        seen: Vec<AgentApprovalRequest>,
        decision: Option<AgentApprovalDecision>,
        fail: bool,
    }

    impl Default for Recording {
        fn default() -> Self {
            Self {
                seen: Vec::new(),
                decision: Some(AgentApprovalDecision::AllowOnce),
                fail: false,
            }
        }
    }

    impl DelegateApproval for Recording {
        fn decide(
            &mut self,
            request: &AgentApprovalRequest,
        ) -> Result<AgentApprovalDecision, String> {
            self.seen.push(request.clone());
            if self.fail {
                return Err("no user is available".to_string());
            }
            Ok(self.decision.unwrap_or(AgentApprovalDecision::AllowOnce))
        }
    }

    #[test]
    fn a_delegate_runs_under_native_leadership() {
        let mut runner = start("complete", AgentBudget::default());
        assert_eq!(
            runner.plan().primary,
            crate::agent_orchestrator::NATIVE_AGENT_ID
        );
        assert_eq!(runner.plan().delegates, vec!["mock-process".to_string()]);
        let outcome = runner
            .run(&mut Recording::default(), Duration::from_secs(5))
            .unwrap();
        assert_eq!(outcome.state, DelegateState::Completed);
        assert_eq!(outcome.final_text, "hello");
        assert_eq!(outcome.approvals, 0);
        let types: Vec<String> = outcome
            .events
            .iter()
            .map(|event| {
                serde_json::to_value(event).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        assert_eq!(types.first().map(String::as_str), Some("started"));
        assert!(types.contains(&"text_delta".to_string()));
        assert_eq!(types.last().map(String::as_str), Some("completed"));
    }

    #[test]
    fn an_approval_is_asked_and_allowed() {
        let mut runner = start("approval", AgentBudget::default());
        let mut approval = Recording::default();
        let outcome = runner.run(&mut approval, Duration::from_secs(5)).unwrap();
        assert_eq!(outcome.approvals, 1);
        assert_eq!(approval.seen.len(), 1);
        assert_eq!(approval.seen[0].tool, "write_file");
        assert!(outcome
            .events
            .iter()
            .any(|event| matches!(event, AgentEvent::ToolFinished { ok: true, .. })));
    }

    #[test]
    fn an_approval_can_be_denied() {
        let mut runner = start("approval", AgentBudget::default());
        let mut approval = Recording {
            decision: Some(AgentApprovalDecision::Deny),
            ..Recording::default()
        };
        let outcome = runner.run(&mut approval, Duration::from_secs(5)).unwrap();
        assert!(outcome
            .events
            .iter()
            .any(|event| matches!(event, AgentEvent::ToolFinished { ok: false, .. })));
    }

    #[test]
    fn a_failing_approval_handler_stops_the_run() {
        let mut runner = start("approval", AgentBudget::default());
        let mut approval = Recording {
            fail: true,
            ..Recording::default()
        };
        let error = runner
            .run(&mut approval, Duration::from_secs(5))
            .unwrap_err();
        assert!(matches!(error, DelegateError::Approval(_)), "{error:?}");
    }

    #[test]
    fn the_budget_stops_the_run() {
        let budget = AgentBudget {
            max_tokens: Some(12),
            ..AgentBudget::default()
        };
        let mut runner = start("usage", budget);
        let error = runner
            .run(&mut Recording::default(), Duration::from_secs(5))
            .unwrap_err();
        assert!(
            matches!(error, DelegateError::BudgetExceeded("tokens")),
            "{error:?}"
        );
    }

    #[test]
    fn selection_without_an_external_agent_is_refused() {
        let request = AgentStartRequest {
            session_id: "delegate-1".to_string(),
            workspace: None,
            prompt: "do the subtask".to_string(),
            model: None,
            budget: AgentBudget::default(),
            resume: None,
            context: Value::Null,
        };
        let error = DelegateRunner::start(
            &AgentOrchestrator::new(AgentAdapterRegistry::default()),
            AgentCapabilities::default(),
            request,
        )
        .unwrap_err();
        assert!(matches!(error, DelegateError::Selection(_)), "{error:?}");
    }

    #[test]
    fn an_inbox_approval_wakes_the_delegate_when_the_user_decides() {
        let temp = tempfile::tempdir().unwrap();
        let mut runner = start("approval", AgentBudget::default());
        let inbox = Arc::new(InboxStore::open(temp.path().join("inbox.json")).unwrap());
        let inbox_for_run = inbox.clone();
        let handle = std::thread::spawn(move || {
            let mut approval = InboxApproval::new(inbox_for_run, "delegate-1")
                .with_timeout(Duration::from_secs(10));
            runner.run(&mut approval, Duration::from_secs(5))
        });

        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            assert!(
                Instant::now() < deadline,
                "the delegate never asked for approval"
            );
            if let Some(item) = inbox
                .list(Some("delegate-1"), Some("pending"))
                .first()
                .cloned()
            {
                let _ = inbox.resolve(&item.id, "allow").unwrap();
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let outcome = handle.join().unwrap().unwrap();
        assert_eq!(outcome.approvals, 1);
        assert_eq!(outcome.state, DelegateState::Completed);
    }

    /// A real ACP agent, when the environment names one: the Delegate path must reach it.
    /// A complete turn needs that agent's model credentials; without them the agent's own
    /// refusal is the recorded outcome.
    #[test]
    #[ignore = "needs a real ACP agent: set DELTA_ACP_TEST_SERVER to a JSON ProcessCommand"]
    fn a_real_acp_delegate_turn_reaches_the_agent() {
        use crate::agent_adapter::{
            AgentAdapterRegistry, AgentBudget, AgentCapabilities, AgentDescriptor, AgentProtocol,
            AgentStartRequest, ProcessCommand,
        };

        let Some(raw) = std::env::var_os("DELTA_ACP_TEST_SERVER") else {
            eprintln!("skipped: DELTA_ACP_TEST_SERVER is not set");
            return;
        };
        let command: ProcessCommand =
            serde_json::from_str(&raw.to_string_lossy()).expect("DELTA_ACP_TEST_SERVER is JSON");
        let descriptor = AgentDescriptor {
            id: "real-acp".to_string(),
            title: "Real ACP agent".to_string(),
            version: "0.1.0".to_string(),
            protocols: vec![AgentProtocol::Acp],
            capabilities: AgentCapabilities {
                streaming: true,
                cancel: true,
                approvals: true,
                tools: true,
                budget: true,
                resume: false,
            },
        };
        let mut registry = AgentAdapterRegistry::default();
        registry
            .register(std::sync::Arc::new(
                crate::acp_adapter::AcpAgentAdapter::new(descriptor, command),
            ))
            .unwrap();
        let orchestrator = crate::agent_orchestrator::AgentOrchestrator::new(registry);
        let request = AgentStartRequest {
            session_id: "delegate-real".to_string(),
            workspace: None,
            prompt: "Reply with exactly ACP-OK.".to_string(),
            model: None,
            budget: AgentBudget {
                max_wall_ms: Some(120_000),
                ..AgentBudget::default()
            },
            resume: None,
            context: serde_json::Value::Null,
        };
        let mut runner =
            match DelegateRunner::start(&orchestrator, AgentCapabilities::default(), request) {
                Ok(runner) => runner,
                Err(error) => {
                    eprintln!("the real delegate could not start: {error}");
                    return;
                }
            };
        let mut approval = Recording::default();
        match runner.run(&mut approval, Duration::from_secs(60)) {
            Ok(outcome) => {
                assert_eq!(outcome.state, DelegateState::Completed);
                assert!(
                    !outcome.final_text.trim().is_empty(),
                    "the real agent returned no text"
                );
                eprintln!("the real delegate answered: {:?}", outcome.final_text);
            }
            Err(DelegateError::Adapter(error)) => {
                eprintln!("the real agent refused the turn: {error}")
            }
            Err(other) => panic!("unexpected delegate failure: {other}"),
        }
    }
}
