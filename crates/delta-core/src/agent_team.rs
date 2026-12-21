//! Bounded parallel team collaboration.
//!
//! Native leads and the orchestrator picks a bounded set of external agents.
//! Each member runs in its own thread over its own adapter session, with:
//!
//! - a **shared task board** owned by the orchestrator (one task per member,
//!   moved Pending → Running → Done/Failed by the member's thread);
//! - **per-member approvals** routed to Delta (the Inbox in production), never
//!   auto-approved;
//! - **cross-validation**: the members' final answers are compared
//!   deterministically and a disagreement is reported, not smoothed over.
//!
//! The team never gets more authority than a single delegate: every member is
//! one `AgentSession` under the same Runtime rules.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::agent_adapter::{AgentCapabilities, AgentStartRequest};
use crate::agent_delegate::{
    DelegateApproval, DelegateError, DelegateOutcome, DelegateRunner, DelegateState,
};
use crate::agent_orchestrator::{
    AgentOrchestrator, OrchestrationMode, OrchestrationPlan, OrchestrationRequest,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeamTaskState {
    Pending,
    Running,
    Done,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamTask {
    pub id: String,
    pub assignee: String,
    pub prompt: String,
    pub state: TeamTaskState,
}

/// The shared board: one task per member, written by the member's thread.
#[derive(Default)]
pub struct TeamBoard {
    tasks: Mutex<Vec<TeamTask>>,
}

impl TeamBoard {
    fn new(tasks: Vec<TeamTask>) -> Self {
        Self {
            tasks: Mutex::new(tasks),
        }
    }

    pub fn snapshot(&self) -> Vec<TeamTask> {
        self.tasks
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn mark(&self, assignee: &str, state: TeamTaskState) {
        let mut tasks = self.tasks.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(task) = tasks.iter_mut().find(|task| task.assignee == assignee) {
            task.state = state;
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamMemberOutcome {
    pub agent_id: String,
    #[serde(default)]
    pub state: Option<DelegateState>,
    #[serde(default)]
    pub final_text: String,
    #[serde(default)]
    pub approvals: usize,
    #[serde(default)]
    pub error: Option<String>,
}

/// The deterministic comparison of the members' answers.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrossValidation {
    /// True only when at least two members answered and all answers agree.
    pub agree: bool,
    pub answers: usize,
    pub distinct_answers: usize,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamOutcome {
    pub plan: OrchestrationPlan,
    pub members: Vec<TeamMemberOutcome>,
    pub cross_validation: CrossValidation,
    pub board: Vec<TeamTask>,
}

pub struct TeamRunner {
    plan: OrchestrationPlan,
    board: Arc<TeamBoard>,
    members: Vec<(String, DelegateRunner)>,
}

impl std::fmt::Debug for TeamRunner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TeamRunner")
            .field("plan", &self.plan)
            .field(
                "members",
                &self
                    .members
                    .iter()
                    .map(|(id, _)| id.as_str())
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

impl TeamRunner {
    /// Select the team and start every member's session.
    pub fn start(
        orchestrator: &AgentOrchestrator,
        required: AgentCapabilities,
        request: AgentStartRequest,
        team_size: Option<usize>,
    ) -> Result<Self, DelegateError> {
        let mut selection = OrchestrationRequest::new(OrchestrationMode::Team);
        selection.required = required;
        selection.team_size = team_size;
        let plan = orchestrator.select(&selection)?;
        let mut members = Vec::new();
        for agent_id in &plan.delegates {
            let member_request = AgentStartRequest {
                session_id: format!("{}-{agent_id}", request.session_id),
                context: json!({"team": {"agent_id": agent_id, "primary": plan.primary}}),
                ..request.clone()
            };
            members.push((
                agent_id.clone(),
                DelegateRunner::start_for(orchestrator, agent_id, member_request)?,
            ));
        }
        let board = Arc::new(TeamBoard::new(
            members
                .iter()
                .map(|(agent_id, _)| TeamTask {
                    id: format!("task-{agent_id}"),
                    assignee: agent_id.clone(),
                    prompt: request.prompt.clone(),
                    state: TeamTaskState::Pending,
                })
                .collect(),
        ));
        Ok(Self {
            plan,
            board,
            members,
        })
    }

    pub fn plan(&self) -> &OrchestrationPlan {
        &self.plan
    }

    pub fn board(&self) -> Arc<TeamBoard> {
        self.board.clone()
    }

    /// Run every member in parallel and cross-validate their answers.
    ///
    /// `make_approval` is called once per member thread: it must produce an
    /// approval channel scoped to that member (the Inbox implementation
    /// namespaces its tool-call ids).
    pub fn run<F>(self, make_approval: F, timeout: Duration) -> TeamOutcome
    where
        F: Fn(&str) -> Box<dyn DelegateApproval> + Send + Sync,
    {
        let TeamRunner {
            plan,
            board,
            members,
        } = self;
        let results: Vec<(String, Result<DelegateOutcome, DelegateError>)> =
            std::thread::scope(|scope| {
                let mut handles = Vec::new();
                for (agent_id, runner) in members {
                    let board = board.clone();
                    let make = &make_approval;
                    handles.push(scope.spawn(move || {
                        let mut approval = make(&agent_id);
                        board.mark(&agent_id, TeamTaskState::Running);
                        let mut runner = runner;
                        let result =
                            runner.run_with(&mut *approval, timeout, &|| false, &mut |_| {});
                        board.mark(
                            &agent_id,
                            if result.is_ok() {
                                TeamTaskState::Done
                            } else {
                                TeamTaskState::Failed
                            },
                        );
                        (agent_id, result)
                    }));
                }
                handles
                    .into_iter()
                    .map(|handle| handle.join().expect("team member thread"))
                    .collect()
            });

        let members: Vec<TeamMemberOutcome> = results
            .iter()
            .map(|(agent_id, result)| match result {
                Ok(outcome) => TeamMemberOutcome {
                    agent_id: agent_id.clone(),
                    state: Some(outcome.state),
                    final_text: outcome.final_text.clone(),
                    approvals: outcome.approvals,
                    error: None,
                },
                Err(error) => TeamMemberOutcome {
                    agent_id: agent_id.clone(),
                    state: None,
                    final_text: String::new(),
                    approvals: 0,
                    error: Some(error.to_string()),
                },
            })
            .collect();
        let cross_validation = cross_validate(&members);
        TeamOutcome {
            plan,
            members,
            cross_validation,
            board: board.snapshot(),
        }
    }
}

fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn cross_validate(members: &[TeamMemberOutcome]) -> CrossValidation {
    let answers: Vec<String> = members
        .iter()
        .filter(|member| member.error.is_none())
        .map(|member| normalize(&member.final_text))
        .filter(|answer| !answer.is_empty())
        .collect();
    let distinct_answers = answers.iter().collect::<BTreeSet<_>>().len();
    let agree = answers.len() >= 2 && distinct_answers == 1;
    let note = if answers.len() < 2 {
        format!("{} answer(s): not enough to cross-check", answers.len())
    } else if agree {
        format!("{} answers agree", answers.len())
    } else {
        format!(
            "{} answers disagree ({} distinct)",
            answers.len(),
            distinct_answers
        )
    };
    CrossValidation {
        agree,
        answers: answers.len(),
        distinct_answers,
        note,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    use crate::agent_adapter::{
        AgentAdapter, AgentAdapterRegistry, AgentApprovalDecision, AgentApprovalRequest,
        AgentBudget, AgentDescriptor, ProcessAgentAdapter,
    };
    use crate::agent_delegate::InboxApproval;
    use crate::inbox::InboxStore;

    struct AlwaysAllow;

    impl DelegateApproval for AlwaysAllow {
        fn decide(
            &mut self,
            _request: &AgentApprovalRequest,
        ) -> Result<AgentApprovalDecision, String> {
            Ok(AgentApprovalDecision::AllowOnce)
        }
    }

    fn full() -> AgentCapabilities {
        AgentCapabilities {
            streaming: true,
            cancel: true,
            resume: true,
            approvals: true,
            tools: true,
            budget: true,
        }
    }

    fn orchestrator(members: &[(&str, &str)]) -> AgentOrchestrator {
        let mut registry = AgentAdapterRegistry::default();
        for (id, script) in members {
            registry
                .register(Arc::new(ProcessAgentAdapter::new(
                    AgentDescriptor {
                        id: id.to_string(),
                        title: id.to_string(),
                        version: "0.1.0".to_string(),
                        protocols: Vec::new(),
                        capabilities: full(),
                    },
                    crate::agent_adapter::tests::mock_command(script),
                )) as Arc<dyn AgentAdapter>)
                .unwrap();
        }
        AgentOrchestrator::new(registry)
    }

    fn request(session: &str) -> AgentStartRequest {
        AgentStartRequest {
            session_id: session.to_string(),
            workspace: None,
            prompt: "collaborate on the task".to_string(),
            model: None,
            budget: AgentBudget::default(),
            resume: None,
            context: serde_json::Value::Null,
        }
    }

    #[test]
    fn members_run_and_agreeing_answers_validate() {
        let orchestrator = orchestrator(&[("alpha", "complete:same"), ("beta", "complete:same")]);
        let runner = TeamRunner::start(
            &orchestrator,
            AgentCapabilities::default(),
            request("team-1"),
            Some(3),
        )
        .unwrap();
        let outcome = runner.run(|_| Box::new(AlwaysAllow), Duration::from_secs(5));
        assert_eq!(outcome.members.len(), 2);
        assert!(outcome
            .members
            .iter()
            .all(|member| member.state == Some(DelegateState::Completed)));
        assert!(outcome.cross_validation.agree);
        assert_eq!(outcome.cross_validation.distinct_answers, 1);
        assert!(outcome
            .board
            .iter()
            .all(|task| task.state == TeamTaskState::Done));
    }

    #[test]
    fn disagreeing_answers_are_reported_not_smoothed() {
        let orchestrator = orchestrator(&[("alpha", "complete:one"), ("beta", "complete:two")]);
        let runner = TeamRunner::start(
            &orchestrator,
            AgentCapabilities::default(),
            request("team-2"),
            Some(3),
        )
        .unwrap();
        let outcome = runner.run(|_| Box::new(AlwaysAllow), Duration::from_secs(5));
        assert!(!outcome.cross_validation.agree);
        assert_eq!(outcome.cross_validation.answers, 2);
        assert_eq!(outcome.cross_validation.distinct_answers, 2);
    }

    #[test]
    fn one_failed_member_does_not_stop_the_others() {
        let orchestrator = orchestrator(&[("alpha", "crash"), ("beta", "complete:ok")]);
        let runner = TeamRunner::start(
            &orchestrator,
            AgentCapabilities::default(),
            request("team-3"),
            Some(3),
        )
        .unwrap();
        let outcome = runner.run(|_| Box::new(AlwaysAllow), Duration::from_secs(5));
        assert!(outcome.members.iter().any(|member| member.error.is_some()));
        assert!(outcome
            .members
            .iter()
            .any(|member| member.state == Some(DelegateState::Completed)));
        assert!(outcome
            .board
            .iter()
            .any(|task| task.state == TeamTaskState::Failed));
        assert!(outcome
            .board
            .iter()
            .any(|task| task.state == TeamTaskState::Done));
    }

    #[test]
    fn every_member_approval_is_a_separate_inbox_item() {
        let temp = tempfile::tempdir().unwrap();
        let orchestrator = orchestrator(&[("alpha", "approval"), ("beta", "approval")]);
        let runner = TeamRunner::start(
            &orchestrator,
            AgentCapabilities::default(),
            request("team-4"),
            Some(3),
        )
        .unwrap();
        let inbox = Arc::new(InboxStore::open(temp.path().join("inbox.json")).unwrap());
        let inbox_for_team = inbox.clone();
        let handle = std::thread::spawn(move || {
            runner.run(
                move |member| {
                    Box::new(
                        InboxApproval::new(inbox_for_team.clone(), "team-4")
                            .with_namespace(member)
                            .with_timeout(Duration::from_secs(10)),
                    )
                },
                Duration::from_secs(5),
            )
        });

        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            assert!(
                Instant::now() < deadline,
                "both members' approvals never appeared together"
            );
            let pending = inbox.list(Some("team-4"), Some("pending"));
            // Both items pending at once is the proof the members started in parallel.
            if pending.len() >= 2 {
                for item in pending {
                    let _ = inbox.resolve(&item.id, "allow").unwrap();
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let outcome = handle.join().unwrap();
        assert_eq!(outcome.members.len(), 2);
        assert!(outcome.members.iter().all(|member| member.approvals == 1));
        assert!(outcome.cross_validation.agree);
    }

    #[test]
    fn a_team_that_cannot_be_filled_is_refused() {
        let orchestrator = orchestrator(&[("alpha", "complete:x")]);
        let error = TeamRunner::start(
            &orchestrator,
            AgentCapabilities::default(),
            request("team-5"),
            Some(3),
        )
        .unwrap_err();
        assert!(matches!(error, DelegateError::Selection(_)), "{error:?}");
    }

    /// Two real ACP agents, when the environment names one:
    /// `DELTA_ACP_TEST_SERVER='{"program":"...","args":["acp"],"env":{...},"event_stream":"stdout"}'`.
    /// Each adapter owns its own agent process; the team runs them in parallel and
    /// cross-validates their answers. Opt-in so the normal suite stays hermetic.
    #[test]
    #[ignore = "needs a real ACP agent: set DELTA_ACP_TEST_SERVER to a JSON ProcessCommand"]
    fn a_real_team_cross_validates_two_acp_agents() {
        use crate::agent_adapter::{
            AgentAdapterRegistry, AgentDescriptor, AgentProtocol, ProcessCommand,
        };

        let Some(raw) = std::env::var_os("DELTA_ACP_TEST_SERVER") else {
            eprintln!("skipped: DELTA_ACP_TEST_SERVER is not set");
            return;
        };
        let command: ProcessCommand =
            serde_json::from_str(&raw.to_string_lossy()).expect("DELTA_ACP_TEST_SERVER is JSON");
        let mut registry = AgentAdapterRegistry::default();
        for id in ["real-acp-a", "real-acp-b"] {
            let descriptor = AgentDescriptor {
                id: id.to_string(),
                title: id.to_string(),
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
            registry
                .register(Arc::new(crate::acp_adapter::AcpAgentAdapter::new(
                    descriptor,
                    command.clone(),
                )))
                .unwrap();
        }
        let orchestrator = crate::agent_orchestrator::AgentOrchestrator::new(registry);
        let runner = TeamRunner::start(
            &orchestrator,
            AgentCapabilities::default(),
            request("real-team"),
            Some(3),
        )
        .unwrap();
        let outcome = runner.run(|_| Box::new(AlwaysAllow), Duration::from_secs(180));
        eprintln!(
            "members={:?} agree={} answers={} distinct={}",
            outcome
                .members
                .iter()
                .map(|member| (&member.agent_id, member.state, &member.error))
                .collect::<Vec<_>>(),
            outcome.cross_validation.agree,
            outcome.cross_validation.answers,
            outcome.cross_validation.distinct_answers
        );
        assert_eq!(outcome.members.len(), 2);
        assert!(
            outcome.members.iter().all(|member| member.error.is_none()),
            "{:?}",
            outcome.members
        );
        assert!(outcome.cross_validation.answers >= 2, "{outcome:?}");
        assert!(outcome
            .board
            .iter()
            .all(|task| task.state == TeamTaskState::Done));
    }
}
