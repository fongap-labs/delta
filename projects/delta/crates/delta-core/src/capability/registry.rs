//! Capability runner contract and Rust-authoritative registration catalogue.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::Value;

use super::abi::{CapabilityGrants, CapabilityJob, CapabilityProgress, CapabilityResult};
use crate::skills::SideEffectClass;

pub trait CapabilityRunner: Send + Sync {
    /// Whether this runner executes code outside Delta Core's trusted native handlers.
    /// External workers and adapters require an OS sandbox by default.
    fn requires_os_sandbox(&self) -> bool {
        true
    }

    fn run(&self, job: &CapabilityJob, control: &CapabilityControl) -> CapabilityResult;

    /// Called only after the Host has selected a sandbox backend. External
    /// runners must opt in and use the process boundary supplied by `control`.
    fn run_sandboxed(
        &self,
        _job: &CapabilityJob,
        _control: &CapabilityControl,
    ) -> Option<CapabilityResult> {
        None
    }
}

#[derive(Clone, Debug)]
pub(crate) struct SandboxProcessSpec {
    pub program: PathBuf,
    pub arguments: Vec<OsString>,
    pub environment: Vec<(OsString, OsString)>,
    pub current_dir: Option<PathBuf>,
    pub bootstrap_read_paths: Vec<PathBuf>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ProcessExit {
    pub code: Option<i32>,
}

pub(crate) trait SandboxProcess: Send {
    fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>>;
    fn take_stdout(&mut self) -> Option<Box<dyn Read + Send>>;
    fn take_stderr(&mut self) -> Option<Box<dyn Read + Send>>;
    fn try_wait(&mut self) -> io::Result<Option<ProcessExit>>;
    fn wait(&mut self) -> io::Result<ProcessExit>;
    fn terminate(&mut self);
    /// Close any descendants after the primary command completes.
    fn release(&mut self);
}

pub(crate) trait SandboxBackend: Send + Sync {
    fn spawn(
        &self,
        job: &CapabilityJob,
        spec: SandboxProcessSpec,
    ) -> Result<Box<dyn SandboxProcess>, String>;
}

/// Runtime-owned controls visible to a runner. Workers may observe cancellation
/// and emit progress; they cannot mutate Runtime state or grant themselves more
/// access.
#[derive(Clone)]
pub struct CapabilityControl {
    cancel: Arc<AtomicBool>,
    progress: Arc<dyn Fn(CapabilityProgress) + Send + Sync>,
    sandbox_backend: Option<Arc<dyn SandboxBackend>>,
}

impl CapabilityControl {
    pub fn new(
        cancel: Arc<AtomicBool>,
        progress: Arc<dyn Fn(CapabilityProgress) + Send + Sync>,
    ) -> Self {
        Self {
            cancel,
            progress,
            sandbox_backend: None,
        }
    }

    pub(crate) fn with_sandbox(
        cancel: Arc<AtomicBool>,
        progress: Arc<dyn Fn(CapabilityProgress) + Send + Sync>,
        sandbox_backend: Arc<dyn SandboxBackend>,
    ) -> Self {
        Self {
            cancel,
            progress,
            sandbox_backend: Some(sandbox_backend),
        }
    }

    pub(crate) fn requires_sandbox(&self) -> bool {
        self.sandbox_backend.is_some()
    }

    pub(crate) fn spawn_sandboxed(
        &self,
        job: &CapabilityJob,
        spec: SandboxProcessSpec,
    ) -> Result<Box<dyn SandboxProcess>, String> {
        let backend = self
            .sandbox_backend
            .as_ref()
            .ok_or_else(|| "operating-system sandbox backend is unavailable".to_string())?;
        backend.spawn(job, spec)
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    pub fn emit_progress(&self, progress: CapabilityProgress) {
        (self.progress)(progress);
    }

    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        self.cancel.clone()
    }

    pub fn progress_callback(&self) -> Arc<dyn Fn(CapabilityProgress) + Send + Sync> {
        self.progress.clone()
    }
}

#[derive(Clone)]
pub struct CapabilityRegistration {
    pub capability_id: String,
    pub tool_name: String,
    pub description: String,
    pub parameters: Value,
    pub metadata: Value,
    /// What the tool does outside the model's view. Required: a registration cannot omit it.
    pub side_effect: SideEffectClass,
    pub grants: CapabilityGrants,
    pub workspace_write: bool,
    pub runner: Arc<dyn CapabilityRunner>,
}

impl CapabilityRegistration {
    pub(crate) fn requires_sandbox(&self, effective_grants: &CapabilityGrants) -> bool {
        // Core's in-process handlers enforce filesystem/network grants directly and
        // stage writes for Runtime promotion. Process execution and external runners
        // cross that trust boundary and must be isolated by the OS.
        effective_grants.exec || self.runner.requires_os_sandbox()
    }

    /// True for a read-only statistics tool that needs no network, secret or write grant. Only
    /// these run without a model turn (`CoreControlPlane::run_statistics_tool`); the execution
    /// gate still applies to them. The one exception is a process grant for the pinned Explore
    /// runtime (`statistics.explore.*`, ADR-0078 as amended by ADR-0080): no other statistics
    /// tool may spawn a process without a model turn.
    pub fn is_local_statistics(&self) -> bool {
        self.capability_id.starts_with("statistics.")
            && matches!(
                self.side_effect,
                SideEffectClass::None | SideEffectClass::Read
            )
            && self.grants.network.is_empty()
            && self.grants.secrets.is_empty()
            && self.grants.write_roots.is_empty()
            && (!self.grants.exec || self.capability_id.starts_with("statistics.explore."))
            && !self.workspace_write
    }
}

/// Rust-authoritative capability catalogue. Registration owns both the model
/// schema and the runner, preventing a model-visible tool from bypassing its
/// controlled execution implementation.
#[derive(Default)]
pub struct CapabilityRegistry {
    by_tool: HashMap<String, CapabilityRegistration>,
}

/// The metadata a model-visible contract carries: the registration's own metadata plus the side
/// effect it declared, so the Runtime policy can judge the call (A2).
fn contract_metadata(registration: &CapabilityRegistration) -> Value {
    let mut metadata = match &registration.metadata {
        Value::Object(map) => map.clone(),
        _ => serde_json::Map::new(),
    };
    metadata.insert(
        "side_effect".to_string(),
        Value::String(registration.side_effect.as_str().to_string()),
    );
    Value::Object(metadata)
}

impl CapabilityRegistry {
    pub fn register(&mut self, registration: CapabilityRegistration) -> Result<(), String> {
        self.register_batch(vec![registration])
    }

    /// Validate the whole batch before publishing any of its registrations.
    pub fn register_batch(
        &mut self,
        registrations: Vec<CapabilityRegistration>,
    ) -> Result<(), String> {
        let mut names = HashSet::new();
        let mut capability_ids = self
            .by_tool
            .values()
            .map(|registration| registration.capability_id.clone())
            .collect::<HashSet<_>>();
        for registration in &registrations {
            if registration.capability_id.trim().is_empty()
                || registration.tool_name.trim().is_empty()
            {
                return Err("capability id and tool name are required".to_string());
            }
            if self.by_tool.contains_key(&registration.tool_name)
                || !names.insert(registration.tool_name.clone())
            {
                return Err(format!(
                    "capability tool is already registered: {}",
                    registration.tool_name
                ));
            }
            if !capability_ids.insert(registration.capability_id.clone()) {
                return Err(format!(
                    "capability id is already registered: {}",
                    registration.capability_id
                ));
            }
        }
        for registration in registrations {
            self.by_tool
                .insert(registration.tool_name.clone(), registration);
        }
        Ok(())
    }

    pub fn get(&self, tool_name: &str) -> Option<CapabilityRegistration> {
        self.by_tool.get(tool_name).cloned()
    }

    pub fn unregister_prefix(&mut self, prefix: &str) -> usize {
        let before = self.by_tool.len();
        self.by_tool.retain(|name, _| !name.starts_with(prefix));
        before.saturating_sub(self.by_tool.len())
    }

    pub fn tool_schemas(&self) -> Value {
        self.tool_schemas_filtered(|_| true)
    }

    /// Tool names under one prefix, sorted. Extension hooks register as
    /// `hook__<event>__<source>`, so a runtime event finds its hooks by prefix.
    pub fn tool_names_with_prefix(&self, prefix: &str) -> Vec<String> {
        let mut names: Vec<String> = self
            .by_tool
            .keys()
            .filter(|name| name.starts_with(prefix))
            .cloned()
            .collect();
        names.sort();
        names
    }

    pub fn tool_schemas_filtered<F>(&self, mut include: F) -> Value
    where
        F: FnMut(&CapabilityRegistration) -> bool,
    {
        let mut registrations = self.by_tool.values().collect::<Vec<_>>();
        registrations.sort_by(|left, right| left.tool_name.cmp(&right.tool_name));
        Value::Array(
            registrations
                .into_iter()
                .filter(|registration| {
                    include(registration)
                        && registration
                            .metadata
                            .get("model_visible")
                            .and_then(Value::as_bool)
                            != Some(false)
                })
                .map(|registration| {
                    serde_json::json!({
                        "type": "function",
                        "function": {
                            "name": registration.tool_name,
                            "description": registration.description,
                            "parameters": registration.parameters,
                            "metadata": contract_metadata(registration),
                        }
                    })
                })
                .collect(),
        )
    }
}
