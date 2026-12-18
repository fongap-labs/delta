//! Desktop commands for external agent configuration.
//!
//! The configuration authority lives in the Rust core; these commands only
//! transport values. They never start an agent or grant it permissions.

use std::collections::BTreeMap;

use delta_core::agent_adapter::{
    AgentCapabilities, AgentDescriptor, AgentProtocol, EventStream, ProcessCommand,
};
use delta_core::agent_config::AgentConfigStore;
use serde_json::{json, Value};
use tauri::State;

use crate::runtime_ipc::RuntimeRegistry;

fn config<F>(state: &RuntimeRegistry, action: F) -> Value
where
    F: FnOnce(&AgentConfigStore) -> Result<Value, String>,
{
    let result = AgentConfigStore::open(state.state_dir())
        .map_err(|error| error.to_string())
        .and_then(|store| action(&store));
    match result {
        Ok(value) => value,
        Err(error) => json!({"ok": false, "error": error}),
    }
}

#[tauri::command]
pub fn agents_list(state: State<'_, RuntimeRegistry>) -> Value {
    config(&state, |store| {
        store
            .list()
            .map(|agents| json!({"ok": true, "agents": agents}))
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn agents_register(
    state: State<'_, RuntimeRegistry>,
    id: String,
    title: String,
    program: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    capabilities: AgentCapabilities,
    event_stream: Option<String>,
) -> Value {
    let descriptor = AgentDescriptor {
        id: id.clone(),
        title,
        version: "external".to_string(),
        protocols: vec![AgentProtocol::Cli],
        capabilities,
    };
    let command = ProcessCommand {
        program: program.into(),
        args,
        env,
        event_stream: if event_stream.as_deref() == Some("stderr") {
            EventStream::Stderr
        } else {
            EventStream::Stdout
        },
    };
    config(&state, |store| store.register(descriptor, command))
}

#[tauri::command]
pub fn agents_set_enabled(
    state: State<'_, RuntimeRegistry>,
    id: String,
    is_enabled: bool,
) -> Value {
    config(&state, |store| store.set_enabled(&id, is_enabled))
}

#[tauri::command]
pub fn agents_rollback(state: State<'_, RuntimeRegistry>, id: String) -> Value {
    config(&state, |store| store.rollback(&id))
}
