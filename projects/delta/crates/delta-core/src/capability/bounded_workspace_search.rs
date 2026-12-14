//! Bounded, read-only text search over paths already granted to the Runtime.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use regex::{Regex, RegexBuilder};
use serde_json::{json, Value};

use super::{
    resolve_read_path, CapabilityControl, CapabilityGrants, CapabilityRegistration,
    CapabilityResult, NativeCapabilityRunner,
};
use crate::skills::SideEffectClass;

const DEFAULT_MAX_RESULTS: usize = 50;
const MAX_RESULTS: usize = 100;
const MAX_PATTERN_BYTES: usize = 512;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_SCAN_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SCAN_FILES: usize = 10_000;
const MAX_SCAN_ENTRIES: usize = 20_000;
const MAX_DEPTH: usize = 32;
const MAX_LINE_CHARS: usize = 800;

const RESTRICTED_DIRECTORIES: &[&str] = &[
    ".aws",
    ".azure",
    ".delta",
    ".git",
    ".ssh",
    ".venv",
    "__pycache__",
    "credentials",
    "node_modules",
    "secrets",
    "target",
    "venv",
];

pub(crate) fn registration() -> CapabilityRegistration {
    CapabilityRegistration {
        capability_id: "file.search".to_owned(),
        tool_name: "grep".to_owned(),
        side_effect: SideEffectClass::Read,
        description: "Search text in files under the trusted workspace or another granted directory. Returns bounded, redacted excerpts with workspace-relative paths and line numbers.".to_owned(),
        parameters: json!({
            "type": "object",
            "required": ["pattern"],
            "properties": {
                "pattern": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 512,
                    "description": "A regular expression searched one line at a time."
                },
                "root": {
                    "type": "string",
                    "description": "A workspace-relative directory or file to search. Defaults to the workspace root."
                },
                "case_sensitive": {
                    "type": "boolean",
                    "description": "Whether matching is case-sensitive. Defaults to true."
                },
                "max_results": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100,
                    "description": "Maximum number of matching lines to return. Defaults to 50."
                }
            }
        }),
        metadata: json!({
            "risk_level": "low",
            "requires_approval": false,
            "category": "read",
            "capabilities": ["file.search"]
        }),
        grants: CapabilityGrants::read_only(),
        workspace_write: false,
        runner: Arc::new(NativeCapabilityRunner::new(run_search)),
    }
}

fn run_search(
    job: &crate::capability::CapabilityJob,
    control: &CapabilityControl,
) -> CapabilityResult {
    if control.is_cancelled() {
        return CapabilityResult::cancelled(&job.job_id);
    }
    let Some(pattern) = job.arguments.get("pattern").and_then(Value::as_str) else {
        return CapabilityResult::failed(&job.job_id, "pattern is required", Some("arguments"));
    };
    let is_case_sensitive = job
        .arguments
        .get("case_sensitive")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let regex = match compile_pattern(pattern, is_case_sensitive) {
        Ok(regex) => regex,
        Err(error) => {
            return CapabilityResult::failed(&job.job_id, &error, Some("arguments"));
        }
    };
    let input_path = job
        .arguments
        .get("root")
        .and_then(Value::as_str)
        .filter(|path| !path.trim().is_empty())
        .unwrap_or(".");
    let root = match resolve_read_path(job, input_path) {
        Ok(path) => path,
        Err((code, error)) => return CapabilityResult::failed(&job.job_id, &error, Some(code)),
    };
    let workspace_root = job
        .workspace
        .as_deref()
        .and_then(|workspace| Path::new(workspace).canonicalize().ok());
    let scope_root = job
        .grants
        .read_roots
        .iter()
        .map(PathBuf::from)
        .filter(|grant| root.starts_with(grant))
        .max_by_key(|grant| grant.components().count())
        .or_else(|| workspace_root.clone())
        .unwrap_or_else(|| root.clone());
    let max_results = job
        .arguments
        .get("max_results")
        .and_then(Value::as_u64)
        .and_then(|value| usize::try_from(value).ok())
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, MAX_RESULTS);
    match search_path(
        &root,
        &scope_root,
        workspace_root.as_deref(),
        &regex,
        max_results,
        || control.is_cancelled(),
    ) {
        Ok(results) => CapabilityResult::completed(&job.job_id, results),
        Err(SearchError::Cancelled) => CapabilityResult::cancelled(&job.job_id),
        Err(SearchError::Io(error)) => {
            CapabilityResult::failed(&job.job_id, &error, Some("search_failed"))
        }
    }
}

fn compile_pattern(pattern: &str, is_case_sensitive: bool) -> Result<Regex, String> {
    if pattern.trim().is_empty() {
        return Err("pattern must not be empty".to_owned());
    }
    if pattern.len() > MAX_PATTERN_BYTES {
        return Err(format!("pattern exceeds {MAX_PATTERN_BYTES} bytes"));
    }
    RegexBuilder::new(pattern)
        .case_insensitive(!is_case_sensitive)
        .size_limit(1024 * 1024)
        .dfa_size_limit(1024 * 1024)
        .build()
        .map_err(|error| format!("invalid search pattern: {error}"))
}

#[derive(Debug)]
enum SearchError {
    Cancelled,
    Io(String),
}

struct SearchState<'a, F> {
    regex: &'a Regex,
    max_results: usize,
    is_cancelled: F,
    matches: Vec<Value>,
    scanned_files: usize,
    scanned_bytes: u64,
    visited_entries: usize,
    skipped_large_files: usize,
    skipped_restricted_paths: usize,
    is_truncated: bool,
}

fn search_path<F>(
    root: &Path,
    scope_root: &Path,
    workspace_root: Option<&Path>,
    regex: &Regex,
    max_results: usize,
    is_cancelled: F,
) -> Result<Value, SearchError>
where
    F: Fn() -> bool,
{
    let mut state = SearchState {
        regex,
        max_results,
        is_cancelled,
        matches: Vec::new(),
        scanned_files: 0,
        scanned_bytes: 0,
        visited_entries: 0,
        skipped_large_files: 0,
        skipped_restricted_paths: 0,
        is_truncated: false,
    };
    let root_metadata =
        fs::symlink_metadata(root).map_err(|error| SearchError::Io(error.to_string()))?;
    let is_workspace_scope = workspace_root.is_some_and(|workspace| workspace == scope_root);
    let display_root = workspace_root
        .filter(|workspace| root.starts_with(workspace))
        .or_else(|| {
            root_metadata
                .is_file()
                .then(|| root.parent().unwrap_or(root))
        })
        .unwrap_or(root);
    if root_metadata.is_file() {
        if should_skip_file(root, scope_root, is_workspace_scope) {
            state.skipped_restricted_paths += 1;
        } else {
            search_file(root, scope_root, display_root, &mut state)?;
        }
    } else if root_metadata.is_dir() {
        if selected_root_is_restricted(root, scope_root, is_workspace_scope, true) {
            state.skipped_restricted_paths += 1;
        } else {
            search_directory(
                root,
                scope_root,
                is_workspace_scope,
                display_root,
                0,
                &mut state,
            )?;
        }
    } else {
        return Err(SearchError::Io(
            "path must be a file or directory".to_owned(),
        ));
    }
    Ok(json!({
        "matches": state.matches,
        "searched_files": state.scanned_files,
        "scanned_bytes": state.scanned_bytes,
        "visited_entries": state.visited_entries,
        "skipped_large_files": state.skipped_large_files,
        "skipped_restricted_paths": state.skipped_restricted_paths,
        "truncated": state.is_truncated,
        "incomplete": state.is_truncated || state.skipped_large_files > 0 || state.skipped_restricted_paths > 0
    }))
}

fn search_directory<F>(
    root: &Path,
    scope_root: &Path,
    is_workspace_scope: bool,
    display_root: &Path,
    depth: usize,
    state: &mut SearchState<'_, F>,
) -> Result<(), SearchError>
where
    F: Fn() -> bool,
{
    if depth > MAX_DEPTH || state.is_truncated {
        state.is_truncated = true;
        return Ok(());
    }
    if (state.is_cancelled)() {
        return Err(SearchError::Cancelled);
    }
    let metadata =
        fs::symlink_metadata(root).map_err(|error| SearchError::Io(error.to_string()))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Ok(());
    }
    let canonical = fs::canonicalize(root).map_err(|error| SearchError::Io(error.to_string()))?;
    if !canonical.starts_with(scope_root) {
        return Err(SearchError::Io(
            "directory is outside the read grant".to_owned(),
        ));
    }
    let entries = fs::read_dir(&canonical).map_err(|error| SearchError::Io(error.to_string()))?;
    let mut paths = Vec::new();
    let mut has_entry_limit = false;
    for entry in entries {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        if state.visited_entries >= MAX_SCAN_ENTRIES {
            has_entry_limit = true;
            break;
        }
        paths.push(
            entry
                .map_err(|error| SearchError::Io(error.to_string()))?
                .path(),
        );
        state.visited_entries += 1;
    }
    paths.sort();
    for path in paths {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        if state.is_truncated {
            break;
        }
        let metadata =
            fs::symlink_metadata(&path).map_err(|error| SearchError::Io(error.to_string()))?;
        if metadata.file_type().is_symlink() {
            state.skipped_restricted_paths += 1;
            continue;
        }
        if metadata.is_dir() {
            if should_skip_directory(&path, scope_root, is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                continue;
            }
            search_directory(
                &path,
                scope_root,
                is_workspace_scope,
                display_root,
                depth + 1,
                state,
            )?;
        } else if metadata.is_file() {
            if should_skip_file(&path, scope_root, is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                continue;
            }
            search_file(&path, scope_root, display_root, state)?;
        }
    }
    if has_entry_limit {
        state.is_truncated = true;
    }
    Ok(())
}

fn search_file<F>(
    path: &Path,
    scope_root: &Path,
    display_root: &Path,
    state: &mut SearchState<'_, F>,
) -> Result<(), SearchError>
where
    F: Fn() -> bool,
{
    if state.scanned_files >= MAX_SCAN_FILES || state.matches.len() >= state.max_results {
        state.is_truncated = true;
        return Ok(());
    }
    let canonical = fs::canonicalize(path).map_err(|error| SearchError::Io(error.to_string()))?;
    if !canonical.starts_with(scope_root) {
        return Err(SearchError::Io("file is outside the read grant".to_owned()));
    }
    let file = open_search_file(&canonical).map_err(|error| SearchError::Io(error.to_string()))?;
    let metadata = file
        .metadata()
        .map_err(|error| SearchError::Io(error.to_string()))?;
    if !metadata.is_file() {
        return Ok(());
    }
    if metadata.len() > MAX_FILE_BYTES {
        state.skipped_large_files += 1;
        return Ok(());
    }
    let remaining_bytes = MAX_SCAN_BYTES.saturating_sub(state.scanned_bytes);
    if metadata.len() > remaining_bytes {
        state.is_truncated = true;
        return Ok(());
    }
    let read_limit = MAX_FILE_BYTES.min(remaining_bytes).saturating_add(1);
    let capacity = usize::try_from(metadata.len().min(read_limit)).unwrap_or(0);
    let mut bytes = Vec::with_capacity(capacity);
    let mut reader = file.take(read_limit);
    let mut buffer = [0; 8192];
    loop {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        let read = reader
            .read(&mut buffer)
            .map_err(|error| SearchError::Io(error.to_string()))?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&buffer[..read]);
        if bytes.len() as u64 > MAX_FILE_BYTES {
            state.skipped_large_files += 1;
            return Ok(());
        }
        if bytes.len() as u64 > remaining_bytes {
            state.is_truncated = true;
            return Ok(());
        }
    }
    state.scanned_files += 1;
    state.scanned_bytes += bytes.len() as u64;
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return Ok(());
    };
    if text.contains('\0') {
        return Ok(());
    }
    let display_path = normalized_path(canonical.strip_prefix(display_root).unwrap_or(&canonical));
    for (index, line) in text.lines().enumerate() {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        if state.regex.is_match(line) {
            let redacted = crate::redact::redact_free_text(line);
            state.matches.push(json!({
                "path": display_path,
                "line": index + 1,
                "text": truncate_chars(&redacted, MAX_LINE_CHARS)
            }));
            if state.matches.len() >= state.max_results {
                state.is_truncated = true;
                break;
            }
        }
    }
    Ok(())
}

fn open_search_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "reparse-point files are not searchable",
            ));
        }
    }
    Ok(file)
}

fn selected_root_is_restricted(
    root: &Path,
    scope_root: &Path,
    is_workspace_scope: bool,
    is_directory: bool,
) -> bool {
    if !is_directory && should_skip_file_name(root) {
        return true;
    }
    let relative = root.strip_prefix(scope_root).unwrap_or(root);
    let directory_path = if is_directory {
        relative
    } else {
        relative.parent().unwrap_or(Path::new(""))
    };
    path_has_restricted_directory(directory_path)
        || (!is_workspace_scope && is_restricted_directory_name(scope_root.file_name()))
}

fn should_skip_directory(path: &Path, scope_root: &Path, is_workspace_scope: bool) -> bool {
    let relative = path.strip_prefix(scope_root).unwrap_or(path);
    path_has_restricted_directory(relative)
        || (!is_workspace_scope && is_restricted_directory_name(scope_root.file_name()))
}

fn should_skip_file(path: &Path, scope_root: &Path, is_workspace_scope: bool) -> bool {
    if should_skip_file_name(path) {
        return true;
    }
    let relative = path.strip_prefix(scope_root).unwrap_or(path);
    path_has_restricted_directory(relative.parent().unwrap_or(Path::new("")))
        || (!is_workspace_scope && is_restricted_directory_name(scope_root.file_name()))
}

fn should_skip_file_name(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    name == "credentials"
        || name.starts_with(".env")
        || name.contains("secret")
        || name.contains("credential")
        || matches!(
            extension.as_str(),
            "pem" | "key" | "p12" | "pfx" | "keystore" | "kdbx"
        )
}

fn path_has_restricted_directory(path: &Path) -> bool {
    path.components().any(|component| match component {
        Component::Normal(name) => is_restricted_directory_name(Some(name)),
        _ => false,
    })
}

fn is_restricted_directory_name(name: Option<&std::ffi::OsStr>) -> bool {
    name.and_then(|name| name.to_str())
        .is_some_and(|name| RESTRICTED_DIRECTORIES.contains(&name.to_ascii_lowercase().as_str()))
}

fn normalized_path(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    let mut chars = value.chars();
    let truncated = chars.by_ref().take(max_chars).collect::<String>();
    if chars.next().is_some() {
        format!("{truncated}…")
    } else {
        truncated
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn search(root: &Path, workspace: &Path, pattern: &str, max_results: usize) -> Value {
        let root = fs::canonicalize(root).unwrap();
        let workspace = fs::canonicalize(workspace).unwrap();
        let regex = compile_pattern(pattern, true).unwrap();
        search_path(
            &root,
            &workspace,
            Some(&workspace),
            &regex,
            max_results,
            || false,
        )
        .unwrap()
    }

    #[test]
    fn grep_returns_bounded_workspace_relative_matches_and_skips_restricted_paths() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("target")).unwrap();
        fs::create_dir_all(root.join(".delta/staging/run")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join(".aws")).unwrap();
        fs::create_dir_all(root.join(".ssh")).unwrap();
        fs::write(
            root.join("src/main.rs"),
            "fn main() {}\n// TODO: refactor\n",
        )
        .unwrap();
        fs::write(root.join("src/other.rs"), "// TODO: follow up\n").unwrap();
        fs::write(root.join("target/generated.rs"), "// TODO: generated\n").unwrap();
        fs::write(
            root.join(".delta/staging/run/candidate"),
            "// TODO: staged\n",
        )
        .unwrap();
        fs::write(root.join(".git/config"), "// TODO: repository metadata\n").unwrap();
        fs::write(root.join(".aws/credentials"), "TODO=private\n").unwrap();
        fs::write(root.join(".ssh/id_ed25519"), "TODO=private key\n").unwrap();
        fs::write(root.join(".env"), "TODO=secret\n").unwrap();

        let result = search(root, root, "TODO", 50);
        assert_eq!(result["matches"].as_array().unwrap().len(), 2);
        assert_eq!(result["matches"][0]["path"], "src/main.rs");
        assert_eq!(result["matches"][0]["line"], 2);
        assert_eq!(result["matches"][0]["text"], "// TODO: refactor");
        assert_eq!(result["searched_files"], 2);
        assert_eq!(result["skipped_restricted_paths"], 6);
        assert_eq!(result["incomplete"], true);

        let limited = search(root, root, "TODO", 1);
        assert_eq!(limited["matches"].as_array().unwrap().len(), 1);
        assert_eq!(limited["truncated"], true);

        let subroot = search(&root.join("src"), root, "TODO", 50);
        assert_eq!(subroot["matches"][0]["path"], "src/main.rs");
    }

    #[test]
    fn grep_never_reads_restricted_explicit_roots_or_nested_paths() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for path in [
            "target/subdir",
            ".ssh",
            ".git",
            ".aws",
            ".delta/staging",
            "secrets",
        ] {
            fs::create_dir_all(root.join(path)).unwrap();
            fs::write(root.join(path).join("data.txt"), "UNIQUE_RESTRICTED_MARKER").unwrap();
        }
        fs::write(root.join("config.secret"), "UNIQUE_RESTRICTED_MARKER").unwrap();
        fs::write(root.join(".env.local"), "UNIQUE_RESTRICTED_MARKER").unwrap();

        for path in [
            "target/subdir",
            ".ssh",
            ".git",
            ".aws",
            ".delta",
            "secrets",
            "config.secret",
            ".env.local",
        ] {
            let result = search(&root.join(path), root, "UNIQUE_RESTRICTED_MARKER", 50);
            assert!(result["matches"].as_array().unwrap().is_empty(), "{path}");
            assert_eq!(result["incomplete"], true, "{path}");
        }
    }

    #[test]
    fn grep_keeps_collected_matches_when_the_directory_entry_limit_is_reached() {
        let temp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        fs::write(root.join("first.rs"), "ENTRY_LIMIT_MARKER\n").unwrap();
        fs::write(root.join("second.rs"), "ENTRY_LIMIT_MARKER\n").unwrap();
        let regex = compile_pattern("ENTRY_LIMIT_MARKER", true).unwrap();
        let mut state = SearchState {
            regex: &regex,
            max_results: 50,
            is_cancelled: || false,
            matches: Vec::new(),
            scanned_files: 0,
            scanned_bytes: 0,
            visited_entries: MAX_SCAN_ENTRIES - 1,
            skipped_large_files: 0,
            skipped_restricted_paths: 0,
            is_truncated: false,
        };

        search_directory(&root, &root, true, &root, 0, &mut state).unwrap();

        assert_eq!(state.visited_entries, MAX_SCAN_ENTRIES);
        assert_eq!(state.matches.len(), 1);
        assert!(state.is_truncated);
    }

    #[test]
    fn grep_redacts_credentials_from_matching_source_lines() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let file = root.join("client.rs");
        let fake_key = format!("ghp_{}", "0".repeat(36));
        fs::write(&file, format!("// Authorization: Bearer {fake_key}\n")).unwrap();
        let result = search(&file, root, "Authorization", 10);
        let line = result["matches"][0]["text"].as_str().unwrap();
        assert!(line.contains("[redacted]"), "{line}");
        assert!(!line.contains(&fake_key));
    }

    #[test]
    fn grep_rejects_empty_and_invalid_patterns() {
        assert!(compile_pattern(" ", true).is_err());
        assert!(compile_pattern("[", true).is_err());
        assert!(compile_pattern(&"a".repeat(MAX_PATTERN_BYTES + 1), true).is_err());
    }

    #[test]
    fn grep_checks_cancellation_while_enumerating_and_reading() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::write(root.join("source.rs"), "pattern\n").unwrap();
        let regex = compile_pattern("pattern", true).unwrap();
        let root = fs::canonicalize(root).unwrap();
        assert!(matches!(
            search_path(&root, &root, Some(&root), &regex, 50, || true),
            Err(SearchError::Cancelled)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn grep_skips_symlink_entries_and_refuses_direct_symlink_open() {
        use std::os::unix::fs::symlink;

        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("private.txt");
        fs::write(&secret, "SYMLINK_MARKER").unwrap();
        let link = workspace.path().join("linked.txt");
        symlink(&secret, &link).unwrap();

        let result = search(workspace.path(), workspace.path(), "SYMLINK_MARKER", 50);
        assert!(result["matches"].as_array().unwrap().is_empty());
        assert_eq!(result["skipped_restricted_paths"], 1);
        assert!(open_search_file(&link).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn grep_skips_windows_junction_entries() {
        use std::os::windows::fs::MetadataExt;
        use std::process::Command;

        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("private.txt"), "JUNCTION_MARKER").unwrap();
        let junction = workspace.path().join("linked");
        let command = format!(
            "New-Item -ItemType Junction -Path {} -Target {} | Out-Null",
            powershell_quote(&junction),
            powershell_quote(outside.path())
        );
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &command])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "junction creation failed: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );

        let metadata = fs::symlink_metadata(&junction).unwrap();
        assert_ne!(metadata.file_attributes() & 0x400, 0);

        let result = search(workspace.path(), workspace.path(), "JUNCTION_MARKER", 50);
        assert!(result["matches"].as_array().unwrap().is_empty());
        assert_eq!(result["skipped_restricted_paths"], 1);
        assert_eq!(result["incomplete"], true);
    }

    #[cfg(windows)]
    fn powershell_quote(path: &Path) -> String {
        format!("'{}'", path.to_string_lossy().replace('\'', "''"))
    }

    #[test]
    fn grep_metadata_is_read_only_and_root_paths_obey_read_grants() {
        let registration = registration();
        assert_eq!(registration.capability_id, "file.search");
        assert_eq!(registration.tool_name, "grep");
        assert_eq!(registration.side_effect, SideEffectClass::Read);
        assert_eq!(registration.metadata["requires_approval"], false);
        assert!(!registration.grants.exec);
        assert!(registration.grants.write_roots.is_empty());

        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let job = crate::capability::CapabilityJob::new(
            "file.search",
            "search-1",
            json!({"pattern": "fn", "root": "."}),
        )
        .workspace(workspace.path().to_string_lossy().as_ref())
        .grants(CapabilityGrants {
            read_roots: vec![workspace.path().to_string_lossy().into_owned()],
            ..Default::default()
        });
        assert!(resolve_read_path(&job, ".").is_ok());
        assert_eq!(
            resolve_read_path(&job, outside.path().to_string_lossy().as_ref())
                .unwrap_err()
                .0,
            "grant_denied"
        );
    }

    #[test]
    fn product_defaults_register_grep_as_a_read_only_tool() {
        let host = super::super::CapabilityHost::product_defaults().unwrap();
        let registration = host.registration("grep").unwrap();
        assert_eq!(registration.capability_id, "file.search");
        assert_eq!(registration.side_effect, SideEffectClass::Read);
        assert_eq!(registration.metadata["category"], "read");
        assert_eq!(registration.metadata["requires_approval"], false);
    }
}
