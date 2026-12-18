//! Desktop commands for the native extension lifecycle.
//!
//! The lifecycle authority lives in the Rust core; these commands are a thin
//! transport. They never copy files or validate manifests themselves.

use std::path::PathBuf;

use delta_core::extension_lifecycle::{ExtensionInstallPolicy, ExtensionLifecycleStore};
use serde_json::{json, Value};
use tauri::State;

use crate::runtime_ipc::RuntimeRegistry;

fn lifecycle<F>(state: &RuntimeRegistry, action: F) -> Value
where
    F: FnOnce(&ExtensionLifecycleStore) -> Result<Value, String>,
{
    let result = state.extensions().and_then(|store| action(&store));
    match result {
        Ok(value) => value,
        Err(error) => json!({"ok": false, "error": error}),
    }
}

#[tauri::command]
pub fn extensions_list(state: State<'_, RuntimeRegistry>) -> Value {
    lifecycle(&state, |store| {
        store
            .discover()
            .map(|extensions| json!({"ok": true, "extensions": extensions}))
    })
}

#[tauri::command]
pub fn extensions_set_enabled(
    state: State<'_, RuntimeRegistry>,
    source: String,
    is_enabled: bool,
) -> Value {
    lifecycle(&state, |store| store.set_enabled(&source, is_enabled))
}

#[tauri::command]
pub fn extensions_uninstall(state: State<'_, RuntimeRegistry>, source: String) -> Value {
    lifecycle(&state, |store| store.uninstall(&source))
}

#[tauri::command]
pub fn extensions_rollback(state: State<'_, RuntimeRegistry>, source: String) -> Value {
    lifecycle(&state, |store| store.rollback(&source))
}

#[tauri::command]
pub fn extensions_install(
    state: State<'_, RuntimeRegistry>,
    source: String,
    payload: String,
) -> Value {
    lifecycle(&state, |store| {
        store.install(
            &source,
            &PathBuf::from(payload),
            ExtensionInstallPolicy::default(),
        )
    })
}

#[tauri::command]
pub fn extensions_update(
    state: State<'_, RuntimeRegistry>,
    source: String,
    payload: String,
) -> Value {
    lifecycle(&state, |store| {
        store.update(
            &source,
            &PathBuf::from(payload),
            ExtensionInstallPolicy::default(),
        )
    })
}

#[tauri::command]
pub fn extensions_configure(
    state: State<'_, RuntimeRegistry>,
    source: String,
    config: Value,
) -> Value {
    lifecycle(&state, |store| store.configure(&source, config))
}
