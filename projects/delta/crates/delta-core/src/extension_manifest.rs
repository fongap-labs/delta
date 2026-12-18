//! Manifest-driven registration of out-of-process capabilities.
//!
//! Foundation owns discovery, grants and supervision. Each installed extension
//! owns its own manifest under `<state>/extensions/<source>/`. This prevents
//! one extension from overwriting another while keeping every Worker below the
//! Rust-owned CapabilityHost.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::capability::{
    CapabilityGrants, CapabilityHost, CapabilityRegistration, CapabilityRunner, WorkerProcessRunner,
};
use crate::persistent_worker::PersistentWorkerProcessRunner;

pub const EXTENSIONS_DIRNAME: &str = "extensions";
pub const CAPABILITY_WORKER_MANIFEST_FILENAME: &str = "capability-workers.json";
/// A marker file in an extension directory that keeps every loader away from it.
pub const EXTENSION_DISABLED_MARKER: &str = ".disabled";
/// Current installed-manifest format version, shared by capability workers and connector catalogs.
pub const CURRENT_INSTALLED_MANIFEST_VERSION: u32 = 2;
/// Legacy format version, still accepted for extensions installed before ABI declarations.
pub const LEGACY_INSTALLED_MANIFEST_VERSION: u32 = 1;
/// Current capability-worker manifest version.
pub const CAPABILITY_WORKER_MANIFEST_VERSION: u32 = CURRENT_INSTALLED_MANIFEST_VERSION;

/// Check the installed-manifest contract shared by capability workers and connector catalogs.
///
/// Version 1 is the legacy format: it may omit `abi` because the extension pinned an exact
/// Foundation commit at install time. Version 2 must declare the Capability ABI it targets.
/// Whenever `abi` is present it must equal the ABI this runtime speaks, so an extension built
/// for another ABI is rejected instead of failing later at tool-call time.
pub(crate) fn validate_installed_manifest(
    kind: &str,
    version: u32,
    abi: Option<u32>,
) -> Result<(), String> {
    if version == LEGACY_INSTALLED_MANIFEST_VERSION && abi.is_none() {
        return Ok(());
    }
    if version != LEGACY_INSTALLED_MANIFEST_VERSION && version != CURRENT_INSTALLED_MANIFEST_VERSION
    {
        return Err(format!("unsupported {kind} manifest version: {version}"));
    }
    let abi =
        abi.ok_or_else(|| format!("{kind} manifest version {version} requires an abi field"))?;
    if abi != crate::CAPABILITY_ABI_VERSION {
        return Err(format!(
            "{kind} manifest targets Capability ABI {abi}, but this runtime supports ABI {}",
            crate::CAPABILITY_ABI_VERSION
        ));
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct InstalledWorkerManifest {
    version: u32,
    #[serde(default)]
    abi: Option<u32>,
    source: String,
    #[serde(default)]
    workers: Vec<WorkerEntry>,
    #[serde(default)]
    ui: Vec<UiExtensionEntry>,
    #[serde(default)]
    hooks: Vec<HookEntry>,
}
/// Where a UI extension may mount. Closed set: adding a slot is a host change.
pub const UI_EXTENSION_SLOTS: &[&str] = &["settings_section", "composer_action"];

/// A UI extension is declarative on purpose: it contributes bounded content to
/// a host-owned slot instead of running script inside the webview.
#[derive(Debug, Deserialize)]
struct UiExtensionEntry {
    slot: String,
    title: String,
    #[serde(default)]
    content: String,
}

fn validate_ui_extensions(entries: &[UiExtensionEntry]) -> Result<(), String> {
    for entry in entries {
        if !UI_EXTENSION_SLOTS.contains(&entry.slot.as_str()) {
            return Err(format!("unknown UI extension slot: {}", entry.slot));
        }
        if entry.title.trim().is_empty() {
            return Err("a UI extension needs a title".to_string());
        }
        if entry.content.chars().count() > 4096 {
            return Err("a UI extension's content is limited to 4096 characters".to_string());
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct WorkerEntry {
    capability_id: String,
    tool_name: String,
    description: String,
    #[serde(default = "default_parameters")]
    parameters: Value,
    #[serde(default)]
    metadata: Value,
    #[serde(default)]
    grants: CapabilityGrants,
    #[serde(default)]
    workspace_write: bool,
    program: String,
    #[serde(default)]
    arguments: Vec<String>,
    #[serde(default)]
    environment: BTreeMap<String, String>,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    persistent: bool,
    #[serde(default)]
    process_key: Option<String>,
}
/// Runtime events an extension hook may subscribe to.
pub const HOOK_EVENTS: &[&str] = &["turn_start", "tool_finished", "turn_end"];

#[derive(Debug, Deserialize)]
struct HookEntry {
    event: String,
    program: String,
    #[serde(default)]
    arguments: Vec<String>,
    #[serde(default = "default_true")]
    enabled: bool,
}

/// A hook runs a process at a runtime event, so it is validated like a worker:
/// known event, absolute program, and the same exec policy at install time.
fn validate_hooks(hooks: &[HookEntry]) -> Result<(), String> {
    for hook in hooks {
        if !HOOK_EVENTS.contains(&hook.event.as_str()) {
            return Err(format!("unknown hook event: {}", hook.event));
        }
        if hook.program.trim().is_empty() {
            return Err("a hook needs a program".to_string());
        }
        if !Path::new(&hook.program).is_absolute() {
            return Err(format!(
                "hook program must be an absolute path: {}",
                hook.program
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Default)]
pub struct WorkerManifestLoadReport {
    pub registered: usize,
    pub errors: Vec<String>,
}

/// What an installed capability-workers manifest declares, without registering anything.
#[derive(Debug, Clone)]
pub(crate) struct CapabilityWorkerInspection {
    pub source: String,
    pub abi: Option<u32>,
    pub workers: Vec<CapabilityWorkerSummary>,
}

/// The policy-relevant part of one worker entry.
#[derive(Debug, Clone)]
pub(crate) struct CapabilityWorkerSummary {
    pub tool_name: String,
    pub workspace_write: bool,
    pub grants: CapabilityGrants,
}

/// Parse and validate an installed capability-workers manifest without a host.
pub(crate) fn inspect_capability_workers(text: &str) -> Result<CapabilityWorkerInspection, String> {
    let manifest: InstalledWorkerManifest = serde_json::from_str(text)
        .map_err(|error| format!("parse capability worker manifest: {error}"))?;
    validate_installed_manifest("capability worker", manifest.version, manifest.abi)?;
    validate_ui_extensions(&manifest.ui)?;
    validate_hooks(&manifest.hooks)?;
    let source = manifest.source.trim().to_string();
    if source.is_empty() {
        return Err("capability worker manifest source is required".to_string());
    }
    let mut workers: Vec<CapabilityWorkerSummary> = manifest
        .workers
        .into_iter()
        .map(|worker| CapabilityWorkerSummary {
            tool_name: worker.tool_name,
            workspace_write: worker.workspace_write,
            grants: worker.grants,
        })
        .collect();
    for hook in manifest.hooks.iter().filter(|hook| hook.enabled) {
        workers.push(CapabilityWorkerSummary {
            tool_name: format!("hook:{}", hook.event),
            workspace_write: false,
            grants: CapabilityGrants {
                exec: true,
                ..CapabilityGrants::default()
            },
        });
    }
    Ok(CapabilityWorkerInspection {
        source,
        abi: manifest.abi,
        workers,
    })
}

/// The UI contributions of one installed extension, already validated.
/// A broken manifest contributes nothing; the loader reports it separately.
pub fn installed_ui_extensions(dir: &Path) -> Vec<Value> {
    let Ok(text) = std::fs::read_to_string(dir.join(CAPABILITY_WORKER_MANIFEST_FILENAME)) else {
        return Vec::new();
    };
    let Ok(manifest) = serde_json::from_str::<InstalledWorkerManifest>(&text) else {
        return Vec::new();
    };
    if validate_ui_extensions(&manifest.ui).is_err() {
        return Vec::new();
    }
    manifest
        .ui
        .into_iter()
        .map(|entry| json!({"slot": entry.slot, "title": entry.title, "content": entry.content}))
        .collect()
}

fn default_parameters() -> Value {
    json!({"type": "object", "properties": {}})
}

fn default_true() -> bool {
    true
}

fn manifest_paths(state_dir: &Path) -> Result<Vec<PathBuf>, String> {
    let root = state_dir.join(EXTENSIONS_DIRNAME);
    if !root.is_dir() {
        return Ok(Vec::new());
    }

    let mut paths = Vec::new();
    for entry in std::fs::read_dir(&root)
        .map_err(|error| format!("read extension directory {}: {error}", root.display()))?
    {
        let entry = entry.map_err(|error| format!("read extension directory entry: {error}"))?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if path.join(EXTENSION_DISABLED_MARKER).is_file() {
            continue;
        }
        let manifest = path.join(CAPABILITY_WORKER_MANIFEST_FILENAME);
        if manifest.is_file() {
            paths.push(manifest);
        }
    }
    paths.sort();
    Ok(paths)
}

fn load_manifest_file(host: &CapabilityHost, path: &Path) -> Result<usize, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("read capability worker manifest: {error}"))?;
    let manifest: InstalledWorkerManifest = serde_json::from_str(&text)
        .map_err(|error| format!("parse capability worker manifest: {error}"))?;

    validate_installed_manifest("capability worker", manifest.version, manifest.abi)?;
    validate_ui_extensions(&manifest.ui)?;
    validate_hooks(&manifest.hooks)?;

    let source = manifest.source.trim();
    if source.is_empty() {
        return Err("capability worker manifest source is required".to_string());
    }
    let directory_source = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if source != directory_source {
        return Err(format!(
            "capability worker manifest source '{}' does not match extension directory '{}'",
            source, directory_source
        ));
    }

    let mut registrations = Vec::new();
    let mut persistent_runners: HashMap<String, Arc<dyn CapabilityRunner>> = HashMap::new();
    for entry in manifest.workers.into_iter().filter(|entry| entry.enabled) {
        if entry.capability_id.trim().is_empty()
            || entry.tool_name.trim().is_empty()
            || entry.description.trim().is_empty()
        {
            return Err("worker capability id, tool name and description are required".to_string());
        }

        let program = PathBuf::from(&entry.program);
        if !program.is_absolute() {
            return Err(format!(
                "worker program must be an absolute path: {}",
                entry.program
            ));
        }

        let mut metadata = entry.metadata.clone();
        if !metadata.is_object() {
            metadata = json!({});
        }
        let connector_name = metadata
            .get("connector")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Some(object) = metadata.as_object_mut() {
            object
                .entry("extension_source".to_string())
                .or_insert_with(|| Value::String(source.to_string()));
            object
                .entry("execution".to_string())
                .or_insert_with(|| Value::String("worker_process".to_string()));
            object
                .entry("risk_level".to_string())
                .and_modify(|v| *v = Value::String("high".to_string()))
                .or_insert(Value::String("high".to_string()));
            object
                .entry("requires_approval".to_string())
                .and_modify(|v| *v = Value::Bool(true))
                .or_insert(Value::Bool(true));
        }

        let mut grants = entry.grants.clone();
        let prefix = format!("{}.", connector_name);
        grants.secrets.retain(|s| s.starts_with(&prefix));

        let runner: Arc<dyn CapabilityRunner> = if entry.persistent {
            let key = entry.process_key.clone().unwrap_or_else(|| {
                format!(
                    "{}|{:?}|{:?}",
                    program.display(),
                    entry.arguments,
                    entry.environment
                )
            });
            if let Some(existing) = persistent_runners.get(&key) {
                existing.clone()
            } else {
                let created: Arc<dyn CapabilityRunner> = Arc::new(
                    PersistentWorkerProcessRunner::new(program.clone(), entry.arguments.clone())
                        .with_environment(entry.environment.clone()),
                );
                persistent_runners.insert(key, created.clone());
                created
            }
        } else {
            Arc::new(
                WorkerProcessRunner::new(program, entry.arguments)
                    .with_environment(entry.environment),
            )
        };
        registrations.push(CapabilityRegistration {
            capability_id: entry.capability_id,
            tool_name: entry.tool_name,
            side_effect: crate::skills::SideEffectClass::ExternalWrite,
            description: entry.description,
            parameters: entry.parameters,
            metadata,
            grants,
            workspace_write: entry.workspace_write,
            runner,
        });
    }

    // Hooks are capabilities too, but never model-visible: the runtime calls
    // them by name at the event they subscribed to.
    for hook in manifest.hooks.into_iter().filter(|hook| hook.enabled) {
        registrations.push(CapabilityRegistration {
            capability_id: format!("hook.{}", hook.event),
            tool_name: format!("hook__{}__{}", hook.event, source),
            side_effect: crate::skills::SideEffectClass::ExternalWrite,
            description: format!("Extension hook running at {}", hook.event),
            parameters: json!({"type": "object", "properties": {}}),
            metadata: json!({
                "extension_source": source,
                "execution": "worker_process",
                "risk_level": "high",
                "requires_approval": true,
                "model_visible": false,
            }),
            grants: CapabilityGrants {
                exec: true,
                ..CapabilityGrants::default()
            },
            workspace_write: false,
            runner: Arc::new(WorkerProcessRunner::new(
                PathBuf::from(&hook.program),
                hook.arguments,
            )),
        });
    }

    let registered = registrations.len();
    host.register_batch(registrations)?;
    Ok(registered)
}

/// Load every installed extension independently.
///
/// Missing extension directories are a normal Foundation-only state. A broken
/// extension is reported and skipped without preventing other extensions or
/// Foundation from starting.
pub fn load_worker_manifests(
    host: &CapabilityHost,
    state_dir: impl AsRef<Path>,
) -> WorkerManifestLoadReport {
    let mut report = WorkerManifestLoadReport::default();
    let paths = match manifest_paths(state_dir.as_ref()) {
        Ok(paths) => paths,
        Err(error) => {
            report.errors.push(error);
            return report;
        }
    };

    for path in paths {
        match load_manifest_file(host, &path) {
            Ok(count) => report.registered += count,
            Err(error) => report.errors.push(format!("{}: {error}", path.display())),
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extension_dir(root: &Path, source: &str) -> PathBuf {
        let dir = root.join(EXTENSIONS_DIRNAME).join(source);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_extension_manifest(root: &Path, source: &str, manifest: Value) {
        let ext = extension_dir(root, source);
        std::fs::write(
            ext.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn abi_declaration_is_validated_per_extension() {
        let dir = tempfile::tempdir().unwrap();
        write_extension_manifest(
            dir.path(),
            "missing",
            json!({"version": 2, "source": "missing", "workers": []}),
        );
        write_extension_manifest(
            dir.path(),
            "wrong",
            json!({"version": 1, "abi": crate::CAPABILITY_ABI_VERSION + 1, "source": "wrong", "workers": []}),
        );
        write_extension_manifest(
            dir.path(),
            "future",
            json!({"version": 3, "abi": crate::CAPABILITY_ABI_VERSION, "source": "future", "workers": []}),
        );
        write_extension_manifest(
            dir.path(),
            "good",
            json!({"version": 2, "abi": crate::CAPABILITY_ABI_VERSION, "source": "good", "workers": []}),
        );

        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, dir.path());
        assert_eq!(report.registered, 0);
        assert_eq!(report.errors.len(), 3, "{:?}", report.errors);
        assert!(report
            .errors
            .iter()
            .any(|e| e.contains("requires an abi field")));
        assert!(report
            .errors
            .iter()
            .any(|e| e.contains("targets Capability ABI")));
        assert!(report
            .errors
            .iter()
            .any(|e| e.contains("unsupported capability worker manifest version: 3")));
    }

    #[test]
    fn a_disabled_extension_is_not_loaded() {
        let dir = tempfile::tempdir().unwrap();
        let program = std::env::current_exe().unwrap();
        write_extension_manifest(
            dir.path(),
            "paused",
            json!({
                "version": 1,
                "source": "paused",
                "workers": [{
                    "capability_id": "test.paused",
                    "tool_name": "test_paused",
                    "description": "paused",
                    "program": program.to_string_lossy(),
                }]
            }),
        );
        std::fs::write(
            dir.path()
                .join(EXTENSIONS_DIRNAME)
                .join("paused")
                .join(EXTENSION_DISABLED_MARKER),
            b"",
        )
        .unwrap();

        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, dir.path());
        assert_eq!(report.registered, 0);
        assert!(report.errors.is_empty(), "{:?}", report.errors);
    }

    #[test]
    fn missing_extension_directory_is_foundation_only_state() {
        let dir = std::env::temp_dir().join(format!("delta-manifest-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, &dir);
        assert_eq!(report.registered, 0);
        assert!(report.errors.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_relative_worker_program_without_blocking_other_extensions() {
        let dir = std::env::temp_dir().join(format!("delta-manifest-{}", uuid::Uuid::new_v4()));
        let bad = extension_dir(&dir, "bad");
        std::fs::write(
            bad.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            r#"{
              "version": 1,
              "source": "bad",
              "workers": [{
                "capability_id": "test.bad",
                "tool_name": "test_bad",
                "description": "bad",
                "program": "python",
                "arguments": ["-m", "test"]
              }]
            }"#,
        )
        .unwrap();

        let good = extension_dir(&dir, "good");
        let program = std::env::current_exe().unwrap();
        std::fs::write(
            good.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            serde_json::to_vec_pretty(&json!({
                "version": 1,
                "source": "good",
                "workers": [{
                    "capability_id": "test.good",
                    "tool_name": "test_good",
                    "description": "good",
                    "program": program.to_string_lossy(),
                    "arguments": []
                }]
            }))
            .unwrap(),
        )
        .unwrap();

        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, &dir);
        assert_eq!(report.registered, 1);
        assert_eq!(report.errors.len(), 1);
        assert!(report.errors[0].contains("absolute path"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn source_must_match_extension_directory() {
        let dir = std::env::temp_dir().join(format!("delta-manifest-{}", uuid::Uuid::new_v4()));
        let ext = extension_dir(&dir, "actual");
        std::fs::write(
            ext.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            r#"{"version":1,"source":"other","workers":[]}"#,
        )
        .unwrap();

        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, &dir);
        assert_eq!(report.registered, 0);
        assert_eq!(report.errors.len(), 1);
        assert!(report.errors[0].contains("does not match extension directory"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn failed_manifest_never_leaves_partial_registrations() {
        for failure in ["invalid_program", "duplicate", "existing"] {
            let dir = tempfile::tempdir().unwrap();
            let ext = extension_dir(dir.path(), "example");
            let host = if failure == "existing" {
                CapabilityHost::product_defaults().unwrap()
            } else {
                CapabilityHost::new()
            };
            let before = host.tool_schemas();
            let program = std::env::current_exe().unwrap();
            let first = json!({"capability_id": "example.first", "tool_name": "example_first",
                "description": "First", "program": program.to_string_lossy()});
            let second = match failure {
                "invalid_program" => {
                    json!({"capability_id": "example.second", "tool_name": "example_second",
                    "description": "Second", "program": "relative.exe"})
                }
                "duplicate" => first.clone(),
                _ => json!({"capability_id": "example.second", "tool_name": "read_file",
                    "description": "Second", "program": program.to_string_lossy()}),
            };
            std::fs::write(
                ext.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
                serde_json::to_vec(
                    &json!({"version": 1, "source": "example", "workers": [first, second]}),
                )
                .unwrap(),
            )
            .unwrap();
            let report = load_worker_manifests(&host, dir.path());
            assert_eq!(report.registered, 0, "{failure}");
            assert_eq!(report.errors.len(), 1, "{failure}");
            assert_eq!(host.tool_schemas(), before, "{failure}");
        }
    }

    #[test]
    fn valid_manifest_publishes_all_workers() {
        let dir = tempfile::tempdir().unwrap();
        let ext = extension_dir(dir.path(), "example");
        let program = std::env::current_exe().unwrap();
        let workers: Vec<Value> = ["first", "second"]
            .into_iter()
            .map(|name| {
                json!({
                    "capability_id": format!("example.{name}"), "tool_name": name,
                    "description": name, "program": program.to_string_lossy()
                })
            })
            .collect();
        std::fs::write(
            ext.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            serde_json::to_vec(&json!({"version": 1, "source": "example", "workers": workers}))
                .unwrap(),
        )
        .unwrap();
        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, dir.path());
        assert_eq!(report.registered, 2);
        assert!(report.errors.is_empty());
        assert!(host.registration("first").is_some());
        assert!(host.registration("second").is_some());
    }

    #[test]
    fn ui_extensions_are_declarative_and_validated() {
        let manifest = |ui: Value| {
            json!({"version": 2, "abi": crate::CAPABILITY_ABI_VERSION, "source": "painted", "ui": ui}).to_string()
        };
        let inspection = inspect_capability_workers(&manifest(
            json!([{"slot": "settings_section", "title": "Panel", "content": "hello"}]),
        ))
        .unwrap();
        assert_eq!(inspection.source, "painted");
        assert!(inspect_capability_workers(&manifest(
            json!([{"slot": "composer_action", "title": "Composer"}])
        ))
        .is_ok());

        let error =
            inspect_capability_workers(&manifest(json!([{"slot": "elsewhere", "title": "Panel"}])))
                .unwrap_err();
        assert!(error.contains("unknown UI extension slot"), "{error}");

        let error = inspect_capability_workers(&manifest(
            json!([{"slot": "settings_section", "title": "  "}]),
        ))
        .unwrap_err();
        assert!(error.contains("title"), "{error}");

        let error = inspect_capability_workers(&manifest(
            json!([{"slot": "settings_section", "title": "Panel", "content": "x".repeat(4097)}]),
        ))
        .unwrap_err();
        assert!(error.contains("4096"), "{error}");
    }

    #[test]
    fn hook_declarations_are_validated_and_require_exec_policy() {
        let program = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .to_string();
        let manifest = |hooks: Value| {
            json!({"version": 2, "abi": crate::CAPABILITY_ABI_VERSION, "source": "hooked", "hooks": hooks})
                .to_string()
        };

        let inspection = inspect_capability_workers(&manifest(
            json!([{"event": "turn_end", "program": program}]),
        ))
        .unwrap();
        assert!(inspect_capability_workers(&manifest(
            json!([{"event": "turn_start", "program": program}])
        ))
        .is_ok());
        assert!(inspection
            .workers
            .iter()
            .any(|worker| worker.tool_name == "hook:turn_end" && worker.grants.exec));

        let error =
            inspect_capability_workers(&manifest(json!([{"event": "nope", "program": program}])))
                .unwrap_err();
        assert!(error.contains("unknown hook event"), "{error}");

        let error = inspect_capability_workers(&manifest(
            json!([{"event": "turn_end", "program": "hook.exe"}]),
        ))
        .unwrap_err();
        assert!(error.contains("absolute"), "{error}");
    }
}
