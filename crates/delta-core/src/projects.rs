//! Project grouping authority.
//!
//! A project is a named group of sessions. It changes nothing about a session's
//! folder, approvals or history; the store is the durable answer to "which
//! project is this session filed under". It used to live in the WebView's
//! localStorage, which made the UI the authority for user-visible data; it now
//! lives here like every other durable product state.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::durability::atomic_write;
use crate::ShadowReadError;

pub const PROJECTS_FILENAME: &str = "projects.json";
pub const PROJECTS_VERSION: u32 = 1;

const MAX_PROJECTS: usize = 500;
const MAX_NAME_CHARS: usize = 120;
const MAX_ASSIGNMENTS: usize = 10_000;
/// Standing project instructions ride every prompt of the project's sessions.
const MAX_INSTRUCTIONS_CHARS: usize = 8_000;
const MAX_PROJECT_FILES: usize = 100;
const MAX_FILE_CHARS: usize = 400;

/// A project file is a relative path inside the workspace: no absolute paths,
/// no `..`, no drive prefix.
fn valid_project_file(path: &str) -> bool {
    let path = Path::new(path.trim());
    !path.as_os_str().is_empty()
        && !path.is_absolute()
        && !path.components().any(|part| {
            matches!(
                part,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        })
}

fn sanitized_files(files: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    files
        .iter()
        .map(|file| file.trim().to_string())
        .filter(|file| {
            valid_project_file(file)
                && file.chars().count() <= MAX_FILE_CHARS
                && seen.insert(file.clone())
        })
        .take(MAX_PROJECT_FILES)
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
    /// Standing instructions added to the system prompt of the project's sessions.
    #[serde(default)]
    pub instructions: String,
    /// Workspace-relative files that belong to the project.
    #[serde(default)]
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Authority {
    #[serde(default = "current_version")]
    version: u32,
    #[serde(default)]
    projects: Vec<Project>,
    #[serde(default)]
    assign: BTreeMap<String, String>,
}

fn current_version() -> u32 {
    PROJECTS_VERSION
}

impl Default for Authority {
    fn default() -> Self {
        Self {
            version: PROJECTS_VERSION,
            projects: Vec::new(),
            assign: BTreeMap::new(),
        }
    }
}

/// One process-wide authority for the project grouping file.
pub struct ProjectStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl ProjectStore {
    pub fn open(state_dir: impl AsRef<Path>) -> Result<Self, ShadowReadError> {
        std::fs::create_dir_all(state_dir.as_ref())?;
        Ok(Self {
            path: state_dir.as_ref().join(PROJECTS_FILENAME),
            lock: Mutex::new(()),
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, ()>, String> {
        self.lock
            .lock()
            .map_err(|_| "the project store lock is poisoned".to_string())
    }

    fn read(&self) -> Result<Authority, String> {
        if !self.path.exists() {
            return Ok(Authority::default());
        }
        let text = std::fs::read_to_string(&self.path).map_err(|error| error.to_string())?;
        let mut authority: Authority =
            serde_json::from_str(&text).map_err(|error| error.to_string())?;
        if authority.version != PROJECTS_VERSION {
            return Err(format!(
                "unsupported project store version: {}",
                authority.version
            ));
        }
        // Same sanitizing as the former front-end parser: keep only usable
        // projects and assignments that point at one of them.
        let mut seen = BTreeSet::new();
        authority.projects.retain(|project| {
            let usable = !project.id.is_empty()
                && !project.name.trim().is_empty()
                && seen.insert(project.id.clone());
            usable
        });
        authority.projects.truncate(MAX_PROJECTS);
        for project in &mut authority.projects {
            project.files = sanitized_files(&project.files);
            if project.instructions.chars().count() > MAX_INSTRUCTIONS_CHARS {
                project.instructions = project
                    .instructions
                    .chars()
                    .take(MAX_INSTRUCTIONS_CHARS)
                    .collect();
            }
        }
        let ids: BTreeSet<&String> = authority
            .projects
            .iter()
            .map(|project| &project.id)
            .collect();
        authority
            .assign
            .retain(|session, project| !session.is_empty() && ids.contains(project));
        Ok(authority)
    }

    fn write(&self, authority: &Authority) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(authority).map_err(|error| error.to_string())?;
        atomic_write(&self.path, &bytes).map_err(|error| error.to_string())
    }

    fn view(authority: &Authority) -> Value {
        json!({"projects": &authority.projects, "assign": &authority.assign})
    }

    pub fn list(&self) -> Result<Value, String> {
        let _guard = self.lock()?;
        Ok(Self::view(&self.read()?))
    }

    pub fn create(&self, name: &str) -> Result<Value, String> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err("a project name is required".to_string());
        }
        if clean.chars().count() > MAX_NAME_CHARS {
            return Err(format!(
                "a project name is limited to {MAX_NAME_CHARS} characters"
            ));
        }
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        if authority.projects.len() >= MAX_PROJECTS {
            return Err(format!("at most {MAX_PROJECTS} projects are supported"));
        }
        let id = format!("p_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        authority.projects.push(Project {
            id: id.clone(),
            name: clean.to_string(),
            collapsed: false,
            instructions: String::new(),
            files: Vec::new(),
        });
        self.write(&authority)?;
        let mut view = Self::view(&authority);
        view["id"] = json!(id);
        Ok(view)
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<Value, String> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err("a project name is required".to_string());
        }
        if clean.chars().count() > MAX_NAME_CHARS {
            return Err(format!(
                "a project name is limited to {MAX_NAME_CHARS} characters"
            ));
        }
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        let project = authority
            .projects
            .iter_mut()
            .find(|project| project.id == id)
            .ok_or_else(|| format!("unknown project: {id}"))?;
        project.name = clean.to_string();
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }

    pub fn remove(&self, id: &str) -> Result<Value, String> {
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        if !authority.projects.iter().any(|project| project.id == id) {
            return Err(format!("unknown project: {id}"));
        }
        authority.projects.retain(|project| project.id != id);
        authority.assign.retain(|_, project| project != id);
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }

    pub fn toggle(&self, id: &str) -> Result<Value, String> {
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        let project = authority
            .projects
            .iter_mut()
            .find(|project| project.id == id)
            .ok_or_else(|| format!("unknown project: {id}"))?;
        project.collapsed = !project.collapsed;
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }

    /// Replace a project's standing instructions (an empty string clears them).
    pub fn set_instructions(&self, id: &str, instructions: &str) -> Result<Value, String> {
        let clean = instructions.trim();
        if clean.chars().count() > MAX_INSTRUCTIONS_CHARS {
            return Err(format!(
                "project instructions are limited to {MAX_INSTRUCTIONS_CHARS} characters"
            ));
        }
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        let project = authority
            .projects
            .iter_mut()
            .find(|project| project.id == id)
            .ok_or_else(|| format!("unknown project: {id}"))?;
        project.instructions = clean.to_string();
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }

    /// Add one workspace-relative file to a project.
    pub fn add_file(&self, id: &str, path: &str) -> Result<Value, String> {
        let clean = path.trim();
        if !valid_project_file(clean) {
            return Err("a project file is a relative path inside the workspace".to_string());
        }
        if clean.chars().count() > MAX_FILE_CHARS {
            return Err(format!(
                "a project file path is limited to {MAX_FILE_CHARS} characters"
            ));
        }
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        let project = authority
            .projects
            .iter_mut()
            .find(|project| project.id == id)
            .ok_or_else(|| format!("unknown project: {id}"))?;
        if !project.files.iter().any(|file| file == clean) {
            if project.files.len() >= MAX_PROJECT_FILES {
                return Err(format!(
                    "at most {MAX_PROJECT_FILES} files per project are supported"
                ));
            }
            project.files.push(clean.to_string());
        }
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }

    /// Remove one file from a project.
    pub fn remove_file(&self, id: &str, path: &str) -> Result<Value, String> {
        let clean = path.trim();
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        let project = authority
            .projects
            .iter_mut()
            .find(|project| project.id == id)
            .ok_or_else(|| format!("unknown project: {id}"))?;
        project.files.retain(|file| file != clean);
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }

    /// The project a session is filed under, with its standing instructions.
    pub fn project_for_session(&self, session_id: &str) -> Result<Option<Project>, String> {
        let _guard = self.lock()?;
        let authority = self.read()?;
        let Some(project_id) = authority.assign.get(session_id) else {
            return Ok(None);
        };
        Ok(authority
            .projects
            .iter()
            .find(|project| &project.id == project_id)
            .cloned())
    }

    /// File one session under a project, or ungroup it with `None`.
    pub fn assign(&self, session_id: &str, project_id: Option<&str>) -> Result<Value, String> {
        if session_id.trim().is_empty() {
            return Err("a session id is required".to_string());
        }
        let _guard = self.lock()?;
        let mut authority = self.read()?;
        match project_id {
            Some(project_id) => {
                if !authority
                    .projects
                    .iter()
                    .any(|project| project.id == project_id)
                {
                    return Err(format!("unknown project: {project_id}"));
                }
                if authority.assign.len() >= MAX_ASSIGNMENTS
                    && !authority.assign.contains_key(session_id)
                {
                    return Err(format!("at most {MAX_ASSIGNMENTS} sessions can be filed"));
                }
                authority
                    .assign
                    .insert(session_id.to_string(), project_id.to_string());
            }
            None => {
                authority.assign.remove(session_id);
            }
        }
        self.write(&authority)?;
        Ok(Self::view(&authority))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, ProjectStore) {
        let temp = tempfile::tempdir().unwrap();
        let store = ProjectStore::open(temp.path()).unwrap();
        (temp, store)
    }

    #[test]
    fn a_project_round_trips_and_persists_across_a_reopen() {
        let temp = tempfile::tempdir().unwrap();
        {
            let store = ProjectStore::open(temp.path()).unwrap();
            let created = store.create("  Research  ").unwrap();
            let id = created["id"].as_str().unwrap().to_string();
            assert_eq!(created["projects"][0]["name"], "Research");
            store.rename(&id, "Deep research").unwrap();
            store.toggle(&id).unwrap();
            store.assign("session-1", Some(&id)).unwrap();
        }
        let reopened = ProjectStore::open(temp.path()).unwrap();
        let listed = reopened.list().unwrap();
        assert_eq!(listed["projects"][0]["name"], "Deep research");
        assert_eq!(listed["projects"][0]["collapsed"], true);
        assert_eq!(listed["assign"]["session-1"], listed["projects"][0]["id"]);
    }

    #[test]
    fn project_instructions_persist_and_follow_the_session() {
        let temp = tempfile::tempdir().unwrap();
        {
            let store = ProjectStore::open(temp.path()).unwrap();
            let id = store.create("Work").unwrap()["id"]
                .as_str()
                .unwrap()
                .to_string();
            store
                .set_instructions(&id, "  Always answer in Chinese.  ")
                .unwrap();
            store.assign("session-1", Some(&id)).unwrap();
            store.add_file(&id, " docs/brief.md ").unwrap();
            store.add_file(&id, "docs/brief.md").unwrap();
            assert!(store.add_file(&id, "../escape.md").is_err());
            assert!(store.add_file(&id, "/absolute.md").is_err());
            #[cfg(windows)]
            assert!(store.add_file(&id, "C:/x.md").is_err());
            let too_long = "x".repeat(MAX_INSTRUCTIONS_CHARS + 1);
            assert!(store.set_instructions(&id, &too_long).is_err());
            assert!(store.set_instructions("missing", "x").is_err());
        }
        let reopened = ProjectStore::open(temp.path()).unwrap();
        let project = reopened.project_for_session("session-1").unwrap().unwrap();
        assert_eq!(project.instructions, "Always answer in Chinese.");
        assert_eq!(project.files, vec!["docs/brief.md"]);
        assert!(reopened.project_for_session("other").unwrap().is_none());
        reopened.remove_file(&project.id, "docs/brief.md").unwrap();
        assert!(reopened
            .project_for_session("session-1")
            .unwrap()
            .unwrap()
            .files
            .is_empty());
    }

    #[test]
    fn removing_a_project_ungroups_its_sessions() {
        let (_temp, store) = store();
        let id = store.create("Work").unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        store.assign("s1", Some(&id)).unwrap();
        let view = store.remove(&id).unwrap();
        assert_eq!(view["projects"], json!([]));
        assert_eq!(view["assign"], json!({}));
    }

    #[test]
    fn assignments_require_an_existing_project_and_can_be_cleared() {
        let (_temp, store) = store();
        assert!(store.assign("s1", Some("missing")).is_err());
        let id = store.create("Work").unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        store.assign("s1", Some(&id)).unwrap();
        let view = store.assign("s1", None).unwrap();
        assert_eq!(view["assign"], json!({}));
    }

    #[test]
    fn empty_names_and_unknown_ids_are_refused() {
        let (_temp, store) = store();
        assert!(store.create("   ").is_err());
        assert!(store.rename("missing", "x").is_err());
        assert!(store.toggle("missing").is_err());
        assert!(store.remove("missing").is_err());
    }

    #[test]
    fn a_stored_file_is_sanitized_and_an_unknown_version_fails_closed() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join(PROJECTS_FILENAME);
        std::fs::write(
            &path,
            br#"{"version":1,"projects":[{"id":"p1","name":"Kept"},{"id":"","name":"dropped"},{"id":"p1","name":"duplicate"}],"assign":{"s1":"p1","s2":"gone"}}"#,
        )
        .unwrap();
        let store = ProjectStore::open(temp.path()).unwrap();
        let view = store.list().unwrap();
        assert_eq!(view["projects"].as_array().unwrap().len(), 1);
        assert_eq!(view["assign"], json!({"s1": "p1"}));

        std::fs::write(&path, br#"{"version":9,"projects":[]}"#).unwrap();
        assert!(store.list().is_err());
    }
}
