//! Protocol-neutral agent selection.
//!
//! The orchestrator decides *which* agent handles a task. It executes nothing:
//! the Runtime keeps authority over runs, approvals, tools and budgets, and an
//! adapter only supplies the external agent's process and event stream.
//!
//! Selection is deterministic: candidates are filtered by authorization and
//! declared capabilities, then ordered by id. A mode the available agents cannot
//! honour is refused, never silently downgraded to a different agent.

use serde::{Deserialize, Serialize};

use crate::agent_adapter::{AgentAdapterRegistry, AgentCapabilities, AgentDescriptor};

/// The id of Delta's own agent. It is always a valid selection target.
pub const NATIVE_AGENT_ID: &str = "delta-native";
/// Most agents one team may contain.
pub const MAX_TEAM_SIZE: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrchestrationMode {
    /// Delta's own agent, the default.
    Native,
    /// The agent the user named.
    Direct,
    /// The preferred agent when it can do the task, otherwise native.
    Auto,
    /// Native drives; one external agent gets a bounded subtask.
    Delegate,
    /// Several agents work in parallel for cross-validation.
    Team,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskComplexity {
    Simple,
    #[default]
    Standard,
    Complex,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrchestrationRequest {
    pub mode: OrchestrationMode,
    /// The target for `Direct`, and the preference for `Auto`.
    #[serde(default)]
    pub agent_id: Option<String>,
    /// How many agents a `Team` should have (clamped to `2..=MAX_TEAM_SIZE`).
    #[serde(default)]
    pub team_size: Option<usize>,
    /// Capabilities the chosen agent(s) must declare.
    #[serde(default)]
    pub required: AgentCapabilities,
    #[serde(default)]
    pub complexity: TaskComplexity,
    /// Explicit authorization filter; `None` means every registered adapter is allowed.
    #[serde(default)]
    pub allowed_agents: Option<Vec<String>>,
}

impl OrchestrationRequest {
    pub fn new(mode: OrchestrationMode) -> Self {
        Self {
            mode,
            agent_id: None,
            team_size: None,
            required: AgentCapabilities::default(),
            complexity: TaskComplexity::default(),
            allowed_agents: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrchestrationPlan {
    pub mode: OrchestrationMode,
    pub primary: String,
    pub delegates: Vec<String>,
    /// Why this selection was made, for the audit trail and the UI.
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OrchestrationError {
    MissingAgent,
    UnknownAgent(String),
    NotAuthorized(String),
    MissingCapabilities {
        agent: String,
        missing: Vec<&'static str>,
    },
    NoCapableAgent(Vec<&'static str>),
    TeamTooSmall {
        requested: usize,
        available: usize,
    },
}

impl std::fmt::Display for OrchestrationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OrchestrationError::MissingAgent => {
                write!(f, "this mode needs an agent id")
            }
            OrchestrationError::UnknownAgent(id) => write!(f, "unknown agent: {id}"),
            OrchestrationError::NotAuthorized(id) => {
                write!(f, "agent {id} is not authorized for this task")
            }
            OrchestrationError::MissingCapabilities { agent, missing } => {
                write!(
                    f,
                    "agent {agent} does not support: {}",
                    missing.join(", ")
                )
            }
            OrchestrationError::NoCapableAgent(missing) => {
                if missing.is_empty() {
                    write!(f, "no external agent is available")
                } else {
                    write!(f, "no available agent supports: {}", missing.join(", "))
                }
            }
            OrchestrationError::TeamTooSmall {
                requested,
                available,
            } => write!(
                f,
                "a team of {requested} was requested but only {available} capable agents are available"
            ),
        }
    }
}

impl std::error::Error for OrchestrationError {}

/// Delta's own agent as the orchestrator sees it.
pub fn native_descriptor() -> AgentDescriptor {
    AgentDescriptor {
        id: NATIVE_AGENT_ID.to_string(),
        title: "Delta Native".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        protocols: Vec::new(),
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

/// Routes a request to one agent, or to a team of agents.
pub struct AgentOrchestrator {
    registry: AgentAdapterRegistry,
    native: AgentDescriptor,
}

impl AgentOrchestrator {
    pub fn new(registry: AgentAdapterRegistry) -> Self {
        Self {
            registry,
            native: native_descriptor(),
        }
    }

    pub fn registry(&self) -> &AgentAdapterRegistry {
        &self.registry
    }

    pub fn native(&self) -> &AgentDescriptor {
        &self.native
    }

    pub fn select(
        &self,
        request: &OrchestrationRequest,
    ) -> Result<OrchestrationPlan, OrchestrationError> {
        match request.mode {
            OrchestrationMode::Native => self.select_native(request),
            OrchestrationMode::Direct => self.select_direct(request),
            OrchestrationMode::Auto => self.select_auto(request),
            OrchestrationMode::Delegate => self.select_delegate(request),
            OrchestrationMode::Team => self.select_team(request),
        }
    }

    fn select_native(
        &self,
        request: &OrchestrationRequest,
    ) -> Result<OrchestrationPlan, OrchestrationError> {
        self.require_capable(&self.native, &request.required)?;
        Ok(self.plan(
            OrchestrationMode::Native,
            NATIVE_AGENT_ID,
            Vec::new(),
            "native is the default agent",
        ))
    }

    fn select_direct(
        &self,
        request: &OrchestrationRequest,
    ) -> Result<OrchestrationPlan, OrchestrationError> {
        let id = request
            .agent_id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .ok_or(OrchestrationError::MissingAgent)?;
        let descriptor = self.find(id)?;
        self.require_authorized(request, id)?;
        self.require_capable(&descriptor, &request.required)?;
        Ok(self.plan(
            OrchestrationMode::Direct,
            id,
            Vec::new(),
            "the user named this agent",
        ))
    }

    fn select_auto(
        &self,
        request: &OrchestrationRequest,
    ) -> Result<OrchestrationPlan, OrchestrationError> {
        // A simple task never gets a heavier agent just because one is configured.
        if request.complexity == TaskComplexity::Simple {
            return self.select_native(request);
        }
        if let Some(preferred) = request
            .agent_id
            .as_deref()
            .filter(|id| !id.trim().is_empty() && *id != NATIVE_AGENT_ID)
        {
            let descriptor = self.find(preferred)?;
            self.require_authorized(request, preferred)?;
            self.require_capable(&descriptor, &request.required)?;
            return Ok(self.plan(
                OrchestrationMode::Auto,
                preferred,
                Vec::new(),
                "the preferred agent can handle the task",
            ));
        }
        self.select_native(request)
    }

    fn select_delegate(
        &self,
        request: &OrchestrationRequest,
    ) -> Result<OrchestrationPlan, OrchestrationError> {
        self.require_capable(&self.native, &request.required)?;
        let delegate = self.capable_external(request).into_iter().next();
        let Some(delegate) = delegate else {
            return Err(OrchestrationError::NoCapableAgent(
                request.required.required_names(),
            ));
        };
        Ok(self.plan(
            OrchestrationMode::Delegate,
            NATIVE_AGENT_ID,
            vec![delegate.id],
            "native drives and delegates a bounded subtask",
        ))
    }

    fn select_team(
        &self,
        request: &OrchestrationRequest,
    ) -> Result<OrchestrationPlan, OrchestrationError> {
        let requested = request.team_size.unwrap_or(2).clamp(2, MAX_TEAM_SIZE);
        self.require_capable(&self.native, &request.required)?;
        let mut members = vec![NATIVE_AGENT_ID.to_string()];
        for descriptor in self.capable_external(request) {
            if members.len() == requested {
                break;
            }
            members.push(descriptor.id);
        }
        if members.len() < requested {
            return Err(OrchestrationError::TeamTooSmall {
                requested,
                available: members.len(),
            });
        }
        let primary = members.remove(0);
        Ok(self.plan(
            OrchestrationMode::Team,
            primary,
            members,
            "a team works in parallel for cross-validation",
        ))
    }

    fn plan(
        &self,
        mode: OrchestrationMode,
        primary: impl Into<String>,
        delegates: Vec<String>,
        reason: &str,
    ) -> OrchestrationPlan {
        OrchestrationPlan {
            mode,
            primary: primary.into(),
            delegates,
            reason: reason.to_string(),
        }
    }

    fn find(&self, id: &str) -> Result<AgentDescriptor, OrchestrationError> {
        if id == NATIVE_AGENT_ID {
            return Ok(self.native.clone());
        }
        self.registry
            .discover()
            .into_iter()
            .find(|descriptor| descriptor.id == id)
            .ok_or_else(|| OrchestrationError::UnknownAgent(id.to_string()))
    }

    fn require_authorized(
        &self,
        request: &OrchestrationRequest,
        id: &str,
    ) -> Result<(), OrchestrationError> {
        let is_allowed = request
            .allowed_agents
            .as_ref()
            .is_none_or(|allowed| allowed.iter().any(|candidate| candidate == id));
        if is_allowed {
            Ok(())
        } else {
            Err(OrchestrationError::NotAuthorized(id.to_string()))
        }
    }

    fn require_capable(
        &self,
        descriptor: &AgentDescriptor,
        required: &AgentCapabilities,
    ) -> Result<(), OrchestrationError> {
        let missing = descriptor.capabilities.missing(required);
        if missing.is_empty() {
            Ok(())
        } else {
            Err(OrchestrationError::MissingCapabilities {
                agent: descriptor.id.clone(),
                missing,
            })
        }
    }

    /// Authorized external adapters that declare every required capability, by id.
    fn capable_external(&self, request: &OrchestrationRequest) -> Vec<AgentDescriptor> {
        self.registry
            .discover()
            .into_iter()
            .filter(|descriptor| descriptor.id != NATIVE_AGENT_ID)
            .filter(|descriptor| self.require_authorized(request, &descriptor.id).is_ok())
            .filter(|descriptor| {
                descriptor
                    .capabilities
                    .missing(&request.required)
                    .is_empty()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    use crate::agent_adapter::{AgentAdapter, ProcessAgentAdapter, ProcessCommand};

    fn adapter(id: &str, capabilities: AgentCapabilities) -> Arc<dyn AgentAdapter> {
        Arc::new(ProcessAgentAdapter::new(
            AgentDescriptor {
                id: id.to_string(),
                title: id.to_string(),
                version: "0.1.0".to_string(),
                protocols: Vec::new(),
                capabilities,
            },
            ProcessCommand::new("unused"),
        ))
    }

    fn registry(adapters: Vec<Arc<dyn AgentAdapter>>) -> AgentAdapterRegistry {
        let mut registry = AgentAdapterRegistry::default();
        for adapter in adapters {
            registry.register(adapter).unwrap();
        }
        registry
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

    #[test]
    fn native_is_the_default_and_needs_no_registry() {
        let orchestrator = AgentOrchestrator::new(AgentAdapterRegistry::default());
        let plan = orchestrator
            .select(&OrchestrationRequest::new(OrchestrationMode::Native))
            .unwrap();
        assert_eq!(plan.primary, NATIVE_AGENT_ID);
        assert!(plan.delegates.is_empty());
        assert_eq!(plan.mode, OrchestrationMode::Native);
    }

    #[test]
    fn direct_requires_a_known_and_authorized_agent() {
        let orchestrator = AgentOrchestrator::new(registry(vec![adapter("codex", full())]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Direct);
        assert_eq!(
            orchestrator.select(&request).unwrap_err(),
            OrchestrationError::MissingAgent
        );
        request.agent_id = Some("missing".to_string());
        assert_eq!(
            orchestrator.select(&request).unwrap_err(),
            OrchestrationError::UnknownAgent("missing".to_string())
        );
        request.agent_id = Some("codex".to_string());
        request.allowed_agents = Some(vec![NATIVE_AGENT_ID.to_string()]);
        assert_eq!(
            orchestrator.select(&request).unwrap_err(),
            OrchestrationError::NotAuthorized("codex".to_string())
        );
        request.allowed_agents = None;
        assert_eq!(orchestrator.select(&request).unwrap().primary, "codex");
        request.agent_id = Some(NATIVE_AGENT_ID.to_string());
        assert_eq!(
            orchestrator.select(&request).unwrap().primary,
            NATIVE_AGENT_ID
        );
    }

    #[test]
    fn auto_keeps_native_for_simple_tasks() {
        let orchestrator = AgentOrchestrator::new(registry(vec![adapter("codex", full())]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Auto);
        request.agent_id = Some("codex".to_string());
        request.complexity = TaskComplexity::Simple;
        assert_eq!(
            orchestrator.select(&request).unwrap().primary,
            NATIVE_AGENT_ID
        );
    }

    #[test]
    fn auto_prefers_a_capable_declared_agent() {
        let orchestrator = AgentOrchestrator::new(registry(vec![adapter("codex", full())]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Auto);
        request.agent_id = Some("codex".to_string());
        request.complexity = TaskComplexity::Complex;
        request.required = AgentCapabilities {
            resume: true,
            ..AgentCapabilities::default()
        };
        assert_eq!(orchestrator.select(&request).unwrap().primary, "codex");

        request.agent_id = None;
        assert_eq!(
            orchestrator.select(&request).unwrap().primary,
            NATIVE_AGENT_ID
        );
    }

    #[test]
    fn auto_refuses_a_preferred_agent_that_cannot_do_the_task() {
        let orchestrator = AgentOrchestrator::new(registry(vec![adapter(
            "limited",
            AgentCapabilities::default(),
        )]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Auto);
        request.agent_id = Some("limited".to_string());
        request.complexity = TaskComplexity::Standard;
        request.required = AgentCapabilities {
            streaming: true,
            ..AgentCapabilities::default()
        };
        assert_eq!(
            orchestrator.select(&request).unwrap_err(),
            OrchestrationError::MissingCapabilities {
                agent: "limited".to_string(),
                missing: vec!["streaming"],
            }
        );
    }

    #[test]
    fn delegate_keeps_native_primary_and_picks_one_capable_agent() {
        let orchestrator = AgentOrchestrator::new(registry(vec![
            adapter("alpha", full()),
            adapter("beta", full()),
        ]));
        let plan = orchestrator
            .select(&OrchestrationRequest::new(OrchestrationMode::Delegate))
            .unwrap();
        assert_eq!(plan.primary, NATIVE_AGENT_ID);
        assert_eq!(plan.delegates, vec!["alpha".to_string()]);
    }

    #[test]
    fn delegate_needs_a_capable_adapter() {
        let orchestrator = AgentOrchestrator::new(registry(vec![adapter(
            "limited",
            AgentCapabilities::default(),
        )]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Delegate);
        request.required = AgentCapabilities {
            approvals: true,
            ..AgentCapabilities::default()
        };
        assert!(matches!(
            orchestrator.select(&request),
            Err(OrchestrationError::NoCapableAgent(_))
        ));
    }

    #[test]
    fn team_is_bounded_unique_and_includes_native() {
        let orchestrator = AgentOrchestrator::new(registry(vec![
            adapter("alpha", full()),
            adapter("beta", full()),
            adapter("gamma", full()),
            adapter("delta", full()),
        ]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Team);
        request.team_size = Some(3);
        let plan = orchestrator.select(&request).unwrap();
        assert_eq!(plan.primary, NATIVE_AGENT_ID);
        assert_eq!(
            plan.delegates,
            vec!["alpha".to_string(), "beta".to_string()]
        );

        request.team_size = Some(99);
        let plan = orchestrator.select(&request).unwrap();
        assert_eq!(plan.delegates.len(), MAX_TEAM_SIZE - 1);
    }

    #[test]
    fn team_reports_when_too_few_capable_agents() {
        let orchestrator = AgentOrchestrator::new(registry(vec![adapter("alpha", full())]));
        let mut request = OrchestrationRequest::new(OrchestrationMode::Team);
        request.team_size = Some(3);
        assert_eq!(
            orchestrator.select(&request).unwrap_err(),
            OrchestrationError::TeamTooSmall {
                requested: 3,
                available: 2,
            }
        );
    }

    #[test]
    fn capabilities_report_every_gap() {
        let capabilities = AgentCapabilities {
            streaming: true,
            ..AgentCapabilities::default()
        };
        let required = AgentCapabilities {
            streaming: true,
            cancel: true,
            budget: true,
            ..AgentCapabilities::default()
        };
        assert_eq!(capabilities.missing(&required), vec!["cancel", "budget"]);
        assert!(capabilities
            .missing(&AgentCapabilities::default())
            .is_empty());
    }
}
