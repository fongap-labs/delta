//! Promotion of experience into reusable methods, workflows and skills.
//!
//! This is the experience half of Delta's memory, kept as its own authority: the
//! flat memory store holds facts, this store holds *methods* distilled from runs.
//! The lifecycle is deliberately narrow:
//!
//! ```text
//! propose -> evaluate -> (promote | reject) -> rollback
//! ```
//!
//! - A candidate starts inert. Nothing from a run becomes reusable by itself.
//! - Evaluation is deterministic and explainable; it never calls a model.
//! - Promotion, rejection and rollback each require an explicit user
//!   authorization. A promotion can never carry permissions: it may propose a
//!   method, but only Delta's policy and approval plane can widen access.
//! - Versions are per title, so a rolled-back method stays in the history and a
//!   later promotion of the same title is auditable as a new version.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::durability::atomic_write_private;
use crate::ShadowReadError;

/// Version of the on-disk authority document.
pub const PROMOTION_AUTHORITY_VERSION: u32 = 1;
/// Longest reusable method text.
pub const MAX_PROMOTION_CONTENT_CHARS: usize = 4_000;
/// Most source runs one candidate may cite.
pub const MAX_PROMOTION_SOURCES: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromotionKind {
    /// A reusable way of doing one thing.
    Method,
    /// An ordered way of doing several things.
    Workflow,
    /// A method packaged for the skill system.
    Skill,
}

/// What the runs showed. These are facts the caller collected, not a score.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromotionEvidence {
    #[serde(default)]
    pub successful_runs: u32,
    #[serde(default)]
    pub failed_runs: u32,
    #[serde(default)]
    pub validated_artifacts: u32,
}

/// A method proposed for reuse, before any evaluation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromotionCandidate {
    pub id: String,
    pub kind: PromotionKind,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub source_runs: Vec<String>,
    #[serde(default)]
    pub evidence: PromotionEvidence,
    /// Permissions the method would like. Any entry makes it ineligible.
    #[serde(default)]
    pub requested_permissions: Vec<String>,
    pub proposed_at: f64,
}

/// The deterministic verdict over one candidate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromotionEvaluation {
    pub eligible: bool,
    /// 0-100, only for ranking eligible candidates.
    pub score: u32,
    pub reasons: Vec<String>,
}

/// Judge a candidate without side effects.
pub fn evaluate_candidate(candidate: &PromotionCandidate) -> PromotionEvaluation {
    let mut reasons = Vec::new();
    if candidate.id.trim().is_empty() {
        reasons.push("id is required".to_string());
    }
    if candidate.title.trim().is_empty() {
        reasons.push("title is required".to_string());
    } else if candidate.title.chars().count() > 200 {
        reasons.push("title is too long".to_string());
    }
    let content_chars = candidate.content.chars().count();
    if candidate.content.trim().is_empty() {
        reasons.push("content is required".to_string());
    } else if content_chars > MAX_PROMOTION_CONTENT_CHARS {
        reasons.push(format!(
            "content is longer than {MAX_PROMOTION_CONTENT_CHARS} characters"
        ));
    }
    if candidate.source_runs.is_empty() {
        reasons.push("at least one source run is required".to_string());
    }
    if candidate.source_runs.len() > MAX_PROMOTION_SOURCES {
        reasons.push(format!(
            "at most {MAX_PROMOTION_SOURCES} source runs may be cited"
        ));
    }
    let mut seen = std::collections::BTreeSet::new();
    for run in &candidate.source_runs {
        if run.trim().is_empty() {
            reasons.push("a source run id is empty".to_string());
        }
        if !seen.insert(run) {
            reasons.push(format!("source run {run} is cited twice"));
        }
    }
    if !candidate.requested_permissions.is_empty() {
        reasons.push(
            "a promotion may not request permissions; access changes go through policy".to_string(),
        );
    }
    let evidence = candidate.evidence;
    if evidence.successful_runs == 0 {
        reasons.push("no successful run backs it".to_string());
    }
    if evidence.validated_artifacts == 0 && evidence.successful_runs < 2 {
        reasons.push("needs a validated artifact or two successful runs".to_string());
    }
    if evidence.failed_runs > evidence.successful_runs {
        reasons.push("failures outweigh successes".to_string());
    }

    let raw = evidence
        .successful_runs
        .saturating_mul(20)
        .saturating_add(evidence.validated_artifacts.saturating_mul(10))
        .saturating_sub(evidence.failed_runs.saturating_mul(15));
    PromotionEvaluation {
        eligible: reasons.is_empty(),
        score: raw.min(100),
        reasons,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromotionState {
    /// Proposed, not evaluated yet.
    Candidate,
    /// Evaluated, waiting for a decision.
    Evaluated,
    /// Active and reusable.
    Promoted,
    /// Refused by the user.
    Rejected,
    /// Withdrawn after use.
    RolledBack,
}

impl PromotionState {
    fn is_terminal(self) -> bool {
        matches!(self, PromotionState::Rejected | PromotionState::RolledBack)
    }
}

/// The user decision that a lifecycle change requires.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromotionAction {
    Promote,
    Reject,
    Rollback,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromotionAuthorization {
    /// Who decided; an empty actor is refused.
    pub actor: String,
    pub action: PromotionAction,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct PromotionEvent {
    action: PromotionAction,
    actor: String,
    reason: String,
    at: f64,
    from: PromotionState,
    to: PromotionState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct PromotionRecord {
    candidate: PromotionCandidate,
    #[serde(default)]
    evaluation: Option<PromotionEvaluation>,
    state: PromotionState,
    /// Per-title version assigned on promotion; 0 before that.
    #[serde(default)]
    version: u32,
    #[serde(default)]
    history: Vec<PromotionEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PromotionAuthority {
    #[serde(default = "current_version")]
    version: u32,
    #[serde(default)]
    entries: BTreeMap<String, PromotionRecord>,
}

fn current_version() -> u32 {
    PROMOTION_AUTHORITY_VERSION
}

impl Default for PromotionAuthority {
    fn default() -> Self {
        Self {
            version: PROMOTION_AUTHORITY_VERSION,
            entries: BTreeMap::new(),
        }
    }
}

/// The sole authority for experience promotions.
pub struct MemoryPromotionStore {
    path: PathBuf,
}

impl MemoryPromotionStore {
    pub fn open(state_dir: impl AsRef<Path>) -> Result<Self, ShadowReadError> {
        std::fs::create_dir_all(state_dir.as_ref())?;
        let store = Self {
            path: state_dir.as_ref().join("memory-promotions.json"),
        };
        store.read_authority()?;
        Ok(store)
    }

    fn read_authority(&self) -> Result<PromotionAuthority, ShadowReadError> {
        if !self.path.exists() {
            return Ok(PromotionAuthority::default());
        }
        let text = std::fs::read_to_string(&self.path)?;
        let authority: PromotionAuthority = serde_json::from_str(&text)?;
        if authority.version != PROMOTION_AUTHORITY_VERSION {
            return Err(ShadowReadError::Parse(format!(
                "unsupported memory promotion authority version: {}",
                authority.version
            )));
        }
        Ok(authority)
    }

    fn write_authority(&self, authority: &PromotionAuthority) -> Result<(), ShadowReadError> {
        let bytes = serde_json::to_vec_pretty(authority)?;
        atomic_write_private(&self.path, &bytes)?;
        Ok(())
    }

    fn view(record: &PromotionRecord) -> Value {
        json!({
            "id": record.candidate.id,
            "kind": record.candidate.kind,
            "title": record.candidate.title,
            "content": record.candidate.content,
            "source_runs": record.candidate.source_runs,
            "requested_permissions": record.candidate.requested_permissions,
            "state": record.state,
            "version": record.version,
            "evaluation": record.evaluation,
            "history": record.history,
        })
    }

    /// Store a candidate. Identical content waiting for a decision is refused.
    pub fn propose(&self, candidate: PromotionCandidate) -> Result<Value, String> {
        if candidate.id.trim().is_empty() {
            return Err("candidate id is required".to_string());
        }
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        if authority.entries.contains_key(&candidate.id) {
            return Err(format!("candidate {} already exists", candidate.id));
        }
        let is_duplicate = authority.entries.values().any(|record| {
            !record.state.is_terminal()
                && record.candidate.title == candidate.title
                && record.candidate.content == candidate.content
        });
        if is_duplicate {
            return Err("an identical candidate is already waiting for a decision".to_string());
        }
        authority.entries.insert(
            candidate.id.clone(),
            PromotionRecord {
                candidate,
                evaluation: None,
                state: PromotionState::Candidate,
                version: 0,
                history: Vec::new(),
            },
        );
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true}))
    }

    /// Evaluate one candidate and record the verdict.
    pub fn evaluate(&self, id: &str) -> Result<Value, String> {
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("unknown candidate: {id}"))?;
        if record.state != PromotionState::Candidate && record.state != PromotionState::Evaluated {
            return Err(format!(
                "candidate {id} is already {}",
                state_name(record.state)
            ));
        }
        let evaluation = evaluate_candidate(&record.candidate);
        record.evaluation = Some(evaluation.clone());
        record.state = PromotionState::Evaluated;
        let view = Self::view(record);
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "evaluation": evaluation, "entry": view}))
    }

    fn authorize(
        authorization: &PromotionAuthorization,
        expected: PromotionAction,
    ) -> Result<(), String> {
        if authorization.actor.trim().is_empty() {
            return Err("an authorization needs an actor".to_string());
        }
        if authorization.action != expected {
            return Err(format!(
                "this change needs a {:?} authorization, not {:?}",
                expected, authorization.action
            ));
        }
        Ok(())
    }

    fn transition(
        record: &mut PromotionRecord,
        to: PromotionState,
        authorization: &PromotionAuthorization,
    ) {
        record.history.push(PromotionEvent {
            action: authorization.action,
            actor: authorization.actor.clone(),
            reason: authorization.reason.clone(),
            at: authorization.at,
            from: record.state,
            to,
        });
        record.state = to;
    }

    /// Activate an evaluated, eligible candidate. Never grants permissions.
    pub fn promote(
        &self,
        id: &str,
        authorization: &PromotionAuthorization,
    ) -> Result<Value, String> {
        Self::authorize(authorization, PromotionAction::Promote)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let version = {
            let record = authority
                .entries
                .get(id)
                .ok_or_else(|| format!("unknown candidate: {id}"))?;
            if record.state != PromotionState::Evaluated {
                return Err(format!(
                    "candidate {id} must be evaluated before promotion (is {})",
                    state_name(record.state)
                ));
            }
            let evaluation = record
                .evaluation
                .as_ref()
                .ok_or_else(|| format!("candidate {id} has no evaluation"))?;
            if !evaluation.eligible {
                return Err(format!(
                    "candidate {id} is not eligible: {}",
                    evaluation.reasons.join("; ")
                ));
            }
            let title = &record.candidate.title;
            1 + authority
                .entries
                .values()
                .filter(|other| other.candidate.title == *title)
                .map(|other| other.version)
                .max()
                .unwrap_or(0)
        };
        let record = authority.entries.get_mut(id).expect("checked above");
        record.version = version;
        Self::transition(record, PromotionState::Promoted, authorization);
        let view = Self::view(record);
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "entry": view}))
    }

    /// Refuse a candidate that has not been promoted.
    pub fn reject(
        &self,
        id: &str,
        authorization: &PromotionAuthorization,
    ) -> Result<Value, String> {
        Self::authorize(authorization, PromotionAction::Reject)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("unknown candidate: {id}"))?;
        if record.state != PromotionState::Candidate && record.state != PromotionState::Evaluated {
            return Err(format!(
                "candidate {id} is already {}",
                state_name(record.state)
            ));
        }
        Self::transition(record, PromotionState::Rejected, authorization);
        let view = Self::view(record);
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "entry": view}))
    }

    /// Withdraw a promoted method. Its history and version stay on disk.
    pub fn rollback(
        &self,
        id: &str,
        authorization: &PromotionAuthorization,
    ) -> Result<Value, String> {
        Self::authorize(authorization, PromotionAction::Rollback)?;
        let mut authority = self.read_authority().map_err(|error| error.to_string())?;
        let record = authority
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("unknown candidate: {id}"))?;
        if record.state != PromotionState::Promoted {
            return Err(format!(
                "only a promoted method can be rolled back (candidate {id} is {})",
                state_name(record.state)
            ));
        }
        Self::transition(record, PromotionState::RolledBack, authorization);
        let view = Self::view(record);
        self.write_authority(&authority)
            .map_err(|error| error.to_string())?;
        Ok(json!({"ok": true, "entry": view}))
    }

    /// Every active method, newest version first, for context retrieval.
    pub fn active(&self) -> Result<Vec<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        let mut records: Vec<&PromotionRecord> = authority
            .entries
            .values()
            .filter(|record| record.state == PromotionState::Promoted)
            .collect();
        records.sort_by(|left, right| {
            right
                .version
                .cmp(&left.version)
                .then_with(|| left.candidate.title.cmp(&right.candidate.title))
        });
        Ok(records.iter().map(|record| Self::view(record)).collect())
    }

    /// Every record, including terminal ones, in id order.
    pub fn list(&self) -> Result<Vec<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        Ok(authority
            .entries
            .values()
            .map(Self::view)
            .collect::<Vec<_>>())
    }

    /// One record by id.
    pub fn get(&self, id: &str) -> Result<Option<Value>, String> {
        let authority = self.read_authority().map_err(|error| error.to_string())?;
        Ok(authority.entries.get(id).map(Self::view))
    }
}

fn state_name(state: PromotionState) -> &'static str {
    match state {
        PromotionState::Candidate => "candidate",
        PromotionState::Evaluated => "evaluated",
        PromotionState::Promoted => "promoted",
        PromotionState::Rejected => "rejected",
        PromotionState::RolledBack => "rolled_back",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(id: &str, title: &str) -> PromotionCandidate {
        PromotionCandidate {
            id: id.to_string(),
            kind: PromotionKind::Method,
            title: title.to_string(),
            content: format!("how to do {title}"),
            source_runs: vec!["run-1".to_string(), "run-2".to_string()],
            evidence: PromotionEvidence {
                successful_runs: 2,
                failed_runs: 0,
                validated_artifacts: 1,
            },
            requested_permissions: Vec::new(),
            proposed_at: 1_800_000_000.0,
        }
    }

    fn auth(action: PromotionAction) -> PromotionAuthorization {
        PromotionAuthorization {
            actor: "user".to_string(),
            action,
            reason: "reviewed".to_string(),
            at: 1_800_000_100.0,
        }
    }

    fn evaluated(store: &MemoryPromotionStore, candidate: PromotionCandidate) {
        let id = candidate.id.clone();
        store.propose(candidate).unwrap();
        store.evaluate(&id).unwrap();
    }

    #[test]
    fn a_candidate_is_inert_until_it_is_promoted() {
        let temp = tempfile::tempdir().unwrap();
        let store = MemoryPromotionStore::open(temp.path()).unwrap();
        store.propose(candidate("c1", "Weekly report")).unwrap();
        assert!(store.active().unwrap().is_empty());
        assert_eq!(store.get("c1").unwrap().unwrap()["state"], "candidate");
    }

    #[test]
    fn evaluation_explains_every_problem() {
        let mut bad = candidate("c1", "");
        bad.content = String::new();
        bad.source_runs.clear();
        bad.requested_permissions = vec!["filesystem.write".to_string()];
        bad.evidence = PromotionEvidence::default();
        let evaluation = evaluate_candidate(&bad);
        assert!(!evaluation.eligible);
        let reasons = evaluation.reasons.join("\n");
        for expected in [
            "title is required",
            "content is required",
            "at least one source run",
            "may not request permissions",
            "no successful run",
        ] {
            assert!(reasons.contains(expected), "{expected} not in {reasons}");
        }
    }

    #[test]
    fn a_weak_candidate_needs_a_validated_artifact_or_two_runs() {
        let mut weak = candidate("c1", "One-off");
        weak.evidence = PromotionEvidence {
            successful_runs: 1,
            failed_runs: 0,
            validated_artifacts: 0,
        };
        assert!(!evaluate_candidate(&weak).eligible);
        weak.evidence.validated_artifacts = 1;
        assert!(evaluate_candidate(&weak).eligible);
    }

    #[test]
    fn promotion_refuses_an_unevaluated_or_ineligible_candidate() {
        let temp = tempfile::tempdir().unwrap();
        let store = MemoryPromotionStore::open(temp.path()).unwrap();
        store.propose(candidate("c1", "Draft")).unwrap();
        assert!(store
            .promote("c1", &auth(PromotionAction::Promote))
            .is_err());

        let mut weak = candidate("c2", "Weak");
        weak.evidence = PromotionEvidence {
            successful_runs: 1,
            failed_runs: 3,
            validated_artifacts: 0,
        };
        store.propose(weak).unwrap();
        store.evaluate("c2").unwrap();
        let error = store
            .promote("c2", &auth(PromotionAction::Promote))
            .unwrap_err();
        assert!(error.contains("not eligible"), "{error}");
    }

    #[test]
    fn promotion_needs_matching_user_authorization() {
        let temp = tempfile::tempdir().unwrap();
        let store = MemoryPromotionStore::open(temp.path()).unwrap();
        evaluated(&store, candidate("c1", "Report"));
        let wrong_action = auth(PromotionAction::Reject);
        assert!(store.promote("c1", &wrong_action).is_err());
        let mut no_actor = auth(PromotionAction::Promote);
        no_actor.actor = "  ".to_string();
        assert!(store.promote("c1", &no_actor).is_err());
        assert!(store.active().unwrap().is_empty());
        store
            .promote("c1", &auth(PromotionAction::Promote))
            .unwrap();
        assert_eq!(store.active().unwrap().len(), 1);
    }

    #[test]
    fn versions_are_per_title_and_rollback_keeps_the_history() {
        let temp = tempfile::tempdir().unwrap();
        let store = MemoryPromotionStore::open(temp.path()).unwrap();
        evaluated(&store, candidate("c1", "Report"));
        store
            .promote("c1", &auth(PromotionAction::Promote))
            .unwrap();
        let mut second = candidate("c2", "Report");
        second.content = "a better way to report".to_string();
        evaluated(&store, second);
        let promoted = store
            .promote("c2", &auth(PromotionAction::Promote))
            .unwrap();
        assert_eq!(promoted["entry"]["version"], 2);
        assert_eq!(store.active().unwrap().len(), 2);

        store
            .rollback("c2", &auth(PromotionAction::Rollback))
            .unwrap();
        let active = store.active().unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0]["id"], "c1");
        let history = store.get("c2").unwrap().unwrap();
        assert_eq!(history["state"], "rolled_back");
        assert_eq!(history["history"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn only_promoted_methods_roll_back_and_only_open_candidates_reject() {
        let temp = tempfile::tempdir().unwrap();
        let store = MemoryPromotionStore::open(temp.path()).unwrap();
        evaluated(&store, candidate("c1", "Report"));
        assert!(store
            .rollback("c1", &auth(PromotionAction::Rollback))
            .is_err());
        store.reject("c1", &auth(PromotionAction::Reject)).unwrap();
        assert!(store.reject("c1", &auth(PromotionAction::Reject)).is_err());
        assert!(store
            .promote("c1", &auth(PromotionAction::Promote))
            .is_err());
        assert!(store.active().unwrap().is_empty());
    }

    #[test]
    fn identical_open_candidates_are_refused_but_a_terminal_one_can_return() {
        let temp = tempfile::tempdir().unwrap();
        let store = MemoryPromotionStore::open(temp.path()).unwrap();
        store.propose(candidate("c1", "Report")).unwrap();
        let mut duplicate = candidate("c2", "Report");
        duplicate.content = candidate("c1", "Report").content;
        assert!(store.propose(duplicate).is_err());

        store.reject("c1", &auth(PromotionAction::Reject)).unwrap();
        store.propose(candidate("c2", "Report")).unwrap();
        assert_eq!(store.list().unwrap().len(), 2);
    }

    #[test]
    fn the_authority_survives_a_reopen_and_a_corrupt_file_fails_closed() {
        let temp = tempfile::tempdir().unwrap();
        {
            let store = MemoryPromotionStore::open(temp.path()).unwrap();
            evaluated(&store, candidate("c1", "Report"));
            store
                .promote("c1", &auth(PromotionAction::Promote))
                .unwrap();
        }
        let reopened = MemoryPromotionStore::open(temp.path()).unwrap();
        assert_eq!(reopened.active().unwrap().len(), 1);

        std::fs::write(temp.path().join("memory-promotions.json"), b"{not-json").unwrap();
        assert!(MemoryPromotionStore::open(temp.path()).is_err());
        assert_eq!(
            std::fs::read(temp.path().join("memory-promotions.json")).unwrap(),
            b"{not-json"
        );
    }
}
