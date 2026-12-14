//! Bounded, read-only text search over paths already granted to the Runtime.

use std::ffi::OsString;
#[cfg(any(target_os = "linux", target_os = "android"))]
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

#[cfg(unix)]
use cap_fs_ext::OpenOptionsExt;
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptions as CapOpenOptions, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File as CapFile};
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
    let Some(scope_root) = job
        .grants
        .read_roots
        .iter()
        .map(PathBuf::from)
        .filter(|grant| root.starts_with(grant))
        .max_by_key(|grant| grant.components().count())
    else {
        return CapabilityResult::failed(
            &job.job_id,
            "path is outside the read grants",
            Some("grant_denied"),
        );
    };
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

struct SearchDirectoryContext<'a> {
    scope_root: &'a Path,
    is_workspace_scope: bool,
    display_root: &'a Path,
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
    let relative_root = root
        .strip_prefix(scope_root)
        .map_err(|_| SearchError::Io("path is outside the read grant".to_owned()))?;
    let components = relative_root
        .components()
        .filter_map(|component| match component {
            Component::Normal(name) => Some(name.to_os_string()),
            Component::CurDir => None,
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                Some(OsString::new())
            }
        })
        .collect::<Vec<_>>();
    if components.iter().any(|component| component.is_empty()) {
        return Err(SearchError::Io(
            "path contains an invalid grant-relative component".to_owned(),
        ));
    }
    let scope_dir = open_scoped_root_directory(scope_root)
        .map_err(|error| SearchError::Io(error.to_string()))?;
    let is_workspace_scope = workspace_root.is_some_and(|workspace| workspace == scope_root);
    if components.is_empty() {
        let display_root = display_root(root, workspace_root, false);
        if should_skip_directory(root, scope_root, is_workspace_scope) {
            state.skipped_restricted_paths += 1;
        } else {
            let mut before_entry = |_: &Path| {};
            search_directory(
                &scope_dir.directory,
                root,
                &SearchDirectoryContext {
                    scope_root,
                    is_workspace_scope,
                    display_root,
                },
                0,
                &mut before_entry,
                &mut state,
            )?;
        }
    } else {
        search_relative_root(
            scope_dir,
            &components,
            root,
            scope_root,
            workspace_root,
            is_workspace_scope,
            &mut state,
        )?;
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

fn search_relative_root<F>(
    scope_directory: ScopedRootDirectory,
    components: &[OsString],
    root: &Path,
    scope_root: &Path,
    workspace_root: Option<&Path>,
    is_workspace_scope: bool,
    state: &mut SearchState<'_, F>,
) -> Result<(), SearchError>
where
    F: Fn() -> bool,
{
    let ScopedRootDirectory {
        mut directory,
        mut ancestors,
    } = scope_directory;
    let mut logical_path = scope_root.to_path_buf();
    for (index, name) in components.iter().enumerate() {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        let is_final = index + 1 == components.len();
        let child_path = logical_path.join(name);
        let metadata = directory
            .symlink_metadata(name)
            .map_err(|error| SearchError::Io(error.to_string()))?;
        if metadata.file_type().is_symlink() {
            state.skipped_restricted_paths += 1;
            return Ok(());
        }
        if !is_final {
            if should_skip_directory(&child_path, scope_root, is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            if !metadata.is_dir() {
                return Err(SearchError::Io(
                    "requested path has a non-directory parent".to_owned(),
                ));
            }
            let child = match directory.open_dir_nofollow(name) {
                Ok(child) => child,
                Err(error) if is_skipped_open_error(&error) => {
                    state.skipped_restricted_paths += 1;
                    return Ok(());
                }
                Err(error) => return Err(SearchError::Io(error.to_string())),
            };
            ancestors.push(directory);
            directory = child;
            if directory_is_reparse_point(&directory)
                .map_err(|error| SearchError::Io(error.to_string()))?
            {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            logical_path = child_path;
            continue;
        }
        if metadata.is_dir() {
            if should_skip_directory(&child_path, scope_root, is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            let child = match directory.open_dir_nofollow(name) {
                Ok(child) => child,
                Err(error) if is_skipped_open_error(&error) => {
                    state.skipped_restricted_paths += 1;
                    return Ok(());
                }
                Err(error) => return Err(SearchError::Io(error.to_string())),
            };
            if directory_is_reparse_point(&child)
                .map_err(|error| SearchError::Io(error.to_string()))?
            {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            let display_root = display_root(root, workspace_root, false);
            let mut before_entry = |_: &Path| {};
            return search_directory(
                &child,
                &child_path,
                &SearchDirectoryContext {
                    scope_root,
                    is_workspace_scope,
                    display_root,
                },
                0,
                &mut before_entry,
                state,
            );
        }
        if metadata.is_file() {
            if should_skip_file(&child_path, scope_root, is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            let file = match open_cap_search_file(&directory, name) {
                Ok(file) => file,
                Err(error) if is_skipped_open_error(&error) => {
                    state.skipped_restricted_paths += 1;
                    return Ok(());
                }
                Err(error) => return Err(SearchError::Io(error.to_string())),
            };
            if cap_file_is_reparse_point(&file)
                .map_err(|error| SearchError::Io(error.to_string()))?
            {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            let opened_metadata = file
                .metadata()
                .map_err(|error| SearchError::Io(error.to_string()))?;
            if !opened_metadata.is_file() {
                state.skipped_restricted_paths += 1;
                return Ok(());
            }
            let display_root = display_root(root, workspace_root, true);
            return search_file(
                file,
                opened_metadata.len(),
                &child_path,
                display_root,
                state,
            );
        }
        return Ok(());
    }
    Ok(())
}

fn display_root<'a>(root: &'a Path, workspace_root: Option<&'a Path>, is_file: bool) -> &'a Path {
    workspace_root
        .filter(|workspace| root.starts_with(workspace))
        .or_else(|| if is_file { root.parent() } else { Some(root) })
        .unwrap_or(root)
}

fn search_directory<F, H>(
    directory: &Dir,
    root: &Path,
    context: &SearchDirectoryContext<'_>,
    depth: usize,
    before_entry: &mut H,
    state: &mut SearchState<'_, F>,
) -> Result<(), SearchError>
where
    F: Fn() -> bool,
    H: FnMut(&Path),
{
    if depth > MAX_DEPTH || state.is_truncated {
        state.is_truncated = true;
        return Ok(());
    }
    if (state.is_cancelled)() {
        return Err(SearchError::Cancelled);
    }
    let mut names = Vec::new();
    let mut has_entry_limit = false;
    let entries = directory
        .entries()
        .map_err(|error| SearchError::Io(error.to_string()))?;
    for entry in entries {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        if state.visited_entries >= MAX_SCAN_ENTRIES {
            has_entry_limit = true;
            break;
        }
        let entry = entry.map_err(|error| SearchError::Io(error.to_string()))?;
        names.push(entry.file_name());
        state.visited_entries += 1;
    }
    names.sort();
    for name in names {
        if (state.is_cancelled)() {
            return Err(SearchError::Cancelled);
        }
        if state.is_truncated {
            break;
        }
        let path = root.join(&name);
        before_entry(&path);
        let metadata = match directory.symlink_metadata(&name) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                state.skipped_restricted_paths += 1;
                continue;
            }
            Err(error) => return Err(SearchError::Io(error.to_string())),
        };
        if metadata.file_type().is_symlink() {
            state.skipped_restricted_paths += 1;
            continue;
        }
        if metadata.is_dir() {
            if should_skip_directory(&path, context.scope_root, context.is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                continue;
            }
            let child = match directory.open_dir_nofollow(&name) {
                Ok(child) => child,
                Err(error) if is_skipped_open_error(&error) => {
                    state.skipped_restricted_paths += 1;
                    continue;
                }
                Err(error) => return Err(SearchError::Io(error.to_string())),
            };
            if directory_is_reparse_point(&child)
                .map_err(|error| SearchError::Io(error.to_string()))?
            {
                state.skipped_restricted_paths += 1;
                continue;
            }
            search_directory(&child, &path, context, depth + 1, before_entry, state)?;
        } else if metadata.is_file() {
            if should_skip_file(&path, context.scope_root, context.is_workspace_scope) {
                state.skipped_restricted_paths += 1;
                continue;
            }
            let file = match open_cap_search_file(directory, &name) {
                Ok(file) => file,
                Err(error) if is_skipped_open_error(&error) => {
                    state.skipped_restricted_paths += 1;
                    continue;
                }
                Err(error) => return Err(SearchError::Io(error.to_string())),
            };
            if cap_file_is_reparse_point(&file)
                .map_err(|error| SearchError::Io(error.to_string()))?
            {
                state.skipped_restricted_paths += 1;
                continue;
            }
            let opened_metadata = file
                .metadata()
                .map_err(|error| SearchError::Io(error.to_string()))?;
            if !opened_metadata.is_file() {
                state.skipped_restricted_paths += 1;
                continue;
            }
            search_file(
                file,
                opened_metadata.len(),
                &path,
                context.display_root,
                state,
            )?;
        }
    }
    if has_entry_limit {
        state.is_truncated = true;
    }
    Ok(())
}

fn search_file<F, R>(
    file: R,
    file_size: u64,
    path: &Path,
    display_root: &Path,
    state: &mut SearchState<'_, F>,
) -> Result<(), SearchError>
where
    F: Fn() -> bool,
    R: Read,
{
    if state.scanned_files >= MAX_SCAN_FILES || state.matches.len() >= state.max_results {
        state.is_truncated = true;
        return Ok(());
    }
    if file_size > MAX_FILE_BYTES {
        state.skipped_large_files += 1;
        return Ok(());
    }
    let remaining_bytes = MAX_SCAN_BYTES.saturating_sub(state.scanned_bytes);
    if file_size > remaining_bytes {
        state.is_truncated = true;
        return Ok(());
    }
    let read_limit = MAX_FILE_BYTES.min(remaining_bytes).saturating_add(1);
    let capacity = usize::try_from(file_size.min(read_limit)).unwrap_or(0);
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
    let display_path = normalized_path(path.strip_prefix(display_root).unwrap_or(path));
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

struct ScopedRootDirectory {
    directory: Dir,
    ancestors: Vec<Dir>,
}

fn open_scoped_root_directory(path: &Path) -> io::Result<ScopedRootDirectory> {
    #[cfg(windows)]
    let (directory, ancestors) = open_scoped_root_from_volume(path)?;
    #[cfg(not(windows))]
    let (directory, ancestors) = (
        Dir::open_ambient_dir(path, cap_std::ambient_authority())?,
        Vec::new(),
    );

    if opened_directory_path(&directory)? != path {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "read grant root changed while opening",
        ));
    }
    if directory_is_reparse_point(&directory)? {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "read grant root is a reparse point",
        ));
    }
    Ok(ScopedRootDirectory {
        directory,
        ancestors,
    })
}

#[cfg(windows)]
fn open_scoped_root_from_volume(path: &Path) -> io::Result<(Dir, Vec<Dir>)> {
    // Windows directory enumeration in cap-std uses paths. Keep each ancestor open without
    // FILE_SHARE_DELETE so renaming a parent cannot redirect enumeration to a replacement path.
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "read grant root must be an absolute Windows path",
        ));
    };
    if !matches!(components.next(), Some(Component::RootDir)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "read grant root must be an absolute Windows path",
        ));
    }

    let mut anchor = OsString::from(prefix.as_os_str());
    anchor.push("\\");
    let mut directory = Dir::open_ambient_dir(Path::new(&anchor), cap_std::ambient_authority())?;
    if directory_is_reparse_point(&directory)? {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "read grant root contains a reparse point",
        ));
    }

    let mut ancestors = Vec::new();
    for component in components {
        match component {
            Component::Normal(name) => {
                let child = directory.open_dir_nofollow(name)?;
                if directory_is_reparse_point(&child)? {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "read grant root contains a reparse point",
                    ));
                }
                ancestors.push(directory);
                directory = child;
            }
            Component::CurDir => {}
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "read grant root contains an invalid path component",
                ));
            }
        }
    }
    Ok((directory, ancestors))
}

fn open_cap_search_file(directory: &Dir, name: &OsString) -> io::Result<CapFile> {
    let mut options = CapOpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC);
    directory.open_with(name, &options)
}

fn is_skipped_open_error(error: &io::Error) -> bool {
    if matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied | io::ErrorKind::InvalidInput
    ) {
        return true;
    }
    #[cfg(unix)]
    {
        error
            .raw_os_error()
            .is_some_and(|code| code == libc::ELOOP || code == libc::ENOTDIR)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

fn cap_file_is_reparse_point(file: &CapFile) -> io::Result<bool> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        handle_is_reparse_point(file.as_raw_handle())
    }
    #[cfg(unix)]
    {
        Ok(file.metadata()?.file_type().is_symlink())
    }
    #[cfg(not(any(unix, windows)))]
    {
        Ok(file.metadata()?.file_type().is_symlink())
    }
}

fn directory_is_reparse_point(directory: &Dir) -> io::Result<bool> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        handle_is_reparse_point(directory.as_raw_handle())
    }
    #[cfg(unix)]
    {
        Ok(directory.dir_metadata()?.file_type().is_symlink())
    }
    #[cfg(not(any(unix, windows)))]
    {
        Ok(directory.dir_metadata()?.file_type().is_symlink())
    }
}

#[cfg(windows)]
fn handle_is_reparse_point(handle: std::os::windows::io::RawHandle) -> io::Result<bool> {
    use std::mem::MaybeUninit;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
    };

    let mut information = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    let succeeded = unsafe { GetFileInformationByHandle(handle as _, information.as_mut_ptr()) };
    if succeeded == 0 {
        return Err(io::Error::last_os_error());
    }
    let information = unsafe { information.assume_init() };
    Ok(information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn opened_directory_path(directory: &Dir) -> io::Result<PathBuf> {
    use std::os::fd::AsRawFd;

    fs::read_link(format!("/proc/self/fd/{}", directory.as_raw_fd()))
}

#[cfg(target_os = "macos")]
fn opened_directory_path(directory: &Dir) -> io::Result<PathBuf> {
    use std::ffi::CStr;
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;

    let mut buffer = vec![0 as libc::c_char; 1024];
    let status =
        unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_GETPATH, buffer.as_mut_ptr()) };
    if status == -1 {
        return Err(io::Error::last_os_error());
    }
    let path = unsafe { CStr::from_ptr(buffer.as_ptr()) };
    Ok(PathBuf::from(std::ffi::OsStr::from_bytes(path.to_bytes())))
}

#[cfg(windows)]
fn opened_directory_path(directory: &Dir) -> io::Result<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED, VOLUME_NAME_DOS,
    };

    let mut buffer = vec![0_u16; 512];
    loop {
        let length = unsafe {
            GetFinalPathNameByHandleW(
                directory.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
            )
        };
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        let length = length as usize;
        if length < buffer.len() {
            return Ok(PathBuf::from(std::ffi::OsString::from_wide(
                &buffer[..length],
            )));
        }
        if length >= 32_768 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "opened file path exceeds the Windows path limit",
            ));
        }
        buffer.resize(length + 1, 0);
    }
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    windows
)))]
fn opened_directory_path(_directory: &Dir) -> io::Result<PathBuf> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "opened grant path cannot be verified on this platform",
    ))
}

fn should_skip_directory(path: &Path, scope_root: &Path, is_workspace_scope: bool) -> bool {
    let relative = path.strip_prefix(scope_root).unwrap_or(path);
    has_restricted_directory(relative)
        || (!is_workspace_scope && is_restricted_dir(scope_root.file_name()))
}

fn should_skip_file(path: &Path, scope_root: &Path, is_workspace_scope: bool) -> bool {
    if is_restricted_file(path) {
        return true;
    }
    let relative = path.strip_prefix(scope_root).unwrap_or(path);
    has_restricted_directory(relative.parent().unwrap_or(Path::new("")))
        || (!is_workspace_scope && is_restricted_dir(scope_root.file_name()))
}

fn is_restricted_file(path: &Path) -> bool {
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

fn has_restricted_directory(path: &Path) -> bool {
    path.components().any(|component| match component {
        Component::Normal(name) => is_restricted_dir(Some(name)),
        _ => false,
    })
}

fn is_restricted_dir(name: Option<&std::ffi::OsStr>) -> bool {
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
    use std::fs;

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

        let scope_dir = open_scoped_root_directory(&root).unwrap();
        let context = SearchDirectoryContext {
            scope_root: &root,
            is_workspace_scope: true,
            display_root: &root,
        };
        let mut before_entry = |_: &Path| {};
        search_directory(
            &scope_dir.directory,
            &root,
            &context,
            0,
            &mut before_entry,
            &mut state,
        )
        .unwrap();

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
    fn grep_redacts_secret_assignments_and_preserves_non_secret_counts() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let file = root.join("config.toml");
        fs::write(
            &file,
            "DATABASE_PASSWORD=hunter2\n\"api_key\": \"abc123\"\nAWS_SECRET_ACCESS_KEY=def456\napi_key: \"escaped\\\"value\"\ntoken_count=3\nmonkey=banana\n",
        )
        .unwrap();

        let result = search(&file, root, "PASSWORD|api_key|token_count|monkey", 10);
        let text = result["matches"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["text"].as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n");

        assert!(text.contains("DATABASE_PASSWORD=[redacted]"), "{text}");
        assert!(text.contains("\"api_key\": \"[redacted]\""), "{text}");
        assert!(text.contains("AWS_SECRET_ACCESS_KEY=[redacted]"), "{text}");
        assert!(text.contains("api_key: \"[redacted]\""), "{text}");
        assert!(text.contains("token_count=3"), "{text}");
        assert!(text.contains("monkey=banana"), "{text}");
        assert!(!text.contains("hunter2"), "{text}");
        assert!(!text.contains("abc123"), "{text}");
        assert!(!text.contains("def456"), "{text}");
        assert!(!text.contains("escaped"), "{text}");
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
        let scope_root = fs::canonicalize(workspace.path()).unwrap();
        let scope_dir = open_scoped_root_directory(&scope_root).unwrap();
        assert!(open_cap_search_file(&scope_dir.directory, &OsString::from("linked.txt")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn grep_pins_windows_root_ancestors_during_path_based_enumeration() {
        let temp = tempfile::tempdir().unwrap();
        let parent = temp.path().join("container");
        let root = parent.join("workspace");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("source.rs"), "PINNED_ROOT_MARKER\n").unwrap();

        let root = fs::canonicalize(&root).unwrap();
        let moved_parent = temp.path().join("container-moved");
        let scope_dir = open_scoped_root_directory(&root).unwrap();
        let regex = compile_pattern("PINNED_ROOT_MARKER", true).unwrap();
        let mut state = SearchState {
            regex: &regex,
            max_results: 50,
            is_cancelled: || false,
            matches: Vec::new(),
            scanned_files: 0,
            scanned_bytes: 0,
            visited_entries: 0,
            skipped_large_files: 0,
            skipped_restricted_paths: 0,
            is_truncated: false,
        };
        let context = SearchDirectoryContext {
            scope_root: &root,
            is_workspace_scope: true,
            display_root: &root,
        };
        let mut attempted_rename = false;
        let mut before_entry = |_: &Path| {
            if !attempted_rename {
                attempted_rename = true;
                assert!(fs::rename(&parent, &moved_parent).is_err());
            }
        };

        search_directory(
            &scope_dir.directory,
            &root,
            &context,
            0,
            &mut before_entry,
            &mut state,
        )
        .unwrap();

        assert!(attempted_rename);
        assert_eq!(state.matches.len(), 1);
        assert_eq!(state.matches[0]["text"], "PINNED_ROOT_MARKER");
    }

    #[cfg(any(
        windows,
        target_os = "linux",
        target_os = "android",
        target_os = "macos"
    ))]
    #[test]
    fn grep_does_not_enumerate_a_directory_replaced_with_a_link_after_listing() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let linked = workspace.path().join("linked");
        fs::create_dir_all(&linked).unwrap();
        fs::write(linked.join("initial.txt"), "INITIAL_MARKER").unwrap();
        let outside_name = "OUTSIDE_DIRECTORY_NAME_UNIQUE";
        fs::create_dir_all(outside.path().join(outside_name)).unwrap();
        fs::write(
            outside.path().join(outside_name).join("private.txt"),
            "OUTSIDE_CONTENT_MARKER",
        )
        .unwrap();
        let scope_root = fs::canonicalize(workspace.path()).unwrap();
        let moved = workspace.path().join("original");
        let link = linked.clone();
        let outside_path = outside.path().to_path_buf();
        let regex = compile_pattern("OUTSIDE_CONTENT_MARKER", true).unwrap();
        let mut state = SearchState {
            regex: &regex,
            max_results: 50,
            is_cancelled: || false,
            matches: Vec::new(),
            scanned_files: 0,
            scanned_bytes: 0,
            visited_entries: 0,
            skipped_large_files: 0,
            skipped_restricted_paths: 0,
            is_truncated: false,
        };
        let scope_dir = open_scoped_root_directory(&scope_root).unwrap();
        let context = SearchDirectoryContext {
            scope_root: &scope_root,
            is_workspace_scope: true,
            display_root: &scope_root,
        };
        let mut did_swap = false;
        let mut before_entry = |path: &Path| {
            if !did_swap && path.file_name() == Some(std::ffi::OsStr::new("linked")) {
                fs::rename(&link, &moved).unwrap();
                create_directory_link(&outside_path, &link);
                did_swap = true;
            }
        };
        search_directory(
            &scope_dir.directory,
            &scope_root,
            &context,
            0,
            &mut before_entry,
            &mut state,
        )
        .unwrap();

        let result = json!({
            "matches": state.matches,
            "searched_files": state.scanned_files,
            "visited_entries": state.visited_entries,
            "skipped_restricted_paths": state.skipped_restricted_paths
        })
        .to_string();
        assert!(did_swap);
        assert!(!result.contains(outside_name), "{result}");
        assert!(!result.contains("OUTSIDE_CONTENT_MARKER"), "{result}");
        assert_eq!(state.matches.len(), 0);
        assert_eq!(state.scanned_files, 0);
        assert_eq!(state.visited_entries, 1);
        assert_eq!(state.skipped_restricted_paths, 1);
    }

    #[cfg(any(
        windows,
        target_os = "linux",
        target_os = "android",
        target_os = "macos"
    ))]
    fn create_directory_link(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            use std::process::Command;

            let command = format!(
                "New-Item -ItemType Junction -Path {} -Target {} | Out-Null",
                powershell_quote(link),
                powershell_quote(target)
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
        }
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
