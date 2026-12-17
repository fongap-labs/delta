//! Desktop commands for the experience promotion lifecycle.
//!
//! The authority and its policy live in the Rust core; these commands only
//! carry a decision or a candidate.

use delta_core::memory_promotion::{
    MemoryPromotionStore, PromotionAction, PromotionAuthorization, PromotionCandidate,
    PromotionEvidence, PromotionKind,
};
use serde_json::{json, Value};
use tauri::State;

use crate::runtime_ipc::RuntimeRegistry;

fn now_ts() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(0.0)
}

fn store(state: &RuntimeRegistry) -> Result<MemoryPromotionStore, String> {
    MemoryPromotionStore::open(state.state_dir()).map_err(|error| error.to_string())
}

fn authorized(action: PromotionAction) -> PromotionAuthorization {
    PromotionAuthorization {
        actor: "user".to_string(),
        action,
        reason: "decided in settings".to_string(),
        at: now_ts(),
    }
}

fn outcome(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) => value,
        Err(error) => json!({"ok": false, "error": error}),
    }
}

#[tauri::command]
pub fn promotion_list(state: State<'_, RuntimeRegistry>) -> Value {
    match store(&state).and_then(|store| store.list()) {
        Ok(entries) => json!({"ok": true, "entries": entries}),
        Err(error) => json!({"ok": false, "error": error}),
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn promotion_propose(
    state: State<'_, RuntimeRegistry>,
    kind: String,
    title: String,
    content: String,
    source_runs: Vec<String>,
    successful_runs: u32,
    failed_runs: u32,
    validated_artifacts: u32,
) -> Value {
    let kind = match kind.as_str() {
        "workflow" => PromotionKind::Workflow,
        "skill" => PromotionKind::Skill,
        _ => PromotionKind::Method,
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let candidate = PromotionCandidate {
        id: format!("promo-{nanos:x}"),
        kind,
        title,
        content,
        source_runs,
        evidence: PromotionEvidence {
            successful_runs,
            failed_runs,
            validated_artifacts,
        },
        requested_permissions: Vec::new(),
        proposed_at: now_ts(),
    };
    outcome(store(&state).and_then(|store| store.propose(candidate)))
}

#[tauri::command]
pub fn promotion_evaluate(state: State<'_, RuntimeRegistry>, id: String) -> Value {
    outcome(store(&state).and_then(|store| store.evaluate(&id)))
}

#[tauri::command]
pub fn promotion_promote(state: State<'_, RuntimeRegistry>, id: String) -> Value {
    outcome(
        store(&state)
            .and_then(|store| store.promote(&id, &authorized(PromotionAction::Promote))),
    )
}

#[tauri::command]
pub fn promotion_reject(state: State<'_, RuntimeRegistry>, id: String) -> Value {
    outcome(
        store(&state)
            .and_then(|store| store.reject(&id, &authorized(PromotionAction::Reject))),
    )
}

#[tauri::command]
pub fn promotion_rollback(state: State<'_, RuntimeRegistry>, id: String) -> Value {
    outcome(
        store(&state)
            .and_then(|store| store.rollback(&id, &authorized(PromotionAction::Rollback))),
    )
}
