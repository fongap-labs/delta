//! Lifecycle of installed extensions: discover, install, update, enable/disable,
//! configure, uninstall and roll back.
//!
//! The lifecycle owns the *files and their state* under `<state>/extensions/`.
//! It does not own the capabilities an extension publishes: the loaders in
//! [`crate::extension_manifest`] and [`crate::application`] still parse the
//! manifests and register tools at runtime, and the Runtime still governs every
//! call. Disabling writes a marker the loaders honour; no loader is bypassed.
//!
//! One rollback point is kept per extension: a newer update, or an uninstall,
//! replaces the previous backup. This bounds disk use and is stated in the API.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::application::{inspect_connector_catalog, CONNECTOR_CATALOG_FILENAME};
use crate::durability::atomic_write_private;
use crate::extension_manifest::{
    inspect_capability_workers, CAPABILITY_WORKER_MANIFEST_FILENAME, EXTENSIONS_DIRNAME,
    EXTENSION_DISABLED_MARKER,
};
use crate::ShadowReadError;

pub const EXTENSION_LIFECYCLE_FILENAME: &str = "extension-lifecycle.json";
pub const LIFECYCLE_AUTHORITY_VERSION: u32 = 1;
const BACKUPS_DIRNAME: &str = "extension-backups";
const STAGING_DIRNAME: &str = "extension-staging";
const MAX_PAYLOAD_FILES: usize = 4_096;
const MAX_PAYLOAD_BYTES: u64 = 256 * 1024 * 1024;
const MAX_CONFIG_BYTES: usize = 16 * 1024;
const MAX_HISTORY: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionState {
    Installed,
    Disabled,
    Uninstalled,
}

impl ExtensionState {
    fn as_str(self) -> &'static str {
        match self {
            ExtensionState::Installed => "installed",
            ExtensionState::Disabled => "disabled",
            ExtensionState::Uninstalled => "uninstalled",
        }
    }
}

/// What an install is allowed to ask for. Access is checked before anything is
/// copied; a refused extension leaves no trace.
#[derive(Debug, Clone, Copy)]
pub struct ExtensionInstallPolicy {
    pub allow_exec: bool,
    pub allow_network: bool,
    pub allow_secrets: bool,
    pub allow_workspace_write: bool,
}

impl Default for ExtensionInstallPolicy {
    fn default() -> Self {
        Self {
            allow_exec: false,
            allow_network: false,
            allow_secrets: true,
            allow_workspace_write: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LifecycleEvent {
    action: String,
    from: Option<ExtensionState>,
    to: ExtensionState,
    detail: String,
    at: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LifecycleRecord {
    source: String,
    state: ExtensionState,
    generation: u64,
    #[serde(default)]
    abi: Option<u32>,
    #[serde(default = "empty_object")]
    config: Value,
    #[serde(default)]
    backup: Option<String>,
    updated_at: f64,
    #[serde(default)]
    history: Vec<LifecycleEvent>,
}

fn empty_object() -> Value {
    json!({})
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LifecycleAuthority {
    #[serde(default = "current_version")]
    version: u32,
    #[serde(default)]
    entries: BTreeMap<String, LifecycleRecord>,
}

fn current_version() -> u32 {
    LIFECYCLE_AUTHORITY_VERSION
}

impl Default for LifecycleAuthority {
    fn default() -> Self {
        Self {
            version: LIFECYCLE_AUTHORITY_VERSION,
            entries: BTreeMap::new(),
        }
    }
}

fn now_ts() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(0.0)
}

/// The sole authority for extension lifecycle state.
pub struct ExtensionLifecycleStore {
    extensions_dir: PathBuf,
    backups_dir: PathBuf,
    staging_dir: PathBuf,
    authority_path: PathBuf,
}

impl ExtensionLifecycleStore {
    pub fn open(state_dir: impl AsRef<Path>) -> Result<Self, ShadowReadError> {
        let state_dir = state_dir.as_ref();
        std::fs::create_dir_all(state_dir)?;
        let store = Self {
            extensions_dir: state_dir.join(EXTENSIONS_DIRNAME),
            backups_dir: state_dir.join(BACKUPS_DIRNAME),
            staging_dir: state_dir.join(STAGING_DIRNAME),
            authority_path: state_dir.join(EXTENSION_LIFECYCLE_FILENAME),
        };
        store.read_authority()?;
        Ok(store)
    }

    fn read_authority(&self) -> Result<LifecycleAuthority, ShadowReadError> {
        if !self.authority_path.exists() {
            return Ok(LifecycleAuthority::default());
        }
        let text = std::fs::read_to_string(&self.authority_path)?;
        let authority: LifecycleAuthority = serde_json::from_str(&text)?;
        if authority.version != LIFECYCLE_AUTHORITY_VERSION {
            return Err(ShadowReadError::Parse(format!(
                "unsupported extension lifecycle authority version: {}",
                authority.version
            )));
        }
        Ok(authority)
    }

    fn write_authority(&self, authority: &LifecycleAuthority) -> Result<(), ShadowReadError> {
        let bytes = serde_json::to_vec_pretty(authority)?;
        atomic_write_private(&self.authority_path, &bytes)?;
        Ok(())
    }

    fn extension_dir(&self, source: &str) -> PathBuf {
        self.extensions_dir.join(source)
    }

    fn backup_dir(&self, name: &str) -> PathBuf {
        self.backups_dir.join(name)
    }

    fn extension_view(&self, record: &LifecycleRecord) -> Value {
        let on_disk = self.extension_dir(&record.source).is_dir();
        let state = match record.state {
            ExtensionState::Installed | ExtensionState::Disabled if !on_disk => "missing",
            other => other.as_str(),
        };
        json!({
            "source": record.source,
            "state": state,
            "generation": record.generation,
            "abi": record.abi,
            "config": record.config,
            "has_backup": record.backup.is_some(),
            "on_disk": on_disk,
            "updated_at": record.updated_at,
        })
    }

    /// Every managed extension plus any directory nobody manages yet.
    pub fn discover(&self) -> Result<Vec<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        let mut rows: Vec<Value> = authority
            .entries
            .values()
            .map(|record| {
                let mut view = self.extension_view(record);
                view["ui"] = json!(if record.state == ExtensionState::Installed {
                    crate::extension_manifest::installed_ui_extensions(
                        &self.extension_dir(&record.source),
                    )
                } else {
                    Vec::new()
                });
                view
            })
            .collect();
        if self.extensions_dir.is_dir() {
            let entries =
                std::fs::read_dir(&self.extensions_dir).map_err(|error| error.to_string())?;
            for entry in entries {
                let entry = entry.map_err(|error| error.to_string())?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') || authority.entries.contains_key(&name) {
                    continue;
                }
                if entry.path().is_dir() {
                    rows.push(json!({
                        "source": name,
                        "state": "unmanaged",
                        "on_disk": true,
                        "has_backup": false,
                        "ui": crate::extension_manifest::installed_ui_extensions(&entry.path()),
                    }));
                }
            }
        }
        rows.sort_by(|left, right| left["source"].as_str().cmp(&right["source"].as_str()));
        Ok(rows)
    }

    /// The full record of one extension, including its history.
    pub fn status(&self, source: &str) -> Result<Option<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        Ok(authority.entries.get(source).map(|record| {
            let mut view = self.extension_view(record);
            view["history"] = json!(record.history);
            view
        }))
    }

    fn push_event(
        record: &mut LifecycleRecord,
        action: &str,
        from: Option<ExtensionState>,
        detail: &str,
    ) {
        record.history.push(LifecycleEvent {
            action: action.to_string(),
            from,
            to: record.state,
            detail: detail.to_string(),
            at: now_ts(),
        });
        if record.history.len() > MAX_HISTORY {
            let excess = record.history.len() - MAX_HISTORY;
            record.history.drain(..excess);
        }
    }

    /// Install a payload directory as a new extension.
    pub fn install(
        &self,
        source: &str,
        payload: &Path,
        policy: ExtensionInstallPolicy,
    ) -> Result<Value, String> {
        validate_source(source)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        if let Some(record) = authority.entries.get(source) {
            if record.state != ExtensionState::Uninstalled {
                return Err(format!("{source} is already installed; use update"));
            }
        }
        if self.extension_dir(source).exists() {
            return Err(format!(
                "{source} already exists on disk but is not managed; uninstall or adopt it first"
            ));
        }
        let abi = self.inspect_payload(payload, source, policy)?;
        let staging = self.staging_dir.join(format!("install-{}", Uuid::new_v4()));
        copy_tree(payload, &staging)?;
        std::fs::create_dir_all(&self.extensions_dir).map_err(|error| error.to_string())?;
        let target = self.extension_dir(source);
        if let Err(error) = std::fs::rename(&staging, &target) {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("could not move the extension into place: {error}"));
        }

        let previous = authority.entries.get(source).cloned();
        if let Some(backup) = previous.as_ref().and_then(|record| record.backup.clone()) {
            let _ = std::fs::remove_dir_all(self.backup_dir(&backup));
        }
        let generation = previous.as_ref().map_or(1, |record| record.generation + 1);
        let config = previous
            .as_ref()
            .map(|record| record.config.clone())
            .unwrap_or_else(empty_object);
        let mut record = LifecycleRecord {
            source: source.to_string(),
            state: ExtensionState::Installed,
            generation,
            abi,
            config,
            backup: None,
            updated_at: now_ts(),
            history: previous.map(|record| record.history).unwrap_or_default(),
        };
        Self::push_event(
            &mut record,
            "install",
            None,
            "installed from a reviewed payload",
        );
        authority.entries.insert(source.to_string(), record);
        if let Err(error) = self.write_authority(&authority) {
            let _ = std::fs::remove_dir_all(&target);
            return Err(format!("could not record the install: {error}"));
        }
        self.status(source)
            .map(|view| json!({"ok": true, "extension": view}))
    }

    /// Replace an installed payload, keeping one rollback point.
    pub fn update(
        &self,
        source: &str,
        payload: &Path,
        policy: ExtensionInstallPolicy,
    ) -> Result<Value, String> {
        validate_source(source)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get(source)
            .ok_or_else(|| format!("{source} is not installed; install it first"))?
            .clone();
        if record.state == ExtensionState::Uninstalled {
            return Err(format!("{source} is uninstalled; install it first"));
        }
        let target = self.extension_dir(source);
        if !target.is_dir() {
            return Err(format!("the directory of {source} is missing"));
        }
        let abi = self.inspect_payload(payload, source, policy)?;
        let staging = self.staging_dir.join(format!("update-{}", Uuid::new_v4()));
        copy_tree(payload, &staging)?;

        let backup_name = format!("{source}-{}", Uuid::new_v4());
        let backup_path = self.backup_dir(&backup_name);
        std::fs::create_dir_all(&self.backups_dir).map_err(|error| error.to_string())?;
        if let Some(old) = record.backup.clone() {
            let _ = std::fs::remove_dir_all(self.backup_dir(&old));
        }
        std::fs::rename(&target, &backup_path)
            .map_err(|error| format!("could not move the old version aside: {error}"))?;
        if let Err(error) = std::fs::rename(&staging, &target) {
            let _ = std::fs::rename(&backup_path, &target);
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("could not activate the new version: {error}"));
        }
        if record.state == ExtensionState::Disabled {
            let _ = std::fs::write(target.join(EXTENSION_DISABLED_MARKER), b"");
        }

        let from = record.state;
        let mut next = record;
        next.generation += 1;
        next.abi = abi;
        next.backup = Some(backup_name);
        next.updated_at = now_ts();
        Self::push_event(&mut next, "update", Some(from), "payload replaced");
        authority.entries.insert(source.to_string(), next);
        if let Err(error) = self.write_authority(&authority) {
            return Err(format!(
                "the new version is active but the update could not be recorded: {error}"
            ));
        }
        self.status(source)
            .map(|view| json!({"ok": true, "extension": view}))
    }

    /// Turn an extension off (or back on) without deleting it. Loaders see the marker.
    pub fn set_enabled(&self, source: &str, is_enabled: bool) -> Result<Value, String> {
        validate_source(source)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let target = self.extension_dir(source);
        if !target.is_dir() {
            return Err(format!("the directory of {source} is missing"));
        }
        let record = authority
            .entries
            .get_mut(source)
            .ok_or_else(|| format!("{source} is not managed by the lifecycle"))?;
        if record.state == ExtensionState::Uninstalled {
            return Err(format!("{source} is uninstalled"));
        }
        let marker = target.join(EXTENSION_DISABLED_MARKER);
        if is_enabled {
            if marker.exists() {
                std::fs::remove_file(&marker).map_err(|error| error.to_string())?;
            }
        } else {
            std::fs::write(&marker, b"").map_err(|error| error.to_string())?;
        }
        let from = record.state;
        record.state = if is_enabled {
            ExtensionState::Installed
        } else {
            ExtensionState::Disabled
        };
        record.updated_at = now_ts();
        Self::push_event(
            record,
            if is_enabled { "enable" } else { "disable" },
            Some(from),
            if is_enabled {
                "extension enabled"
            } else {
                "extension disabled"
            },
        );
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        self.status(source)
            .map(|view| json!({"ok": true, "extension": view}))
    }

    /// Remove an extension from the loaders, keeping one rollback point.
    pub fn uninstall(&self, source: &str) -> Result<Value, String> {
        validate_source(source)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get(source)
            .ok_or_else(|| format!("{source} is not managed by the lifecycle"))?
            .clone();
        if record.state == ExtensionState::Uninstalled {
            return Err(format!("{source} is already uninstalled"));
        }
        let target = self.extension_dir(source);
        if !target.is_dir() {
            return Err(format!("the directory of {source} is missing"));
        }
        std::fs::create_dir_all(&self.backups_dir).map_err(|error| error.to_string())?;
        if let Some(old) = record.backup.clone() {
            let _ = std::fs::remove_dir_all(self.backup_dir(&old));
        }
        let backup_name = format!("{source}-uninstalled-{}", Uuid::new_v4());
        std::fs::rename(&target, self.backup_dir(&backup_name))
            .map_err(|error| format!("could not move the extension aside: {error}"))?;

        let from = record.state;
        let mut next = record;
        next.state = ExtensionState::Uninstalled;
        next.backup = Some(backup_name);
        next.updated_at = now_ts();
        Self::push_event(
            &mut next,
            "uninstall",
            Some(from),
            "removed from the loaders",
        );
        authority.entries.insert(source.to_string(), next);
        if let Err(error) = self.write_authority(&authority) {
            return Err(format!(
                "the extension was removed but the uninstall could not be recorded: {error}"
            ));
        }
        self.status(source)
            .map(|view| json!({"ok": true, "extension": view}))
    }

    /// Bring back the one kept rollback point.
    pub fn rollback(&self, source: &str) -> Result<Value, String> {
        validate_source(source)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get(source)
            .ok_or_else(|| format!("{source} is not managed by the lifecycle"))?
            .clone();
        let backup_name = record
            .backup
            .clone()
            .ok_or_else(|| format!("{source} has no rollback point"))?;
        let backup_path = self.backup_dir(&backup_name);
        if !backup_path.is_dir() {
            return Err(format!("the rollback point of {source} is missing"));
        }
        let target = self.extension_dir(source);
        let from = record.state;
        let mut next = record;
        match from {
            ExtensionState::Installed | ExtensionState::Disabled => {
                if !target.is_dir() {
                    return Err(format!("the directory of {source} is missing"));
                }
                let swap = self
                    .staging_dir
                    .join(format!("rollback-{}", Uuid::new_v4()));
                std::fs::create_dir_all(&self.staging_dir).map_err(|error| error.to_string())?;
                std::fs::rename(&target, &swap).map_err(|error| {
                    format!("could not move the current version aside: {error}")
                })?;
                std::fs::rename(&backup_path, &target)
                    .map_err(|error| format!("could not restore the rollback point: {error}"))?;
                std::fs::rename(&swap, &backup_path)
                    .map_err(|error| format!("could not keep the replaced version: {error}"))?;
                next.state = if target.join(EXTENSION_DISABLED_MARKER).is_file() {
                    ExtensionState::Disabled
                } else {
                    ExtensionState::Installed
                };
            }
            ExtensionState::Uninstalled => {
                if target.exists() {
                    return Err(format!("{source} exists on disk again; resolve it first"));
                }
                std::fs::rename(&backup_path, &target)
                    .map_err(|error| format!("could not restore the extension: {error}"))?;
                next.state = ExtensionState::Installed;
                next.backup = None;
            }
        }
        if let Ok(abi) = self.inspect_installed(source) {
            next.abi = abi;
        }
        next.updated_at = now_ts();
        Self::push_event(
            &mut next,
            "rollback",
            Some(from),
            "restored the kept version",
        );
        authority.entries.insert(source.to_string(), next);
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        self.status(source)
            .map(|view| json!({"ok": true, "extension": view}))
    }

    /// Replace the extension's product configuration. Never holds credentials.
    pub fn configure(&self, source: &str, config: Value) -> Result<Value, String> {
        validate_source(source)?;
        if !config.is_object() {
            return Err("configuration must be a JSON object".to_string());
        }
        let encoded = serde_json::to_vec(&config).map_err(|error| error.to_string())?;
        if encoded.len() > MAX_CONFIG_BYTES {
            return Err(format!(
                "configuration is larger than {MAX_CONFIG_BYTES} bytes"
            ));
        }
        for key in config
            .as_object()
            .map(|object| object.keys())
            .into_iter()
            .flatten()
        {
            let lower = key.to_ascii_lowercase();
            if ["secret", "token", "password", "api_key", "apikey"]
                .iter()
                .any(|needle| lower.contains(needle))
            {
                return Err(format!(
                    "configuration key {key} looks like a credential; credentials belong to the credential boundary"
                ));
            }
        }
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get_mut(source)
            .ok_or_else(|| format!("{source} is not managed by the lifecycle"))?;
        if record.state == ExtensionState::Uninstalled {
            return Err(format!("{source} is uninstalled"));
        }
        record.config = config;
        record.updated_at = now_ts();
        Self::push_event(record, "configure", None, "configuration replaced");
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        self.status(source)
            .map(|view| json!({"ok": true, "extension": view}))
    }

    /// Validate a payload and return its declared ABI.
    fn inspect_payload(
        &self,
        payload: &Path,
        source: &str,
        policy: ExtensionInstallPolicy,
    ) -> Result<Option<u32>, String> {
        let inspection = inspect_payload_dir(payload, source)?;
        for worker in &inspection.workers {
            if worker.grants.exec && !policy.allow_exec {
                return Err(format!(
                    "worker {} asks for process execution, which this policy refuses",
                    worker.tool_name
                ));
            }
            if !worker.grants.network.is_empty() && !policy.allow_network {
                return Err(format!(
                    "worker {} asks for network access, which this policy refuses",
                    worker.tool_name
                ));
            }
            if !worker.grants.secrets.is_empty() && !policy.allow_secrets {
                return Err(format!(
                    "worker {} asks for secrets, which this policy refuses",
                    worker.tool_name
                ));
            }
            if worker.workspace_write && !policy.allow_workspace_write {
                return Err(format!(
                    "worker {} writes to the workspace, which this policy refuses",
                    worker.tool_name
                ));
            }
        }
        Ok(inspection.abi)
    }

    /// Re-read an installed extension to keep the recorded ABI current.
    fn inspect_installed(&self, source: &str) -> Result<Option<u32>, String> {
        inspect_payload_dir(&self.extension_dir(source), source).map(|inspection| inspection.abi)
    }
}

#[derive(Default)]
struct PayloadInspection {
    abi: Option<u32>,
    workers: Vec<crate::extension_manifest::CapabilityWorkerSummary>,
}

fn merge_abi(current: Option<u32>, next: Option<u32>) -> Result<Option<u32>, String> {
    match (current, next) {
        (Some(left), Some(right)) if left != right => Err(format!(
            "the manifests declare different Capability ABIs ({left} and {right})"
        )),
        (Some(left), _) => Ok(Some(left)),
        (None, right) => Ok(right),
    }
}

fn inspect_payload_dir(payload: &Path, source: &str) -> Result<PayloadInspection, String> {
    if !payload.is_dir() {
        return Err("the payload must be a directory".to_string());
    }
    let workers_path = payload.join(CAPABILITY_WORKER_MANIFEST_FILENAME);
    let catalog_path = payload.join(CONNECTOR_CATALOG_FILENAME);
    if !workers_path.is_file() && !catalog_path.is_file() {
        return Err("the payload has no extension manifest".to_string());
    }
    let mut inspection = PayloadInspection::default();
    if workers_path.is_file() {
        let text = std::fs::read_to_string(&workers_path).map_err(|error| error.to_string())?;
        let workers = inspect_capability_workers(&text)?;
        if workers.source != source {
            return Err(format!(
                "the capability manifest names '{}', not '{source}'",
                workers.source
            ));
        }
        inspection.abi = merge_abi(inspection.abi, workers.abi)?;
        inspection.workers = workers.workers;
    }
    if catalog_path.is_file() {
        let text = std::fs::read_to_string(&catalog_path).map_err(|error| error.to_string())?;
        let catalog = inspect_connector_catalog(&text)?;
        if catalog.source != source {
            return Err(format!(
                "the connector catalog names '{}', not '{source}'",
                catalog.source
            ));
        }
        inspection.abi = merge_abi(inspection.abi, catalog.abi)?;
    }
    Ok(inspection)
}

fn validate_source(source: &str) -> Result<(), String> {
    let is_valid = !source.is_empty()
        && source.len() <= 64
        && !source.starts_with('.')
        && source
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'));
    if is_valid {
        Ok(())
    } else {
        Err(format!("invalid extension source name: {source}"))
    }
}

/// Copy a payload into a fresh directory, refusing links, escapes and oversized trees.
fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    let root = std::fs::canonicalize(source)
        .map_err(|error| format!("could not resolve the payload: {error}"))?;
    if !root.is_dir() {
        return Err("the payload must be a directory".to_string());
    }
    std::fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    let mut files = 0_usize;
    let mut bytes = 0_u64;
    let mut stack = vec![(root.clone(), destination.to_path_buf())];
    while let Some((from_dir, to_dir)) = stack.pop() {
        let entries = std::fs::read_dir(&from_dir).map_err(|error| error.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|error| error.to_string())?;
            let name = entry.file_name();
            if name.to_str() == Some(EXTENSION_DISABLED_MARKER) {
                continue;
            }
            let from = entry.path();
            let to = to_dir.join(&name);
            let metadata = std::fs::symlink_metadata(&from).map_err(|error| error.to_string())?;
            if metadata.file_type().is_symlink() {
                return Err(format!(
                    "the payload contains a link, which is not copied: {}",
                    from.display()
                ));
            }
            if metadata.is_dir() {
                let resolved = std::fs::canonicalize(&from)
                    .map_err(|error| format!("could not resolve {}: {error}", from.display()))?;
                if !resolved.starts_with(&root) {
                    return Err(format!(
                        "the payload escapes its directory: {}",
                        from.display()
                    ));
                }
                std::fs::create_dir_all(&to).map_err(|error| error.to_string())?;
                stack.push((resolved, to));
            } else if metadata.is_file() {
                files += 1;
                bytes = bytes.saturating_add(metadata.len());
                if files > MAX_PAYLOAD_FILES {
                    return Err(format!(
                        "the payload has more than {MAX_PAYLOAD_FILES} files"
                    ));
                }
                if bytes > MAX_PAYLOAD_BYTES {
                    return Err(format!(
                        "the payload is larger than {MAX_PAYLOAD_BYTES} bytes"
                    ));
                }
                std::fs::copy(&from, &to).map_err(|error| error.to_string())?;
            } else {
                return Err(format!(
                    "the payload contains an unsupported entry: {}",
                    from.display()
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_worker_manifest(dir: &Path, source: &str, extra: Value) {
        std::fs::create_dir_all(dir).unwrap();
        let mut manifest = json!({
            "version": 2,
            "abi": crate::CAPABILITY_ABI_VERSION,
            "source": source,
            "workers": [{
                "capability_id": format!("{source}.tool"),
                "tool_name": format!("{source}_tool"),
                "description": "a test worker",
                "program": std::env::current_exe().unwrap().to_string_lossy(),
            }]
        });
        if let Some(object) = manifest.as_object_mut() {
            if let Some(extra) = extra.as_object() {
                for (key, value) in extra {
                    object.insert(key.clone(), value.clone());
                }
            }
        }
        std::fs::write(
            dir.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
    }

    fn payload(root: &Path, source: &str) -> PathBuf {
        let dir = root.join(format!("payload-{source}"));
        write_worker_manifest(&dir, source, json!({}));
        std::fs::write(dir.join("worker.exe"), b"binary").unwrap();
        dir
    }

    #[test]
    fn install_copies_the_payload_and_discovery_reports_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let payload = payload(temp.path(), "suite");
        store
            .install("suite", &payload, ExtensionInstallPolicy::default())
            .unwrap();
        assert!(temp
            .path()
            .join(EXTENSIONS_DIRNAME)
            .join("suite")
            .join("worker.exe")
            .is_file());
        let rows = store.discover().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["source"], "suite");
        assert_eq!(rows[0]["state"], "installed");
        assert_eq!(rows[0]["abi"], json!(crate::CAPABILITY_ABI_VERSION));
    }

    #[test]
    fn install_refuses_a_mismatched_source_or_missing_manifest() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let payload = payload(temp.path(), "actual");
        assert!(store
            .install("other", &payload, ExtensionInstallPolicy::default())
            .is_err());
        let empty = temp.path().join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert!(store
            .install("empty", &empty, ExtensionInstallPolicy::default())
            .is_err());
        assert!(store.discover().unwrap().is_empty());
    }

    #[test]
    fn the_install_policy_refuses_execution_and_network() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let dir = temp.path().join("payload-power");
        write_worker_manifest(
            &dir,
            "power",
            json!({"workers": [{
                "capability_id": "power.tool", "tool_name": "power_tool",
                "description": "a powerful worker",
                "program": std::env::current_exe().unwrap().to_string_lossy(),
                "grants": {"read_roots": [], "write_roots": [], "network": ["https://example.com"], "secrets": [], "exec": true}
            }]}),
        );
        let error = store
            .install("power", &dir, ExtensionInstallPolicy::default())
            .unwrap_err();
        assert!(error.contains("process execution"), "{error}");
        assert!(!temp.path().join(EXTENSIONS_DIRNAME).join("power").exists());
    }

    #[test]
    fn disabling_writes_the_marker_loaders_honour_and_enabling_removes_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let payload = payload(temp.path(), "suite");
        store
            .install("suite", &payload, ExtensionInstallPolicy::default())
            .unwrap();
        store.set_enabled("suite", false).unwrap();
        let marker = temp
            .path()
            .join(EXTENSIONS_DIRNAME)
            .join("suite")
            .join(EXTENSION_DISABLED_MARKER);
        assert!(marker.is_file());
        assert_eq!(store.status("suite").unwrap().unwrap()["state"], "disabled");
        store.set_enabled("suite", true).unwrap();
        assert!(!marker.exists());
        assert_eq!(
            store.status("suite").unwrap().unwrap()["state"],
            "installed"
        );
    }

    #[test]
    fn update_keeps_one_rollback_point_and_rollback_swaps_it_back() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let first = payload(temp.path(), "suite");
        store
            .install("suite", &first, ExtensionInstallPolicy::default())
            .unwrap();
        let installed = temp.path().join(EXTENSIONS_DIRNAME).join("suite");
        std::fs::write(installed.join("worker.exe"), b"old").unwrap();

        let second = temp.path().join("payload-suite-v2");
        write_worker_manifest(&second, "suite", json!({}));
        std::fs::write(second.join("worker.exe"), b"new").unwrap();
        store
            .update("suite", &second, ExtensionInstallPolicy::default())
            .unwrap();
        assert_eq!(std::fs::read(installed.join("worker.exe")).unwrap(), b"new");
        let status = store.status("suite").unwrap().unwrap();
        assert_eq!(status["generation"], json!(2));
        assert_eq!(status["has_backup"], json!(true));

        store.rollback("suite").unwrap();
        assert_eq!(std::fs::read(installed.join("worker.exe")).unwrap(), b"old");
        // The swapped-out version is kept as the new rollback point.
        let status = store.status("suite").unwrap().unwrap();
        assert_eq!(status["has_backup"], json!(true));
    }

    #[test]
    fn uninstall_removes_it_from_disk_and_rollback_restores_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let payload = payload(temp.path(), "suite");
        store
            .install("suite", &payload, ExtensionInstallPolicy::default())
            .unwrap();
        store.uninstall("suite").unwrap();
        assert!(!temp.path().join(EXTENSIONS_DIRNAME).join("suite").exists());
        assert_eq!(
            store.status("suite").unwrap().unwrap()["state"],
            "uninstalled"
        );
        store.rollback("suite").unwrap();
        assert!(temp.path().join(EXTENSIONS_DIRNAME).join("suite").is_dir());
        assert_eq!(
            store.status("suite").unwrap().unwrap()["state"],
            "installed"
        );
    }

    #[test]
    fn configuration_is_bounded_and_never_a_credential() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let payload = payload(temp.path(), "suite");
        store
            .install("suite", &payload, ExtensionInstallPolicy::default())
            .unwrap();
        store
            .configure("suite", json!({"theme": "compact"}))
            .unwrap();
        assert!(store
            .configure("suite", json!({"api_key": "sk-secret"}))
            .is_err());
        assert!(store.configure("suite", json!(["not", "object"])).is_err());
        assert!(store
            .configure("suite", json!({"blob": "x".repeat(MAX_CONFIG_BYTES)}))
            .is_err());
        assert!(!store
            .status("suite")
            .unwrap()
            .unwrap()
            .to_string()
            .contains("sk-secret"));
    }

    #[test]
    fn unmanaged_directories_are_reported_not_adopted() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let manual = temp.path().join(EXTENSIONS_DIRNAME).join("manual");
        write_worker_manifest(&manual, "manual", json!({}));
        let rows = store.discover().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["state"], "unmanaged");
        assert!(store.status("manual").unwrap().is_none());
    }

    #[test]
    fn a_corrupt_authority_fails_closed_and_is_not_overwritten() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join(EXTENSION_LIFECYCLE_FILENAME), b"{not-json").unwrap();
        assert!(ExtensionLifecycleStore::open(temp.path()).is_err());
        assert_eq!(
            std::fs::read(temp.path().join(EXTENSION_LIFECYCLE_FILENAME)).unwrap(),
            b"{not-json"
        );
    }

    #[test]
    fn a_linked_payload_entry_is_refused() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let payload = payload(temp.path(), "suite");
        let outside = temp.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("leak.txt"), b"secret").unwrap();
        let link = payload.join("linked");
        #[cfg(windows)]
        {
            if std::os::windows::fs::symlink_dir(&outside, &link).is_err() {
                return; // the environment may not allow creating links
            }
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        let error = store
            .install("suite", &payload, ExtensionInstallPolicy::default())
            .unwrap_err();
        assert!(error.contains("link"), "{error}");
        assert!(!temp.path().join(EXTENSIONS_DIRNAME).join("suite").exists());
    }

    // End-to-end acceptance of a native extension: install, load into a real
    // CapabilityHost, execute the registered runner, then update, roll back,
    // disable and uninstall. Only host sandbox dispatch is skipped: the
    // AppContainer backend is environment-limited here, while the runner that
    // executes is the one the installed manifest registered.
    #[test]
    fn an_extension_runs_end_to_end_and_follows_update_rollback_and_disable() {
        use crate::capability::{
            CapabilityControl, CapabilityExitState, CapabilityHost, CapabilityJob,
        };
        use crate::extension_manifest::load_worker_manifests;
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;

        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let installed = temp.path().join(EXTENSIONS_DIRNAME).join("acceptance");
        let workspace = temp.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();

        // The worker is data, not compiled code: PowerShell on Windows, sh elsewhere.
        // Both branches compile everywhere, so the Unix path carries no cfg-only syntax
        // risk; it is marked CI-only because this machine cannot run it.
        type WorkerCommand = (
            PathBuf,
            Vec<String>,
            &'static str,
            Box<dyn Fn(&str) -> String>,
        );
        let (program, prefix_args, script_name, script): WorkerCommand = if cfg!(windows) {
            (
                PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                    .join("System32")
                    .join("WindowsPowerShell")
                    .join("v1.0")
                    .join("powershell.exe"),
                [
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ]
                .iter()
                .map(|arg| arg.to_string())
                .collect(),
                "worker.ps1",
                Box::new(|version: &str| {
                    r#"$job = [Console]::In.ReadLine() | ConvertFrom-Json
$result = [ordered]@{
  abi_version = $job.abi_version
  job_id = $job.job_id
  state = "completed"
  result = [ordered]@{ echo = $job.arguments.message; version = "VERSION" }
  output = $null
  artifacts = @()
  diagnostics = $null
  finished_at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
}
$result | ConvertTo-Json -Compress -Depth 8
"#
                    .replace("VERSION", version)
                }),
            )
        } else {
            (
                PathBuf::from("/bin/sh"),
                Vec::new(),
                "worker.sh",
                Box::new(move |version: &str| {
                    format!(
                        r#"IFS= read -r job
msg=$(printf '%s' "$job" | sed -n 's/.*"message":"\([^"]*\)".*/\1/p')
printf '{{"abi_version":{abi},"job_id":"job-acceptance","state":"completed","result":{{"echo":"%s","version":"{version}"}},"output":null,"artifacts":[],"diagnostics":null,"finished_at":0}}\n' "$msg"
"#,
                        abi = crate::CAPABILITY_ABI_VERSION,
                        version = version
                    )
                }),
            )
        };
        let script_path = installed.join(script_name);

        let write_payload = |source: &str, description: &str, version: &str| {
            let dir = temp.path().join(format!("payload-{source}-{version}"));
            std::fs::create_dir_all(&dir).unwrap();
            let manifest = json!({
                "version": 2,
                "abi": crate::CAPABILITY_ABI_VERSION,
                "source": source,
                "workers": [{
                    "capability_id": format!("{source}.echo"),
                    "tool_name": format!("{source}_echo"),
                    "description": description,
                    "parameters": {"type": "object", "properties": {"message": {"type": "string"}}},
                    "grants": {"read_roots": [], "write_roots": [], "network": [], "secrets": [], "exec": true},
                    "program": program.to_string_lossy(),
                    "arguments": prefix_args
                        .iter()
                        .cloned()
                        .chain(std::iter::once(script_path.to_string_lossy().to_string()))
                        .collect::<Vec<_>>(),
                }],
            });
            std::fs::write(
                dir.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
                serde_json::to_vec_pretty(&manifest).unwrap(),
            )
            .unwrap();
            std::fs::write(dir.join(script_name), script(version)).unwrap();
            dir
        };

        let run = |message: &str| {
            let host = CapabilityHost::new();
            let report = load_worker_manifests(&host, temp.path());
            assert!(report.errors.is_empty(), "{:?}", report.errors);
            let registration = host.registration("acceptance_echo")?;
            let mut job = CapabilityJob::new(
                "acceptance.echo",
                "job-acceptance",
                json!({"message": message}),
            );
            job.workspace = Some(workspace.to_string_lossy().to_string());
            job.timeout_secs = 15;
            let control =
                CapabilityControl::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
            Some((
                registration.description.clone(),
                registration.runner.run(&job, &control),
            ))
        };

        let policy = ExtensionInstallPolicy {
            allow_exec: true,
            ..Default::default()
        };
        store
            .install(
                "acceptance",
                &write_payload("acceptance", "acceptance worker v1", "v1"),
                policy,
            )
            .unwrap();
        let (description, result) = run("one").expect("installed and enabled");
        assert_eq!(description, "acceptance worker v1");
        assert_eq!(
            result.state,
            CapabilityExitState::Completed,
            "diagnostics: {:?}, output: {:?}",
            result.diagnostics,
            result.output
        );
        let output = result.result.unwrap();
        assert_eq!(output["echo"], "one");
        assert_eq!(output["version"], "v1");

        store.set_enabled("acceptance", false).unwrap();
        assert!(run("hidden").is_none());

        store.set_enabled("acceptance", true).unwrap();
        store
            .update(
                "acceptance",
                &write_payload("acceptance", "acceptance worker v2", "v2"),
                policy,
            )
            .unwrap();
        let (description, result) = run("two").unwrap();
        assert_eq!(description, "acceptance worker v2");
        assert_eq!(result.result.unwrap()["version"], "v2");

        store.rollback("acceptance").unwrap();
        let (description, result) = run("three").unwrap();
        assert_eq!(description, "acceptance worker v1");
        assert_eq!(result.result.unwrap()["version"], "v1");

        store.uninstall("acceptance").unwrap();
        assert!(!installed.exists());
        assert!(run("gone").is_none());

        // Fault isolation: a broken extension on disk must not block a good one.
        let broken = temp.path().join(EXTENSIONS_DIRNAME).join("broken");
        std::fs::create_dir_all(&broken).unwrap();
        std::fs::write(
            broken.join(CAPABILITY_WORKER_MANIFEST_FILENAME),
            serde_json::to_vec_pretty(&json!({
                "version": 2,
                "abi": crate::CAPABILITY_ABI_VERSION + 1,
                "source": "broken",
                "workers": [],
            }))
            .unwrap(),
        )
        .unwrap();
        store
            .install(
                "acceptance",
                &write_payload("acceptance", "acceptance worker v1", "v1"),
                policy,
            )
            .unwrap();
        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, temp.path());
        assert_eq!(report.registered, 1, "{:?}", report.errors);
        assert_eq!(report.errors.len(), 1, "{:?}", report.errors);
        assert!(host.registration("acceptance_echo").is_some());

        // Two good extensions both register: discovery is per extension, not first-wins.
        store
            .install(
                "second",
                &write_payload("second", "second worker", "v1"),
                policy,
            )
            .unwrap();
        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, temp.path());
        assert_eq!(report.registered, 2, "{:?}", report.errors);
        assert!(host.registration("acceptance_echo").is_some());
        assert!(host.registration("second_echo").is_some());
    }

    #[test]
    fn the_install_policy_refuses_secrets_and_workspace_writes() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let secrets = temp.path().join("payload-secrets");
        write_worker_manifest(
            &secrets,
            "secrets",
            json!({"workers": [{
                "capability_id": "secrets.tool",
                "tool_name": "secrets_tool",
                "description": "reads a credential",
                "program": std::env::current_exe().unwrap().to_string_lossy(),
                "grants": {"read_roots": [], "write_roots": [], "network": [], "secrets": ["KEY"], "exec": false},
            }]}),
        );
        let strict = ExtensionInstallPolicy {
            allow_secrets: false,
            allow_workspace_write: false,
            ..Default::default()
        };
        let error = store.install("secrets", &secrets, strict).unwrap_err();
        assert!(error.contains("secrets"), "{error}");
        assert!(!temp
            .path()
            .join(EXTENSIONS_DIRNAME)
            .join("secrets")
            .exists());

        let writes = temp.path().join("payload-writes");
        write_worker_manifest(
            &writes,
            "writes",
            json!({"workers": [{
                "capability_id": "writes.tool",
                "tool_name": "writes_tool",
                "description": "writes to the workspace",
                "program": std::env::current_exe().unwrap().to_string_lossy(),
                "grants": {"read_roots": [], "write_roots": [], "network": [], "secrets": [], "exec": false},
                "workspace_write": true,
            }]}),
        );
        let error = store.install("writes", &writes, strict).unwrap_err();
        assert!(error.contains("workspace"), "{error}");
        assert!(!temp.path().join(EXTENSIONS_DIRNAME).join("writes").exists());
    }

    #[test]
    fn update_refuses_a_payload_the_policy_forbids_and_keeps_the_current_one() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let first = payload(temp.path(), "suite");
        store
            .install("suite", &first, ExtensionInstallPolicy::default())
            .unwrap();

        let power = temp.path().join("payload-power");
        write_worker_manifest(
            &power,
            "suite",
            json!({"workers": [{
                "capability_id": "suite.tool",
                "tool_name": "suite_tool",
                "description": "a powerful worker",
                "program": std::env::current_exe().unwrap().to_string_lossy(),
                "grants": {"read_roots": [], "write_roots": [], "network": [], "secrets": [], "exec": true},
            }]}),
        );
        let error = store
            .update("suite", &power, ExtensionInstallPolicy::default())
            .unwrap_err();
        assert!(error.contains("process execution"), "{error}");

        // The refused payload left the installed one untouched.
        let manifest = std::fs::read_to_string(
            temp.path()
                .join(EXTENSIONS_DIRNAME)
                .join("suite")
                .join(CAPABILITY_WORKER_MANIFEST_FILENAME),
        )
        .unwrap();
        assert!(manifest.contains("a test worker"));
    }

    #[test]
    fn installing_the_same_source_twice_points_at_update() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let first = payload(temp.path(), "suite");
        store
            .install("suite", &first, ExtensionInstallPolicy::default())
            .unwrap();
        let second = payload(temp.path(), "suite");
        let error = store
            .install("suite", &second, ExtensionInstallPolicy::default())
            .unwrap_err();
        assert!(error.contains("already installed"), "{error}");
        assert!(error.contains("update"), "{error}");
        assert_eq!(store.discover().unwrap().len(), 1);
    }

    #[test]
    fn installed_ui_extensions_reach_discovery_only_while_enabled() {
        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let dir = temp.path().join("payload-painted");
        write_worker_manifest(
            &dir,
            "painted",
            json!({"ui": [{"slot": "settings_section", "title": "Panel", "content": "hello"}]}),
        );
        store
            .install("painted", &dir, ExtensionInstallPolicy::default())
            .unwrap();
        let rows = store.discover().unwrap();
        assert_eq!(rows[0]["ui"].as_array().unwrap().len(), 1);

        store.set_enabled("painted", false).unwrap();
        let rows = store.discover().unwrap();
        assert_eq!(rows[0]["ui"].as_array().unwrap().len(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn a_hook_is_discovered_executed_and_dropped_with_its_extension() {
        use crate::capability::{CapabilityControl, CapabilityHost, CapabilityJob};
        use crate::extension_manifest::load_worker_manifests;
        use crate::runtime::ToolExecutor;
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;

        let temp = tempfile::tempdir().unwrap();
        let store = ExtensionLifecycleStore::open(temp.path()).unwrap();
        let marker = temp.path().join("hook-ran.txt");
        let powershell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        let script = format!(
            "Set-Content -LiteralPath '{}' -Value ran -NoNewline",
            marker.display()
        );
        let payload = temp.path().join("payload-hub");
        write_worker_manifest(
            &payload,
            "hub",
            json!({
                "workers": [],
                "hooks": [{
                    "event": "turn_end",
                    "program": powershell.to_string_lossy(),
                    "arguments": ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
                }],
            }),
        );
        let policy = ExtensionInstallPolicy {
            allow_exec: true,
            ..Default::default()
        };
        store.install("hub", &payload, policy).unwrap();

        let host = CapabilityHost::new();
        let report = load_worker_manifests(&host, temp.path());
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(
            host.hook_tools("turn_end"),
            vec!["hook__turn_end__hub".to_string()]
        );

        let registration = host.registration("hook__turn_end__hub").unwrap();
        let mut job = CapabilityJob::new("hook.turn_end", "job-hook", json!({}));
        job.workspace = Some(temp.path().to_string_lossy().to_string());
        job.timeout_secs = 15;
        let control = CapabilityControl::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
        registration.runner.run(&job, &control);
        assert!(marker.is_file(), "the hook did not run");

        store.set_enabled("hub", false).unwrap();
        let host = CapabilityHost::new();
        load_worker_manifests(&host, temp.path());
        assert!(host.hook_tools("turn_end").is_empty());

        store.uninstall("hub").unwrap();
        assert!(!temp.path().join(EXTENSIONS_DIRNAME).join("hub").exists());
    }
}
