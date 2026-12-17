//! Runtime-owned Capability execution authority.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, RwLock};

use serde_json::Value;
use sha2::Digest;

use crate::runtime::{StagedArtifact, ToolCall, ToolExecutionContext, ToolExecutor, ToolResult};

use super::abi::{
    CapabilityArtifact, CapabilityBoundary, CapabilityExitState, CapabilityGrants,
    CapabilityInputFile, CapabilityJob, CapabilityProgress, CapabilityResult,
};
use super::registry::{
    CapabilityControl, CapabilityRegistration, CapabilityRegistry, SandboxBackend,
};
use super::runners::NativeCapabilityRunner;

type SecretResolver =
    dyn Fn(&[String]) -> Result<BTreeMap<String, String>, String> + Send + Sync + 'static;
type ExecutionGate = dyn Fn(&CapabilityRegistration, &ToolExecutionContext) -> Result<(), String>
    + Send
    + Sync
    + 'static;

/// Capability supervisor used by the Runtime as its mandatory ToolExecutor.
pub struct CapabilityHost {
    registry: RwLock<CapabilityRegistry>,
    secret_resolver: RwLock<Option<Arc<SecretResolver>>>,
    execution_gate: RwLock<Option<Arc<ExecutionGate>>>,
    sandbox_backend: RwLock<Option<Arc<dyn SandboxBackend>>>,
}

impl Default for CapabilityHost {
    fn default() -> Self {
        Self {
            registry: RwLock::new(CapabilityRegistry::default()),
            secret_resolver: RwLock::new(None),
            execution_gate: RwLock::new(None),
            sandbox_backend: RwLock::new(None),
        }
    }
}

impl CapabilityHost {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register the product's built-in capabilities from the catalog. Capabilities
    /// whose context prerequisites aren't met (state_dir, library, skill_store) are
    /// skipped here and registered later by [`CoreControlPlane::open`], which has
    /// the state directory.
    pub fn product_defaults() -> Result<Self, String> {
        let host = Self::new();
        #[cfg(windows)]
        host.set_sandbox_backend(Arc::new(
            super::windows_appcontainer_sandbox::WindowsSandboxBackend,
        ));
        #[cfg(all(target_os = "linux", target_pointer_width = "64"))]
        if let Some(backend) = super::linux_sandbox_backend::LinuxSandboxBackend::discover() {
            host.set_sandbox_backend(Arc::new(backend));
        }
        let context = super::catalog::CapabilityContext {
            workspace: Some(String::new()),
            ..Default::default()
        };
        let ids = &[
            "files",
            "search",
            "shell",
            "todo",
            "web",
            "scholar",
            "documents",
            "document_tables",
            "study",
            "numeric_trace",
            "interactions",
            "mcp",
        ];
        for registration in super::catalog::expand(ids, &context) {
            host.register(registration)?;
        }
        Ok(host)
    }

    pub fn register(&self, registration: CapabilityRegistration) -> Result<(), String> {
        self.registry.write().unwrap().register(registration)
    }

    /// A single write lock prevents observers from seeing a partially installed extension.
    pub fn register_batch(&self, registrations: Vec<CapabilityRegistration>) -> Result<(), String> {
        self.registry.write().unwrap().register_batch(registrations)
    }

    pub fn unregister_prefix(&self, prefix: &str) -> usize {
        self.registry.write().unwrap().unregister_prefix(prefix)
    }

    /// Install the product-owned secret resolver used to hydrate only the
    /// grant-scoped secret keys required by a capability job. The resolver is
    /// called immediately before dispatch; resolved values stay memory-only.
    pub fn set_secret_resolver<F>(&self, resolver: F)
    where
        F: Fn(&[String]) -> Result<BTreeMap<String, String>, String> + Send + Sync + 'static,
    {
        *self.secret_resolver.write().unwrap() = Some(Arc::new(resolver));
    }

    pub fn tool_schemas(&self) -> Value {
        self.registry.read().unwrap().tool_schemas()
    }

    /// The registration of one tool, for product paths that run a tool without a model turn.
    pub fn registration(&self, tool_name: &str) -> Option<CapabilityRegistration> {
        self.registry.read().unwrap().get(tool_name)
    }

    pub fn tool_schemas_filtered<F>(&self, include: F) -> Value
    where
        F: FnMut(&CapabilityRegistration) -> bool,
    {
        self.registry.read().unwrap().tool_schemas_filtered(include)
    }

    pub fn set_execution_gate<F>(&self, gate: F)
    where
        F: Fn(&CapabilityRegistration, &ToolExecutionContext) -> Result<(), String>
            + Send
            + Sync
            + 'static,
    {
        *self.execution_gate.write().unwrap() = Some(Arc::new(gate));
    }

    #[allow(dead_code)]
    pub(crate) fn set_sandbox_backend(&self, backend: Arc<dyn SandboxBackend>) {
        *self.sandbox_backend.write().unwrap() = Some(backend);
    }

    fn build_job(
        &self,
        registration: &CapabilityRegistration,
        call: &ToolCall,
        context: &ToolExecutionContext,
    ) -> Result<CapabilityJob, String> {
        let job_id = uuid::Uuid::new_v4().to_string();
        let mut grants = registration.grants.clone();
        let staging_dir = context.workspace.as_ref().map(|workspace| {
            PathBuf::from(workspace)
                .join(".delta")
                .join("staging")
                .join(&context.run_id)
                .join(&job_id)
        });
        if let Some(workspace) = &context.workspace {
            let workspace = PathBuf::from(workspace)
                .canonicalize()
                .map_err(|error| format!("workspace is unavailable: {error}"))?;
            let workspace = workspace.to_string_lossy().to_string();
            if !grants.read_roots.contains(&workspace) {
                grants.read_roots.push(workspace.clone());
            }
            if registration.workspace_write && !grants.write_roots.contains(&workspace) {
                grants.write_roots.push(workspace);
            }
        }
        if let Some(staging_dir) = &staging_dir {
            std::fs::create_dir_all(staging_dir).map_err(|error| error.to_string())?;
        }
        let mut job =
            CapabilityJob::new(&registration.capability_id, &job_id, call.arguments.clone());
        job.run_id = Some(context.run_id.clone());
        job.session_id = Some(context.session_id.clone());
        job.workspace = context.workspace.clone();
        job.grants = grants.clone();
        // Derive the auditable boundary from the effective grants. The
        // provenance records that the boundary came from the registration +
        // auto-scoped workspace (the upstream Policy decision is recorded
        // separately in the ledger).
        job.boundary = CapabilityBoundary::from_grants(&grants, "capability.registration");
        job.boundary.validate()?;
        job.timeout_secs = context.timeout.as_secs().max(1);
        job.artifact_staging_dir = staging_dir.map(|path| path.to_string_lossy().to_string());
        // Resolve only grant-scoped secret values. Product execution
        // resolves from the Rust authority; tests/headless callers may also
        // inject ephemeral context secrets. Context values override matching
        // resolver values and nothing outside grants.secrets can cross the
        // Worker boundary.
        let allowed_keys: HashSet<&str> = job.grants.secrets.iter().map(String::as_str).collect();
        let mut secret_values = if allowed_keys.is_empty() {
            BTreeMap::new()
        } else {
            let resolver = self.secret_resolver.read().unwrap().clone();
            match resolver {
                Some(resolver) => resolver(&job.grants.secrets)?,
                None => BTreeMap::new(),
            }
        };
        secret_values.extend(
            context
                .secrets
                .iter()
                .filter(|(key, _)| allowed_keys.contains(key.as_str()))
                .map(|(k, v)| (k.clone(), v.clone())),
        );
        job.secret_values = secret_values
            .into_iter()
            .filter(|(key, _)| allowed_keys.contains(key.as_str()))
            .collect();
        job.input_files = collect_input_files(&job, registration.workspace_write)?;
        validate_input_files(&job)?;
        // The tool's own outbound requests follow the turn's route: a proxied turn
        // must not have a `web_fetch` leave the machine unproxied. Workers inherit
        // their own environment and never see this.
        job.proxy = context.proxy.clone();
        Ok(job)
    }
}

impl ToolExecutor for CapabilityHost {
    fn hook_tools(&self, event: &str) -> Vec<String> {
        self.registry
            .read()
            .unwrap()
            .tool_names_with_prefix(&format!("hook__{event}__"))
    }

    fn execute(&self, call: &ToolCall, context: &ToolExecutionContext) -> ToolResult {
        let Some(registration) = self.registry.read().unwrap().get(&call.name) else {
            return ToolResult::failure(
                &call.id,
                format!("capability is not registered: {}", call.name),
            );
        };
        if let Some(gate) = self.execution_gate.read().unwrap().clone() {
            if let Err(error) = gate(&registration, context) {
                return ToolResult::failure(&call.id, error);
            }
        }
        if context.cancel.load(Ordering::Acquire) {
            return cancelled_before_dispatch(&call.id);
        }
        // Check isolation availability before building the job: build_job creates an
        // artifact staging directory and resolves granted secrets. A denied call must
        // not perform either operation before we know it can run inside a sandbox.
        let sandbox_backend = if registration.requires_sandbox(&registration.grants) {
            match self.sandbox_backend.read().unwrap().clone() {
                Some(backend) => Some(backend),
                None => {
                    return ToolResult::failure(
                        &call.id,
                        "capability requires an operating-system sandbox, but no sandbox backend is available",
                    );
                }
            }
        } else {
            None
        };
        let job = match self.build_job(&registration, call, context) {
            Ok(job) => job,
            Err(error) => return ToolResult::failure(&call.id, error),
        };
        // Fail-closed execution grant validation. The Capability Host
        // is the primary Authority validation point. An invalid grant must
        // never reach a Runner.
        if let Err(grant_error) = job.boundary.validate_execution_grant() {
            return ToolResult::failure(&call.id, grant_error.to_string());
        }
        // Check cancellation before dispatch -- a cancelled job must not
        // enter the Runner at all.
        if context.cancel.load(Ordering::Acquire) {
            return cancelled_before_dispatch(&call.id);
        }
        let capability_result = match sandbox_backend {
            Some(backend) => {
                let control = CapabilityControl::with_sandbox(
                    context.cancel.clone(),
                    context.progress.clone(),
                    backend,
                );
                registration
                    .runner
                    .run_sandboxed(&job, &control)
                    .unwrap_or_else(|| {
                        CapabilityResult::failed(
                            &job.job_id,
                            "capability runner does not support sandboxed execution",
                            Some("sandbox_unsupported"),
                        )
                    })
            }
            None => {
                let control =
                    CapabilityControl::new(context.cancel.clone(), context.progress.clone());
                registration.runner.run(&job, &control)
            }
        };
        let output = capability_result
            .result
            .clone()
            .or_else(|| capability_result.output.clone().map(Value::String))
            .unwrap_or_else(|| serde_json::json!({}));
        let error = capability_result
            .diagnostics
            .as_ref()
            .and_then(|diagnostics| {
                diagnostics
                    .error_message
                    .clone()
                    .or_else(|| diagnostics.error_code.clone())
            });
        let state = match capability_result.state {
            CapabilityExitState::Completed => crate::runtime::ToolExitState::Completed,
            CapabilityExitState::Failed => crate::runtime::ToolExitState::Failed,
            CapabilityExitState::Cancelled => crate::runtime::ToolExitState::Cancelled,
            CapabilityExitState::TimedOut => crate::runtime::ToolExitState::TimedOut,
        };
        let default_error = match capability_result.state {
            CapabilityExitState::Completed => None,
            CapabilityExitState::Failed => Some("capability failed".to_string()),
            CapabilityExitState::Cancelled => Some("capability cancelled".to_string()),
            CapabilityExitState::TimedOut => Some("capability timed out".to_string()),
        };
        ToolResult {
            tool_call_id: call.id.clone(),
            output,
            error: error.or(default_error),
            staged_artifacts: capability_result
                .artifacts
                .into_iter()
                .map(|artifact| StagedArtifact {
                    staging_path: PathBuf::from(artifact.staging_path),
                    relative_path: artifact.relative_path,
                    kind: artifact.kind.unwrap_or_else(|| "file".to_string()),
                    incomplete: artifact.incomplete,
                })
                .collect(),
            validation_criteria: None,
            // Only inputs the host itself hashed before dispatch; the runtime decides whether they
            // count as sources read (it checks the tool's declared category).
            verified_inputs: if state == crate::runtime::ToolExitState::Completed {
                job.input_files
                    .iter()
                    .filter_map(|input| {
                        Some(crate::runtime::VerifiedInput {
                            path: PathBuf::from(&input.path),
                            sha256: input.sha256.clone()?,
                            size: input.size?,
                        })
                    })
                    .collect()
            } else {
                Vec::new()
            },
            state,
        }
    }
}

fn cancelled_before_dispatch(call_id: &str) -> ToolResult {
    ToolResult {
        tool_call_id: call_id.to_string(),
        output: serde_json::json!({"ok": false, "cancelled": true}),
        error: Some("cancelled before dispatch".to_string()),
        staged_artifacts: Vec::new(),
        validation_criteria: None,
        verified_inputs: Vec::new(),
        state: crate::runtime::ToolExitState::Cancelled,
    }
}

fn collect_input_files(
    job: &CapabilityJob,
    can_write_workspace: bool,
) -> Result<Vec<CapabilityInputFile>, String> {
    let workspace_write = can_write_workspace;
    let mut paths = Vec::new();
    if let Some(values) = job.arguments.get("input_files").and_then(Value::as_array) {
        paths.extend(values.iter().filter_map(Value::as_str).map(str::to_string));
    }
    if !workspace_write {
        if let Some(path) = job.arguments.get("path").and_then(Value::as_str) {
            paths.push(path.to_string());
        }
    }
    paths
        .into_iter()
        .map(|path| {
            let absolute = resolve_workspace_path(job.workspace.as_deref(), &path)?;
            let (sha256, size) = hash_file(&absolute)
                .map_err(|error| format!("input file is unavailable: {path}: {error}"))?;
            Ok(CapabilityInputFile {
                path: absolute.to_string_lossy().to_string(),
                sha256: Some(sha256),
                size: Some(size),
            })
        })
        .collect()
}

/// SHA-256 and size of a file, read in blocks so a large file never sits in memory whole.
fn hash_file(path: &Path) -> std::io::Result<(String, u64)> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = sha2::Sha256::new();
    let mut block = vec![0_u8; 64 * 1024];
    let mut size = 0_u64;
    loop {
        let count = file.read(&mut block)?;
        if count == 0 {
            break;
        }
        hasher.update(&block[..count]);
        size += count as u64;
    }
    Ok((format!("{:x}", hasher.finalize()), size))
}

fn validate_input_files(job: &CapabilityJob) -> Result<(), String> {
    for input in &job.input_files {
        let path = PathBuf::from(&input.path)
            .canonicalize()
            .map_err(|error| format!("input path is unavailable: {error}"))?;
        if !is_under_roots(&path, &job.grants.read_roots) {
            return Err(format!("input path is outside read grants: {}", input.path));
        }
        let (current, _) = hash_file(&path).map_err(|error| error.to_string())?;
        if input.sha256.as_deref().is_some_and(|hash| hash != current) {
            return Err(format!(
                "input hash changed before execution: {}",
                input.path
            ));
        }
    }
    Ok(())
}

fn resolve_workspace_path(workspace: Option<&str>, path: &str) -> Result<PathBuf, String> {
    let candidate = PathBuf::from(path);
    let candidate = if candidate.is_absolute() {
        candidate
    } else {
        PathBuf::from(workspace.ok_or_else(|| "workspace is required".to_string())?).join(candidate)
    };
    candidate
        .canonicalize()
        .map_err(|error| format!("path is unavailable: {error}"))
}

fn is_under_roots(path: &Path, roots: &[String]) -> bool {
    roots.iter().any(|root| {
        PathBuf::from(root)
            .canonicalize()
            .is_ok_and(|root| path.starts_with(root))
    })
}

/// Resolve `path` against the job's workspace and require it to lie under a read grant. The error
/// is `(code, message)` for a typed failure result.
pub(crate) fn resolve_read_path(
    job: &CapabilityJob,
    path: &str,
) -> Result<PathBuf, (&'static str, String)> {
    match resolve_workspace_path(job.workspace.as_deref(), path) {
        Ok(resolved) if is_under_roots(&resolved, &job.grants.read_roots) => Ok(resolved),
        Ok(_) => Err(("grant_denied", "path is outside read grants".to_owned())),
        Err(error) => Err(("read_failed", error)),
    }
}

/// Most bytes one `read_file` call returns. A longer file is read in pages with `offset`, so one
/// call can never put a whole large file into the conversation, the ledger and the model request.
pub(crate) const MAX_READ_BYTES: usize = 64 * 1024;

/// One page of a text file.
struct ReadPage {
    text: String,
    /// Where the page starts, after moving forward to the next whole character.
    start: u64,
    end: u64,
    total: u64,
}

impl ReadPage {
    fn to_json(&self) -> Value {
        let is_truncated = self.end < self.total;
        let mut page = serde_json::json!({
            "ok": true,
            "text": self.text,
            "offset": self.start,
            "total_bytes": self.total,
            "truncated": is_truncated,
        });
        if is_truncated {
            page["next_offset"] = Value::from(self.end);
            page["note"] = Value::from(format!(
                "This is bytes {}-{} of {}. Call read_file again with offset {} to continue.",
                self.start, self.end, self.total, self.end
            ));
        }
        page
    }
}

/// Read up to `limit` bytes of the UTF-8 text file at `path`, starting at `offset`. A page begins
/// and ends on a character boundary; an offset inside a character moves on to the next one.
fn read_page(path: &Path, offset: u64, limit: usize) -> std::io::Result<ReadPage> {
    use std::io::{Read, Seek, SeekFrom};
    let invalid =
        |message: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, message.to_owned());
    let mut file = std::fs::File::open(path)?;
    let total = file.metadata()?.len();
    let start = offset.min(total);
    file.seek(SeekFrom::Start(start))?;
    // Up to three bytes more than the page, so a character cut at the limit can be finished.
    let mut buffer = Vec::with_capacity(limit + 3);
    file.take(limit as u64 + 3).read_to_end(&mut buffer)?;

    let is_continuation = |byte: u8| byte & 0b1100_0000 == 0b1000_0000;
    let skip = buffer
        .iter()
        .take(3)
        .take_while(|byte| is_continuation(**byte))
        .count();
    let mut end = buffer.len().min(skip + limit);
    // Stop before a character that the limit cuts in two.
    while end > skip && end < buffer.len() && is_continuation(buffer[end]) {
        end -= 1;
    }
    let text = std::str::from_utf8(&buffer[skip..end])
        .map_err(|_| invalid("stream did not contain valid UTF-8"))?
        .to_owned();
    Ok(ReadPage {
        text,
        start: start + skip as u64,
        end: start + end as u64,
        total,
    })
}

pub(crate) fn native_read_registration() -> CapabilityRegistration {
    CapabilityRegistration {
        capability_id: "file.read".to_string(),
        tool_name: "read_file".to_string(),
        side_effect: crate::skills::SideEffectClass::Read,
        description: "Read a UTF-8 text file from the trusted workspace. A long file is returned one page at a time: when the result says truncated, call again with its next_offset.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "required": ["path"],
            "properties": {
                "path": {"type": "string"},
                "offset": {
                    "type": "integer", "minimum": 0,
                    "description": "Byte position to start reading at. Use the next_offset of an earlier read to continue a long file."
                },
                "limit": {
                    "type": "integer", "minimum": 1,
                    "description": "Most bytes to return. A call never returns more than 65536; a longer file is read in pages."
                }
            }
        }),
        metadata: serde_json::json!({
            "risk_level": "low", "requires_approval": false,
            "category": "read", "capabilities": ["file.read"]
        }),
        grants: CapabilityGrants::read_only(),
        workspace_write: false,
        runner: Arc::new(NativeCapabilityRunner::new(|job, control| {
            control.emit_progress(CapabilityProgress {
                job_id: job.job_id.clone(),
                fraction: 0.0,
                stage: Some("reading".to_string()),
                message: None,
            });
            let Some(path) = job.arguments.get("path").and_then(Value::as_str) else {
                return CapabilityResult::failed(
                    &job.job_id,
                    "path is required",
                    Some("arguments"),
                );
            };
            let path = match resolve_workspace_path(job.workspace.as_deref(), path) {
                Ok(path) if is_under_roots(&path, &job.grants.read_roots) => path,
                Ok(_) => {
                    return CapabilityResult::failed(
                        &job.job_id,
                        "path is outside read grants",
                        Some("grant_denied"),
                    )
                }
                Err(error) => {
                    return CapabilityResult::failed(&job.job_id, &error, Some("read_failed"))
                }
            };
            let offset = job
                .arguments
                .get("offset")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let limit = job
                .arguments
                .get("limit")
                .and_then(Value::as_u64)
                .map_or(MAX_READ_BYTES, |value| {
                    usize::try_from(value).unwrap_or(MAX_READ_BYTES).clamp(1, MAX_READ_BYTES)
                });
            match read_page(&path, offset, limit) {
                Ok(page) => CapabilityResult::completed(&job.job_id, page.to_json()),
                Err(error) => {
                    CapabilityResult::failed(&job.job_id, &error.to_string(), Some("read_failed"))
                }
            }
        })),
    }
}

pub(crate) fn native_write_registration() -> CapabilityRegistration {
    CapabilityRegistration {
        capability_id: "file.write".to_string(),
        tool_name: "write_file".to_string(),
        side_effect: crate::skills::SideEffectClass::LocalWrite,
        description: "Create a UTF-8 file artifact in the trusted workspace.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "required": ["path", "content"],
            "properties": {
                "path": {"type": "string"},
                "content": {"type": "string"}
            }
        }),
        metadata: serde_json::json!({
            "risk_level": "medium", "requires_approval": true,
            "category": "filesystem", "capabilities": ["file.write"]
        }),
        grants: CapabilityGrants::default(),
        workspace_write: true,
        runner: Arc::new(NativeCapabilityRunner::new(|job, control| {
            if control.is_cancelled() {
                return CapabilityResult::cancelled(&job.job_id);
            }
            let Some(relative_path) = job.arguments.get("path").and_then(Value::as_str) else {
                return CapabilityResult::failed(
                    &job.job_id,
                    "path is required",
                    Some("arguments"),
                );
            };
            let Some(content) = job.arguments.get("content").and_then(Value::as_str) else {
                return CapabilityResult::failed(
                    &job.job_id,
                    "content is required",
                    Some("arguments"),
                );
            };
            let Some(staging_dir) = job.artifact_staging_dir.as_deref() else {
                return CapabilityResult::failed(
                    &job.job_id,
                    "artifact staging is unavailable",
                    Some("staging"),
                );
            };
            let staged = PathBuf::from(staging_dir).join("candidate");
            if let Err(error) = std::fs::write(&staged, content.as_bytes()) {
                return CapabilityResult::failed(
                    &job.job_id,
                    &error.to_string(),
                    Some("write_failed"),
                );
            }
            control.emit_progress(CapabilityProgress {
                job_id: job.job_id.clone(),
                fraction: 1.0,
                stage: Some("staged".to_string()),
                message: None,
            });
            CapabilityResult::completed(&job.job_id, serde_json::json!({"ok": true})).with_artifact(
                CapabilityArtifact {
                    staging_path: staged.to_string_lossy().to_string(),
                    relative_path: relative_path.to_string(),
                    kind: Some("file".to_string()),
                    sha256: None,
                    size: None,
                    incomplete: false,
                },
            )
        })),
    }
}

#[cfg(test)]
mod sandbox_dispatch_tests {
    use super::*;
    use crate::capability::{CapabilityControl, CapabilityRunner};
    use crate::skills::SideEffectClass;
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    struct TrackingRunner(
        Arc<AtomicBool>,
        bool,
        Option<Arc<Mutex<Option<CapabilityJob>>>>,
    );

    impl CapabilityRunner for TrackingRunner {
        fn requires_os_sandbox(&self) -> bool {
            self.1
        }

        fn run(&self, job: &CapabilityJob, _: &CapabilityControl) -> CapabilityResult {
            self.0.store(true, Ordering::SeqCst);
            CapabilityResult::completed(&job.job_id, json!({"from": "runner"}))
        }

        fn run_sandboxed(
            &self,
            job: &CapabilityJob,
            _: &CapabilityControl,
        ) -> Option<CapabilityResult> {
            if !self.1 {
                return None;
            }
            if let Some(captured) = &self.2 {
                *captured.lock().unwrap() = Some(job.clone());
            }
            Some(CapabilityResult::completed(
                &job.job_id,
                json!({"from": "sandbox"}),
            ))
        }
    }

    struct UnusedSandbox;

    impl SandboxBackend for UnusedSandbox {
        fn spawn(
            &self,
            _: &CapabilityJob,
            _: super::super::registry::SandboxProcessSpec,
        ) -> Result<Box<dyn super::super::registry::SandboxProcess>, String> {
            Err("test runner does not spawn a process".to_string())
        }
    }

    fn registration(
        runner_called: Arc<AtomicBool>,
        workspace_write: bool,
    ) -> CapabilityRegistration {
        CapabilityRegistration {
            capability_id: "test.capability".to_string(),
            tool_name: "test_tool".to_string(),
            description: String::new(),
            parameters: json!({"type": "object"}),
            metadata: json!({}),
            side_effect: if workspace_write {
                SideEffectClass::Destructive
            } else {
                SideEffectClass::Read
            },
            grants: CapabilityGrants {
                exec: workspace_write,
                ..CapabilityGrants::default()
            },
            workspace_write,
            runner: Arc::new(TrackingRunner(runner_called, false, None)),
        }
    }

    fn context(workspace: &Path) -> ToolExecutionContext {
        ToolExecutionContext {
            session_id: "session".to_string(),
            run_id: "run".to_string(),
            workspace: Some(workspace.to_string_lossy().to_string()),
            timeout: std::time::Duration::from_secs(5),
            cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            progress: Arc::new(|_| {}),
            secrets: BTreeMap::new(),
            proxy: None,
        }
    }

    fn call() -> ToolCall {
        ToolCall {
            id: "call".to_string(),
            name: "test_tool".to_string(),
            arguments: json!({"command": "whoami"}),
        }
    }

    #[test]
    fn isolated_capability_fails_closed_without_a_backend() {
        let runner_called = Arc::new(AtomicBool::new(false));
        let host = CapabilityHost::new();
        host.register(registration(runner_called.clone(), true))
            .unwrap();
        let workspace = tempfile::tempdir().unwrap();

        let result = host.execute(&call(), &context(workspace.path()));

        assert_eq!(result.state, crate::runtime::ToolExitState::Failed);
        assert!(result.error.as_deref().unwrap().contains("sandbox backend"));
        assert!(!runner_called.load(Ordering::SeqCst));
    }

    #[test]
    fn denied_isolation_does_not_create_staging_or_resolve_secrets() {
        let runner_called = Arc::new(AtomicBool::new(false));
        let secret_resolver_called = Arc::new(AtomicBool::new(false));
        let host = CapabilityHost::new();
        let mut registration = registration(runner_called.clone(), false);
        registration.grants.secrets = vec!["API_TOKEN".to_string()];
        registration.runner = Arc::new(TrackingRunner(runner_called.clone(), true, None));
        host.register(registration).unwrap();
        let resolver_called = secret_resolver_called.clone();
        host.set_secret_resolver(move |_| {
            resolver_called.store(true, Ordering::SeqCst);
            Ok(BTreeMap::from([(
                "API_TOKEN".to_string(),
                "secret".to_string(),
            )]))
        });
        let workspace = tempfile::tempdir().unwrap();

        let result = host.execute(&call(), &context(workspace.path()));

        assert_eq!(result.state, crate::runtime::ToolExitState::Failed);
        assert!(!runner_called.load(Ordering::SeqCst));
        assert!(!secret_resolver_called.load(Ordering::SeqCst));
        assert!(!workspace.path().join(".delta").exists());
    }

    #[test]
    fn external_worker_is_refused_before_process_start_without_a_backend() {
        let host = CapabilityHost::new();
        let mut registration = registration(Arc::new(AtomicBool::new(false)), false);
        registration.runner = Arc::new(crate::capability::WorkerProcessRunner::new(
            "worker-that-must-not-start",
            Vec::new(),
        ));
        host.register(registration).unwrap();
        let workspace = tempfile::tempdir().unwrap();

        let result = host.execute(&call(), &context(workspace.path()));

        assert_eq!(result.state, crate::runtime::ToolExitState::Failed);
        assert!(result.error.as_deref().unwrap().contains("sandbox backend"));
        assert!(!workspace.path().join(".delta").exists());
    }

    #[test]
    fn grants_route_isolated_capabilities_through_the_backend() {
        let runner_called = Arc::new(AtomicBool::new(false));
        let job = Arc::new(Mutex::new(None));
        let host = CapabilityHost::new();
        let mut registration = registration(runner_called.clone(), true);
        registration.runner = Arc::new(TrackingRunner(
            runner_called.clone(),
            true,
            Some(job.clone()),
        ));
        host.register(registration).unwrap();
        host.set_sandbox_backend(Arc::new(UnusedSandbox));
        let workspace = tempfile::tempdir().unwrap();

        let result = host.execute(&call(), &context(workspace.path()));

        assert_eq!(result.state, crate::runtime::ToolExitState::Completed);
        assert_eq!(result.output["from"], "sandbox");
        assert!(!runner_called.load(Ordering::SeqCst));
        let job = job.lock().unwrap().clone().unwrap();
        assert_eq!(job.capability_id, "test.capability");
        assert!(job.grants.exec);
        assert_eq!(
            job.boundary.write_roots,
            vec![workspace
                .path()
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .to_string()]
        );
        assert_eq!(job.session_id.as_deref(), Some("session"));
        assert_eq!(job.run_id.as_deref(), Some("run"));
    }

    #[test]
    fn unprivileged_capability_keeps_using_its_runner_without_a_backend() {
        let runner_called = Arc::new(AtomicBool::new(false));
        let host = CapabilityHost::new();
        host.register(registration(runner_called.clone(), false))
            .unwrap();
        let workspace = tempfile::tempdir().unwrap();

        let result = host.execute(&call(), &context(workspace.path()));

        assert_eq!(result.state, crate::runtime::ToolExitState::Completed);
        assert_eq!(result.output["from"], "runner");
        assert!(runner_called.load(Ordering::SeqCst));
    }

    #[cfg(windows)]
    #[test]
    fn product_shell_runs_through_the_windows_appcontainer_backend() {
        use crate::capability::shell::{lock_shell_test, SHELL_TEST_TIMEOUT_SECS};

        let _guard = lock_shell_test();
        let host = CapabilityHost::product_defaults().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let output_path = workspace.path().join("host-sandbox.txt");
        let command = format!(
            "Set-Content -LiteralPath '{}' -Value 'host-sandbox-ok' -NoNewline -ErrorAction Stop; Get-Content -LiteralPath '{}' -Raw -ErrorAction Stop",
            output_path.display(),
            output_path.display()
        );
        let call = ToolCall {
            id: "call-shell".to_string(),
            name: "run_shell".to_string(),
            arguments: json!({"command": command}),
        };

        let mut context = context(workspace.path());
        context.timeout = std::time::Duration::from_secs(SHELL_TEST_TIMEOUT_SECS);
        let result = host.execute(&call, &context);

        assert_eq!(result.state, crate::runtime::ToolExitState::Completed);
        assert_eq!(
            std::fs::read_to_string(output_path).unwrap(),
            "host-sandbox-ok"
        );
        assert_eq!(result.output["stdout"], "host-sandbox-ok");
    }

    #[cfg(windows)]
    #[test]
    fn cancelling_a_running_product_shell_terminates_its_appcontainer_job() {
        use crate::capability::shell::{lock_shell_test, SHELL_TEST_TIMEOUT_SECS};

        let _guard = lock_shell_test();
        let host = CapabilityHost::product_defaults().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let started = workspace.path().join("cancel-started.txt");
        let command = format!(
            "Set-Content -LiteralPath '{}' -Value 'started' -ErrorAction Stop; Start-Sleep -Seconds 30",
            started.display()
        );
        let call = ToolCall {
            id: "call-shell-cancel".to_string(),
            name: "run_shell".to_string(),
            arguments: json!({"command": command}),
        };
        let mut context = context(workspace.path());
        context.timeout = std::time::Duration::from_secs(SHELL_TEST_TIMEOUT_SECS);
        let cancel = context.cancel.clone();
        let started_for_canceller = started.clone();
        let canceller = std::thread::spawn(move || {
            let deadline = std::time::Instant::now()
                + std::time::Duration::from_secs(SHELL_TEST_TIMEOUT_SECS / 2);
            while !started_for_canceller.exists() && std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            assert!(
                started_for_canceller.exists(),
                "sandbox command never started"
            );
            cancel.store(true, Ordering::Release);
        });

        let result = host.execute(&call, &context);
        canceller.join().unwrap();

        assert_eq!(result.state, crate::runtime::ToolExitState::Cancelled);
        assert!(started.exists());
    }
}
