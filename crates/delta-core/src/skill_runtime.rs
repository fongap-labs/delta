//! Bundled skill scripts: one sandboxed capability that runs a skill's own Python file.
//!
//! A skill may name a script (`script: scripts/main.py` in `SKILL.md`). The script is
//! never run in-process: the Runtime resolves it inside the skill folder, checks the
//! skill's declared permissions against the job's grants, and starts the shared Python
//! runtime under the OS sandbox through [`WorkerProcessRunner`].
//!
//! Permission mapping is deliberately narrow (fail closed):
//! - `workspace.read` needs a read grant;
//! - `workspace.write` needs a write grant;
//! - anything else (network, secrets, exec) is refused: a skill script runs with the
//!   workspace only, never with the user's credentials or the network.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use crate::capability::{
    CapabilityControl, CapabilityGrants, CapabilityJob, CapabilityRegistration, CapabilityResult,
    CapabilityRunner, WorkerProcessRunner,
};
use crate::skills::{SideEffectClass, SkillStore};

pub const PYTHON_ENV: &str = "DELTA_SKILL_PYTHON";
pub const ROOT_ENV: &str = "DELTA_SKILL_ROOT";
pub const TOOL_NAME: &str = "run_skill_script";

const RUNNER_PARTS: [&str; 3] = ["packages", "skill_runtime", "runner.py"];
const ALLOWED_PERMISSIONS: [&str; 2] = ["workspace.read", "workspace.write"];

/// The fixed Python runtime that runs skill scripts: an interpreter and the shim.
#[derive(Debug, Clone)]
pub struct SkillRuntime {
    python: PathBuf,
    runner: PathBuf,
}

impl SkillRuntime {
    /// Reads the runtime from the process environment (development checkouts).
    pub fn from_env() -> Option<Self> {
        Self::from_lookup(|name| std::env::var_os(name))
    }

    /// The shared runtime pack installed under `state_dir` on first use.
    pub(crate) fn from_installed(
        state_dir: &Path,
        pack: &crate::runtime_install::PackSource,
    ) -> Option<Self> {
        let (root, python) = crate::runtime_install::installed_python_pack(state_dir, pack)?;
        let runner = RUNNER_PARTS.iter().fold(root, |path, part| path.join(part));
        runner.is_file().then_some(Self { python, runner })
    }

    fn from_lookup(lookup: impl Fn(&str) -> Option<OsString>) -> Option<Self> {
        let python = PathBuf::from(lookup(PYTHON_ENV)?);
        let root = PathBuf::from(lookup(ROOT_ENV)?);
        let runner = RUNNER_PARTS.iter().fold(root, |path, part| path.join(part));
        (python.is_file() && runner.is_file()).then_some(Self { python, runner })
    }
}

/// The `run_skill_script` tool, or nothing when no Python runtime is configured.
pub fn registration(
    skills: Arc<SkillStore>,
    runtime: Option<&SkillRuntime>,
) -> Option<CapabilityRegistration> {
    let runtime = runtime?.clone();
    Some(CapabilityRegistration {
        capability_id: "skill.script.run".to_string(),
        tool_name: TOOL_NAME.to_string(),
        description: "Run the bundled Python script of an installed skill in the workspace. \
            Use it only when the skill you are following names a script. The script runs without \
            network access or credentials, and its printed output is returned verbatim."
            .to_string(),
        parameters: json!({
            "type": "object", "required": ["name"],
            "properties": {
                "name": {"type": "string", "description": "The skill whose bundled script to run."},
                "input": {"type": "object", "description": "Values the script reads as JSON from DELTA_SKILL_INPUT."}
            }
        }),
        metadata: json!({
            "risk_level": "high",
            "requires_approval": true,
            "category": "filesystem",
            "capabilities": ["skill.script"],
        }),
        side_effect: SideEffectClass::ExternalWrite,
        grants: CapabilityGrants::read_only(),
        workspace_write: true,
        runner: Arc::new(SkillScriptRunner { skills, runtime }),
    })
}

struct SkillScriptRunner {
    skills: Arc<SkillStore>,
    runtime: SkillRuntime,
}

impl SkillScriptRunner {
    /// Resolve the skill, enforce its declared permissions, and build the sandboxed runner
    /// together with the grants the script is actually allowed to see.
    fn prepare(&self, job: &CapabilityJob) -> Result<(WorkerProcessRunner, CapabilityJob), String> {
        let name = job
            .arguments
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.trim().is_empty())
            .ok_or("name is required")?;
        let workspace = job
            .workspace
            .as_deref()
            .ok_or("a skill script needs a workspace")?;
        let script = self
            .skills
            .resolve_script(name, Some(workspace))
            .map_err(|error| error.to_string())?;
        enforce_permissions(&script.permissions, &job.grants)?;
        let mut runner = WorkerProcessRunner::new(
            self.runtime.python.clone(),
            vec![
                "-I".to_string(),
                // -I ignores PYTHON* variables, so ask for UTF-8 mode explicitly.
                "-X".to_string(),
                "utf8".to_string(),
                self.runtime.runner.to_string_lossy().to_string(),
                script.script.to_string_lossy().to_string(),
            ],
        )
        .with_environment(BTreeMap::from([(
            "PYTHONIOENCODING".to_string(),
            "utf-8".to_string(),
        )]))
        .with_bootstrap_path(self.runtime.runner.clone())
        .with_bootstrap_path(script.folder.clone())
        .with_bootstrap_path(script.script.clone());
        // The interpreter's own tree must be readable inside the sandbox.
        if let Some(root) = self.runtime.python.parent().and_then(Path::parent) {
            if root != Path::new("/") {
                runner = runner.with_bootstrap_path(root.to_path_buf());
            }
        }
        Ok((runner, restricted_job(job, &script.permissions)))
    }
}

/// The job the script receives: only what the skill declared, never more. The host's
/// effective grants are workspace-wide, so this is what actually narrows them.
fn restricted_job(job: &CapabilityJob, permissions: &[String]) -> CapabilityJob {
    let declared = |permission: &str| permissions.iter().any(|item| item == permission);
    let mut restricted = job.clone();
    if !declared("workspace.read") {
        restricted.grants.read_roots.clear();
        restricted.boundary.read_roots.clear();
    }
    if !declared("workspace.write") {
        restricted.grants.write_roots.clear();
        restricted.boundary.write_roots.clear();
    }
    // A skill script never carries network, secrets or extra exec grants.
    restricted.grants.network.clear();
    restricted.boundary.network.clear();
    restricted.grants.secrets.clear();
    restricted.boundary.secrets.clear();
    restricted.secret_values.clear();
    restricted
}

impl CapabilityRunner for SkillScriptRunner {
    fn run(&self, job: &CapabilityJob, control: &CapabilityControl) -> CapabilityResult {
        match self.prepare(job) {
            Ok((inner, restricted)) => inner.run(&restricted, control),
            Err(error) => CapabilityResult::failed(&job.job_id, &error, Some("skill_script")),
        }
    }

    fn run_sandboxed(
        &self,
        job: &CapabilityJob,
        control: &CapabilityControl,
    ) -> Option<CapabilityResult> {
        match self.prepare(job) {
            Ok((inner, restricted)) => inner.run_sandboxed(&restricted, control),
            Err(error) => Some(CapabilityResult::failed(
                &job.job_id,
                &error,
                Some("skill_script"),
            )),
        }
    }
}

/// The skill's declared permissions must fit what this call actually grants.
fn enforce_permissions(declared: &[String], grants: &CapabilityGrants) -> Result<(), String> {
    for permission in declared {
        match permission.as_str() {
            "workspace.read" => {
                if grants.read_roots.is_empty() {
                    return Err(
                        "the skill script asked for workspace.read, but this call has no read grant"
                            .to_string(),
                    );
                }
            }
            "workspace.write" => {
                if grants.write_roots.is_empty() {
                    return Err(
                        "the skill script asked for workspace.write, but this call has no write grant"
                            .to_string(),
                    );
                }
            }
            other => {
                return Err(format!(
                    "a skill script cannot have {other}: only {} are supported",
                    ALLOWED_PERMISSIONS.join(" and ")
                ))
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{ToolCall, ToolExecutionContext, ToolExecutor};
    use std::sync::atomic::AtomicBool;

    fn grants() -> CapabilityGrants {
        CapabilityGrants {
            read_roots: vec!["/ws".to_string()],
            ..CapabilityGrants::read_only()
        }
    }

    #[test]
    fn only_workspace_permissions_are_mapped() {
        assert!(enforce_permissions(&[], &grants()).is_ok());
        assert!(enforce_permissions(&["workspace.read".to_string()], &grants()).is_ok());
        let error = enforce_permissions(&["workspace.write".to_string()], &grants()).unwrap_err();
        assert!(error.contains("no write grant"), "{error}");
        let mut writable = grants();
        writable.write_roots = vec!["/ws".to_string()];
        assert!(enforce_permissions(&["workspace.write".to_string()], &writable).is_ok());
        for refused in ["network", "secrets", "exec", "anything"] {
            let error = enforce_permissions(&[refused.to_string()], &grants()).unwrap_err();
            assert!(error.contains("cannot have"), "{refused}: {error}");
        }
    }

    #[test]
    fn a_script_sees_only_the_grants_it_declared() {
        let mut job = CapabilityJob::new("skill.script.run", "j", json!({}));
        job.grants.read_roots = vec!["/ws".to_string()];
        job.grants.write_roots = vec!["/ws".to_string()];
        job.grants.network = vec!["https://api.example.com:443".to_string()];
        job.boundary = crate::capability::CapabilityBoundary::from_grants(&job.grants, "test");
        job.secret_values.insert("k".to_string(), "v".to_string());

        let read_only = restricted_job(&job, &["workspace.read".to_string()]);
        assert_eq!(read_only.grants.read_roots, vec!["/ws"]);
        assert!(read_only.grants.write_roots.is_empty());
        assert!(read_only.boundary.write_roots.is_empty());
        assert!(read_only.grants.network.is_empty());
        assert!(read_only.grants.secrets.is_empty());
        assert!(read_only.secret_values.is_empty());

        let nothing = restricted_job(&job, &[]);
        assert!(nothing.grants.read_roots.is_empty());
        assert!(nothing.boundary.read_roots.is_empty());
    }

    #[test]
    fn no_registration_without_a_runtime() {
        let temp = tempfile::tempdir().unwrap();
        let skills = Arc::new(SkillStore::open(temp.path()).unwrap());
        assert!(registration(skills, None).is_none());
    }

    fn copy_runtime(repository: &Path, root: &Path) {
        let source = repository.join("packages").join("skill_runtime");
        let target = root.join("packages").join("skill_runtime");
        std::fs::create_dir_all(&target).unwrap();
        for entry in std::fs::read_dir(source).unwrap() {
            let entry = entry.unwrap();
            std::fs::copy(entry.path(), target.join(entry.file_name())).unwrap();
        }
    }

    fn runtime(root: &Path, python: &Path) -> SkillRuntime {
        SkillRuntime::from_lookup(|name| match name {
            PYTHON_ENV => Some(python.as_os_str().to_os_string()),
            ROOT_ENV => Some(root.as_os_str().to_os_string()),
            _ => None,
        })
        .expect("the copied runner and interpreter exist")
    }

    fn execute(
        host: &crate::capability::CapabilityHost,
        name: &str,
        workspace: &Path,
    ) -> crate::runtime::ToolResult {
        let context = ToolExecutionContext {
            session_id: "session-skill".to_string(),
            run_id: "run-skill".to_string(),
            workspace: Some(workspace.to_string_lossy().to_string()),
            timeout: std::time::Duration::from_secs(120),
            cancel: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(|_| {}),
            secrets: BTreeMap::new(),
            proxy: None,
        };
        let call = ToolCall {
            id: "call-skill".to_string(),
            name: TOOL_NAME.to_string(),
            arguments: json!({"name": name, "input": {"who": "delta"}}),
        };
        host.execute(&call, &context)
    }

    fn install_skill(state: &Path, name: &str, front: &str, script: &str) -> PathBuf {
        let folder = state.join("skills").join(name);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(
            folder.join("SKILL.md"),
            format!("---\nname: {name}\n{front}---\nRun the script.\n"),
        )
        .unwrap();
        std::fs::write(folder.join("main.py"), script).unwrap();
        folder
    }

    /// Runs a real skill script through the product sandbox. Needs a self-contained
    /// interpreter: DELTA_SKILL_PYTHON (the development runtime reads DELTA_SKILL_ROOT).
    #[test]
    fn a_real_skill_script_runs_in_the_sandbox_and_a_refusal_comes_first() {
        let Some(python) = std::env::var_os(PYTHON_ENV).map(PathBuf::from) else {
            eprintln!("skipped: {PYTHON_ENV} is not set, so no skill script can run here");
            return;
        };
        let repository = Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .find(|path| path.join("packages").join("skill_runtime").is_dir())
            .expect("repository root")
            .to_path_buf();
        let state = tempfile::tempdir().unwrap();
        let workspace = state.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let root = state.path().join("skill-root");
        copy_runtime(&repository, &root);
        let runtime = runtime(&root, &python);

        let skills = Arc::new(SkillStore::open(state.path()).unwrap());
        let host = crate::capability::CapabilityHost::product_defaults()
            .expect("the product sandbox backend");
        host.register(
            registration(skills, Some(&runtime)).expect("the runtime registers the tool"),
        )
        .unwrap();

        install_skill(
            state.path(),
            "greet",
            "permissions: workspace.read, workspace.write\nscript: main.py\n",
            "import json, os\nwho = json.loads(os.environ['DELTA_SKILL_INPUT'])['who']\nprint('hello ' + who)\nopen('greeting.txt', 'w', encoding='utf-8').write(who)\n",
        );
        let result = execute(&host, "greet", &workspace);
        assert_eq!(result.error, None, "{:?} {:?}", result.error, result.output);
        assert_eq!(
            result.output["stdout"].as_str().unwrap().trim(),
            "hello delta"
        );
        assert_eq!(
            std::fs::read_to_string(workspace.join("greeting.txt")).unwrap(),
            "delta"
        );

        // A permission the mapping does not support is refused before anything runs.
        install_skill(
            state.path(),
            "grabby",
            "permissions: network\nscript: main.py\n",
            "print('should not run')\n",
        );
        let refused = execute(&host, "grabby", &workspace);
        assert!(
            refused
                .error
                .as_deref()
                .is_some_and(|error| error.contains("cannot have network")),
            "{:?}",
            refused.error
        );
    }
}
