//! Configuration authority for external agent adapters.
//!
//! Delta keeps one durable registry of the agent commands a user has added:
//! which program runs, its arguments, the non-secret environment it needs, and
//! whether it is enabled. This is a *configuration* authority, not a permission:
//! an enabled adapter still runs under the Runtime's workspace, approval and
//! egress rules, and its child environment is cleared.
//!
//! Policy is checked before anything is stored:
//! - the program must be an absolute path to an existing file;
//! - argument and environment sizes are bounded;
//! - credential-looking environment keys are refused (credentials belong to
//!   the credential boundary);
//! - a new entry starts disabled, so adding it never starts it.
//!
//! One rollback point is kept per adapter: registering a new command replaces
//! the previous one, and [`AgentConfigStore::rollback`] swaps them back.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use std::sync::Arc;

use crate::acp_adapter::AcpAgentAdapter;
use crate::agent_adapter::{
    AgentAdapter, AgentAdapterRegistry, AgentDescriptor, AgentProtocol, ProcessAgentAdapter,
    ProcessCommand,
};
use crate::durability::atomic_write_private;
use crate::ShadowReadError;

pub const AGENT_CONFIG_FILENAME: &str = "agent-config.json";
pub const AGENT_CONFIG_VERSION: u32 = 1;
const MAX_ARGS: usize = 64;
const MAX_ARG_CHARS: usize = 4_096;
const MAX_ENV: usize = 32;
const MAX_ENV_VALUE_CHARS: usize = 8_192;
const MAX_HISTORY: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentConfigState {
    Enabled,
    Disabled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AgentBackup {
    descriptor: AgentDescriptor,
    command: ProcessCommand,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AgentConfigRecord {
    descriptor: AgentDescriptor,
    command: ProcessCommand,
    state: AgentConfigState,
    generation: u64,
    #[serde(default)]
    backup: Option<AgentBackup>,
    updated_at: f64,
    #[serde(default)]
    history: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AgentConfigAuthority {
    #[serde(default = "current_version")]
    version: u32,
    #[serde(default)]
    entries: BTreeMap<String, AgentConfigRecord>,
}

fn current_version() -> u32 {
    AGENT_CONFIG_VERSION
}

impl Default for AgentConfigAuthority {
    fn default() -> Self {
        Self {
            version: AGENT_CONFIG_VERSION,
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

fn validate_id(id: &str) -> Result<(), String> {
    let is_valid = !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('.')
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'));
    if is_valid {
        Ok(())
    } else {
        Err(format!("invalid adapter id: {id}"))
    }
}

fn is_valid_key(key: &str) -> bool {
    let mut chars = key.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic() || first == '_')
        && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

/// Check one adapter configuration without touching disk.
pub fn validate_agent_config(
    id: &str,
    descriptor: &AgentDescriptor,
    command: &ProcessCommand,
) -> Result<(), String> {
    validate_id(id)?;
    if descriptor.id != id {
        return Err(format!(
            "the descriptor id '{}' does not match the registered id '{id}'",
            descriptor.id
        ));
    }
    if descriptor.title.trim().is_empty() {
        return Err("the adapter title is required".to_string());
    }
    if !command.program.is_absolute() {
        return Err("the agent program must be an absolute path".to_string());
    }
    let metadata = std::fs::metadata(&command.program)
        .map_err(|error| format!("the agent program is not reachable: {error}"))?;
    if !metadata.is_file() {
        return Err("the agent program must be a file".to_string());
    }
    if command.args.len() > MAX_ARGS {
        return Err(format!("at most {MAX_ARGS} arguments are allowed"));
    }
    if command
        .args
        .iter()
        .any(|arg| arg.chars().count() > MAX_ARG_CHARS)
    {
        return Err(format!(
            "an argument is longer than {MAX_ARG_CHARS} characters"
        ));
    }
    if command.env.len() > MAX_ENV {
        return Err(format!("at most {MAX_ENV} environment entries are allowed"));
    }
    for (key, value) in &command.env {
        if !is_valid_key(key) {
            return Err(format!("invalid environment key: {key}"));
        }
        let lower = key.to_ascii_lowercase();
        if [
            "secret",
            "token",
            "password",
            "api_key",
            "apikey",
            "credential",
        ]
        .iter()
        .any(|needle| lower.contains(needle))
        {
            return Err(format!(
                "environment key {key} looks like a credential; credentials belong to the credential boundary"
            ));
        }
        if value.chars().count() > MAX_ENV_VALUE_CHARS {
            return Err(format!(
                "environment value for {key} is longer than {MAX_ENV_VALUE_CHARS} characters"
            ));
        }
    }
    Ok(())
}

/// Which adapter implementation drives this descriptor: ACP when the agent
/// declares it, the JSON-lines process adapter otherwise.
pub fn adapter_kind(descriptor: &AgentDescriptor) -> &'static str {
    if descriptor.protocols.contains(&AgentProtocol::Acp) {
        "acp"
    } else {
        "process"
    }
}

fn adapter_for(descriptor: &AgentDescriptor, command: &ProcessCommand) -> Arc<dyn AgentAdapter> {
    if adapter_kind(descriptor) == "acp" {
        Arc::new(AcpAgentAdapter::new(descriptor.clone(), command.clone()))
    } else {
        Arc::new(ProcessAgentAdapter::new(
            descriptor.clone(),
            command.clone(),
        ))
    }
}

/// The sole authority for external agent configuration.
pub struct AgentConfigStore {
    path: std::path::PathBuf,
}

impl AgentConfigStore {
    pub fn open(state_dir: impl AsRef<Path>) -> Result<Self, ShadowReadError> {
        std::fs::create_dir_all(state_dir.as_ref())?;
        let store = Self {
            path: state_dir.as_ref().join(AGENT_CONFIG_FILENAME),
        };
        store.read_authority()?;
        Ok(store)
    }

    fn read_authority(&self) -> Result<AgentConfigAuthority, ShadowReadError> {
        if !self.path.exists() {
            return Ok(AgentConfigAuthority::default());
        }
        let text = std::fs::read_to_string(&self.path)?;
        let authority: AgentConfigAuthority = serde_json::from_str(&text)?;
        if authority.version != AGENT_CONFIG_VERSION {
            return Err(ShadowReadError::Parse(format!(
                "unsupported agent configuration version: {}",
                authority.version
            )));
        }
        Ok(authority)
    }

    fn write_authority(&self, authority: &AgentConfigAuthority) -> Result<(), ShadowReadError> {
        let bytes = serde_json::to_vec_pretty(authority)?;
        atomic_write_private(&self.path, &bytes)?;
        Ok(())
    }

    fn view(id: &str, record: &AgentConfigRecord) -> Value {
        json!({
            "id": id,
            "descriptor": record.descriptor,
            "command": {
                "program": record.command.program,
                "args": record.command.args,
                // Values stay in the authority; the UI only needs to know what is set.
                "env_keys": record.command.env.keys().collect::<Vec<_>>(),
                "event_stream": record.command.event_stream,
            },
            "state": record.state,
            "generation": record.generation,
            "has_backup": record.backup.is_some(),
            "updated_at": record.updated_at,
            "history": record.history,
        })
    }

    fn push_event(record: &mut AgentConfigRecord, action: &str) {
        record.history.push(json!({
            "action": action,
            "at": now_ts(),
            "state": record.state,
            "generation": record.generation,
        }));
        if record.history.len() > MAX_HISTORY {
            let excess = record.history.len() - MAX_HISTORY;
            record.history.drain(..excess);
        }
    }

    /// Add or replace an adapter. A new one starts disabled; an update keeps the
    /// previous command as the rollback point.
    pub fn register(
        &self,
        descriptor: AgentDescriptor,
        command: ProcessCommand,
    ) -> Result<Value, String> {
        let id = descriptor.id.clone();
        validate_agent_config(&id, &descriptor, &command)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let previous = authority.entries.get(&id).cloned();
        let generation = previous.as_ref().map_or(1, |record| record.generation + 1);
        let backup = previous.as_ref().map(|record| AgentBackup {
            descriptor: record.descriptor.clone(),
            command: record.command.clone(),
        });
        let history = previous
            .as_ref()
            .map(|record| record.history.clone())
            .unwrap_or_default();
        let mut record = AgentConfigRecord {
            descriptor,
            command,
            state: AgentConfigState::Disabled,
            generation,
            backup,
            updated_at: now_ts(),
            history,
        };
        Self::push_event(&mut record, "register");
        authority.entries.insert(id.clone(), record);
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "adapter": self.get(&id)?.unwrap_or(Value::Null)}))
    }

    pub fn set_enabled(&self, id: &str, is_enabled: bool) -> Result<Value, String> {
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("unknown adapter: {id}"))?;
        record.state = if is_enabled {
            AgentConfigState::Enabled
        } else {
            AgentConfigState::Disabled
        };
        record.updated_at = now_ts();
        Self::push_event(record, if is_enabled { "enable" } else { "disable" });
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "adapter": self.get(id)?.unwrap_or(Value::Null)}))
    }

    /// Swap the current command with the kept rollback point.
    pub fn rollback(&self, id: &str) -> Result<Value, String> {
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("unknown adapter: {id}"))?;
        let backup = record
            .backup
            .clone()
            .ok_or_else(|| format!("adapter {id} has no rollback point"))?;
        let current = AgentBackup {
            descriptor: record.descriptor.clone(),
            command: record.command.clone(),
        };
        record.descriptor = backup.descriptor;
        record.command = backup.command;
        record.backup = Some(current);
        // The restored command is not trusted to run until the user enables it again.
        record.state = AgentConfigState::Disabled;
        record.updated_at = now_ts();
        Self::push_event(record, "rollback");
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "adapter": self.get(id)?.unwrap_or(Value::Null)}))
    }

    pub fn list(&self) -> Result<Vec<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        Ok(authority
            .entries
            .iter()
            .map(|(id, record)| Self::view(id, record))
            .collect())
    }

    pub fn get(&self, id: &str) -> Result<Option<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        Ok(authority
            .entries
            .get(id)
            .map(|record| Self::view(id, record)))
    }

    /// Build the adapter of an enabled entry.
    pub fn build_adapter(&self, id: &str) -> Result<Arc<dyn AgentAdapter>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get(id)
            .ok_or_else(|| format!("unknown adapter: {id}"))?;
        if record.state != AgentConfigState::Enabled {
            return Err(format!("adapter {id} is disabled"));
        }
        Ok(adapter_for(&record.descriptor, &record.command))
    }

    /// Populate a registry with every enabled adapter and return how many were added.
    pub fn register_enabled(&self, registry: &mut AgentAdapterRegistry) -> Result<usize, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        let mut count = 0;
        for (id, record) in &authority.entries {
            if record.state != AgentConfigState::Enabled {
                continue;
            }
            registry
                .register(adapter_for(&record.descriptor, &record.command))
                .map_err(|error| format!("{id}: {error}"))?;
            count += 1;
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_adapter::{AgentAdapterRegistry, EventStream};
    use serde_json::json;

    fn descriptor(id: &str) -> AgentDescriptor {
        AgentDescriptor {
            id: id.to_string(),
            title: id.to_string(),
            version: "0.1.0".to_string(),
            protocols: Vec::new(),
            capabilities: Default::default(),
        }
    }

    fn command() -> ProcessCommand {
        ProcessCommand {
            program: std::env::current_exe().unwrap(),
            args: vec!["--version".to_string()],
            env: BTreeMap::from([("DELTA_MOCK_MODE".to_string(), "run".to_string())]),
            event_stream: EventStream::Stderr,
        }
    }

    fn store() -> (tempfile::TempDir, AgentConfigStore) {
        let temp = tempfile::tempdir().unwrap();
        let store = AgentConfigStore::open(temp.path()).unwrap();
        (temp, store)
    }

    #[test]
    fn a_registered_adapter_is_listed_and_starts_disabled() {
        let (_temp, store) = store();
        store.register(descriptor("codex"), command()).unwrap();
        let rows = store.list().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "codex");
        assert_eq!(rows[0]["state"], "disabled");
        assert_eq!(rows[0]["command"]["env_keys"], json!(["DELTA_MOCK_MODE"]));
        assert!(store.build_adapter("codex").is_err());
    }

    #[test]
    fn enabling_makes_the_adapter_buildable_and_registrable() {
        let (_temp, store) = store();
        store.register(descriptor("codex"), command()).unwrap();
        store.set_enabled("codex", true).unwrap();
        assert!(store.build_adapter("codex").is_ok());
        let mut registry = AgentAdapterRegistry::default();
        assert_eq!(store.register_enabled(&mut registry).unwrap(), 1);
        assert_eq!(registry.discover()[0].id, "codex");
        store.set_enabled("codex", false).unwrap();
        let mut registry = AgentAdapterRegistry::default();
        assert_eq!(store.register_enabled(&mut registry).unwrap(), 0);
    }

    #[test]
    fn an_acp_descriptor_selects_and_registers_the_acp_adapter() {
        let mut acp = descriptor("zed-agent");
        acp.protocols = vec![AgentProtocol::Acp];
        assert_eq!(adapter_kind(&acp), "acp");
        assert_eq!(adapter_kind(&descriptor("codex")), "process");

        let (_temp, store) = store();
        store.register(acp, command()).unwrap();
        store.set_enabled("zed-agent", true).unwrap();
        let mut registry = AgentAdapterRegistry::default();
        assert_eq!(store.register_enabled(&mut registry).unwrap(), 1);
        assert_eq!(registry.discover()[0].id, "zed-agent");
    }

    #[test]
    fn an_update_keeps_one_rollback_point_and_rollback_disables_it() {
        let (_temp, store) = store();
        store.register(descriptor("codex"), command()).unwrap();
        store.set_enabled("codex", true).unwrap();
        let mut updated = command();
        updated.args = vec!["--new".to_string()];
        store.register(descriptor("codex"), updated).unwrap();
        assert_eq!(
            store.get("codex").unwrap().unwrap()["command"]["args"],
            json!(["--new"])
        );
        assert_eq!(store.get("codex").unwrap().unwrap()["state"], "disabled");

        store.rollback("codex").unwrap();
        assert_eq!(
            store.get("codex").unwrap().unwrap()["command"]["args"],
            json!(["--version"])
        );
        // Both the restored and the discarded command stay reachable.
        assert_eq!(store.get("codex").unwrap().unwrap()["has_backup"], true);
        assert_eq!(store.get("codex").unwrap().unwrap()["state"], "disabled");
    }

    #[test]
    fn rollback_without_a_point_is_refused() {
        let (_temp, store) = store();
        store.register(descriptor("codex"), command()).unwrap();
        assert!(store.rollback("codex").is_err());
        assert!(store.rollback("missing").is_err());
    }

    #[test]
    fn a_relative_or_missing_program_is_refused() {
        let (_temp, store) = store();
        let mut relative = command();
        relative.program = std::path::PathBuf::from("codex.exe");
        assert!(store.register(descriptor("a"), relative).is_err());

        let mut missing = command();
        missing.program = std::env::temp_dir().join("delta-definitely-missing-agent.exe");
        assert!(store.register(descriptor("b"), missing).is_err());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn credential_looking_environment_is_refused() {
        let (_temp, store) = store();
        let mut keyed = command();
        keyed
            .env
            .insert("OPENAI_API_KEY".to_string(), "sk-test".to_string());
        let error = store.register(descriptor("a"), keyed).unwrap_err();
        assert!(error.contains("credential"), "{error}");
        let mut bad_name = command();
        bad_name.env.insert("BAD-KEY".to_string(), "x".to_string());
        assert!(store.register(descriptor("b"), bad_name).is_err());
    }

    #[test]
    fn oversized_arguments_and_environment_are_refused() {
        let (_temp, store) = store();
        let mut many_args = command();
        many_args.args = (0..MAX_ARGS + 1).map(|index| index.to_string()).collect();
        assert!(store.register(descriptor("a"), many_args).is_err());

        let mut long_env = command();
        long_env
            .env
            .insert("LONG".to_string(), "x".repeat(MAX_ENV_VALUE_CHARS + 1));
        assert!(store.register(descriptor("b"), long_env).is_err());
    }

    #[test]
    fn the_descriptor_id_must_match_the_record() {
        let (_temp, store) = store();
        assert!(store.register(descriptor("a"), command()).is_ok());
        let error = validate_agent_config("a", &descriptor("b"), &command()).unwrap_err();
        assert!(error.contains("does not match"), "{error}");
    }

    #[test]
    fn the_authority_survives_a_reopen_and_a_corrupt_file_fails_closed() {
        let temp = tempfile::tempdir().unwrap();
        {
            let store = AgentConfigStore::open(temp.path()).unwrap();
            store.register(descriptor("codex"), command()).unwrap();
            store.set_enabled("codex", true).unwrap();
        }
        let reopened = AgentConfigStore::open(temp.path()).unwrap();
        assert_eq!(reopened.list().unwrap().len(), 1);
        assert!(reopened.build_adapter("codex").is_ok());

        std::fs::write(temp.path().join(AGENT_CONFIG_FILENAME), b"{not-json").unwrap();
        assert!(AgentConfigStore::open(temp.path()).is_err());
        assert_eq!(
            std::fs::read(temp.path().join(AGENT_CONFIG_FILENAME)).unwrap(),
            b"{not-json"
        );
    }
}
