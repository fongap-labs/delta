//! Linux process isolation backed by Bubblewrap. The namespace starts from an empty root;
//! only system runtime files, capability grants, and explicit bootstrap paths are mounted.

use std::ffi::{CString, OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;

use super::abi::CapabilityJob;
use super::process_tree::ProcessTree;
use super::registry::{ProcessExit, SandboxBackend, SandboxProcess, SandboxProcessSpec};

const SYSTEM_DIRS: [&str; 5] = ["/usr", "/bin", "/sbin", "/lib", "/lib64"];
const SYSTEM_FILES: [&str; 5] = [
    "/etc/ld.so.cache",
    "/etc/localtime",
    "/etc/nsswitch.conf",
    "/etc/passwd",
    "/etc/group",
];
const OPTIONAL_SYSTEM_DIRS: [&str; 1] = ["/etc/ssl/certs"];
const TEMP_SIZE_BYTES: &str = "536870912";
const RUN_SIZE_BYTES: &str = "67108864";
const WORKER_ADDRESS_SPACE_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
// Each Bubblewrap job has its own user namespace, so the in-namespace RLIMIT_NPROC
// counts only that job's descendants instead of consuming the host user's quota.
const MAX_JOB_PROCESSES: u64 = 64;
const MAX_BOOTSTRAP_FILE_BYTES: u64 = 256 * 1024 * 1024;
const FIRST_INHERITED_FD: RawFd = 100;

fn process_count_limit_enforceable(real_uid: libc::uid_t) -> bool {
    // Linux exempts real UID 0 from RLIMIT_NPROC, so this backend cannot promise
    // a per-job process cap when Delta itself runs as root.
    real_uid != 0
}

pub(crate) struct LinuxSandboxBackend {
    bubblewrap: PathBuf,
}

impl LinuxSandboxBackend {
    pub(crate) fn discover() -> Option<Self> {
        // SAFETY: getuid only reads the calling process's real user ID.
        if !process_count_limit_enforceable(unsafe { libc::getuid() }) {
            return None;
        }

        static BWRAP: OnceLock<Option<PathBuf>> = OnceLock::new();
        let bubblewrap = BWRAP
            .get_or_init(|| {
                let bubblewrap = locate_bubblewrap().ok()?;
                locate_sandbox_shell().ok()?;
                probe_bubblewrap(&bubblewrap).then_some(bubblewrap)
            })
            .clone()?;
        Some(Self { bubblewrap })
    }
}

impl SandboxBackend for LinuxSandboxBackend {
    fn spawn(
        &self,
        job: &CapabilityJob,
        spec: SandboxProcessSpec,
    ) -> Result<Box<dyn SandboxProcess>, String> {
        let (plan, grants, working_directory) = prepare_mount_plan(job, &spec)?;
        if !trusted_system_binary(&self.bubblewrap) {
            return Err("the configured Bubblewrap binary is no longer trusted".to_string());
        }
        let (launcher_shell, process_limit_flag) = locate_sandbox_shell()?;
        let mut inherited_fds = Vec::<File>::new();
        let mut arguments = base_arguments();
        append_mounts(&plan, &mut arguments, &mut inherited_fds)?;
        append_isolated_environment(&spec, &grants, &mut arguments)?;
        arguments.push(OsString::from("--chdir"));
        arguments.push(working_directory.into_os_string());

        let seccomp_file = if job.grants.exec {
            None
        } else {
            Some(create_no_child_process_filter()?)
        };
        if let Some(filter) = &seccomp_file {
            let fd = inherit_fd(filter, &mut inherited_fds)?;
            arguments.push(OsString::from("--seccomp"));
            arguments.push(OsString::from(fd.to_string()));
        }
        arguments.push(OsString::from("--"));
        arguments.push(launcher_shell.as_os_str().to_os_string());
        arguments.extend(process_limited_command(
            &spec.program,
            spec.arguments,
            process_limit_flag,
        ));

        let inherited_numbers = inherited_fds
            .iter()
            .map(|fd| fd.as_raw_fd())
            .collect::<Vec<_>>();
        let mut command = Command::new(&self.bubblewrap);
        command
            .args(arguments)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_clear();
        ProcessTree::prepare(&mut command);
        let timeout_secs = job.timeout_secs.max(1);
        // SAFETY: the child-only hook uses fd and resource-limit syscalls before exec.
        unsafe {
            command.pre_exec(move || {
                for fd in &inherited_numbers {
                    let flags = libc::fcntl(*fd, libc::F_GETFD);
                    if flags < 0 || libc::fcntl(*fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                        return Err(io::Error::last_os_error());
                    }
                }
                apply_process_limits(timeout_secs)
            });
        }
        command
            .spawn()
            .map(LinuxSandboxProcess::new)
            .map(|process| Box::new(process) as Box<dyn SandboxProcess>)
            .map_err(|error| format!("starting Bubblewrap failed: {error}"))
    }
}

#[derive(Clone, Debug)]
struct GrantRoot {
    canonical: PathBuf,
    lexical: PathBuf,
    writable: bool,
}

#[derive(Clone, Debug)]
enum MountKind {
    Directory,
    File { mode: u32 },
}

#[derive(Clone, Debug)]
struct Mount {
    source: PathBuf,
    destination: PathBuf,
    writable: bool,
    kind: MountKind,
}

#[derive(Default, Debug)]
struct MountPlan {
    mounts: Vec<Mount>,
}

impl MountPlan {
    fn add(
        &mut self,
        source: PathBuf,
        destination: PathBuf,
        writable: bool,
        kind: MountKind,
    ) -> Result<(), String> {
        if !source.is_absolute() || !destination.is_absolute() {
            return Err("sandbox mount paths must be absolute".to_string());
        }
        if let Some(existing) = self
            .mounts
            .iter_mut()
            .find(|mount| mount.destination == destination)
        {
            if existing.source != source {
                return Err(format!(
                    "two sandbox mounts resolve to the same path: {}",
                    destination.display()
                ));
            }
            match (&mut existing.kind, kind) {
                (MountKind::Directory, MountKind::Directory) => {}
                (MountKind::File { mode }, MountKind::File { mode: next_mode }) => {
                    if (*mode | next_mode) & 0o111 != 0 {
                        *mode = 0o555;
                    }
                }
                _ => {
                    return Err(format!(
                        "sandbox mount types conflict at {}",
                        destination.display()
                    ));
                }
            }
            existing.writable |= writable;
            return Ok(());
        }
        self.mounts.push(Mount {
            source,
            destination,
            writable,
            kind,
        });
        Ok(())
    }

    fn sorted(&self) -> Vec<&Mount> {
        let mut mounts = self.mounts.iter().collect::<Vec<_>>();
        mounts.sort_by(|left, right| {
            path_depth(&left.destination)
                .cmp(&path_depth(&right.destination))
                .then_with(|| left.destination.cmp(&right.destination))
        });
        mounts
    }
}

fn prepare_mount_plan(
    job: &CapabilityJob,
    spec: &SandboxProcessSpec,
) -> Result<(MountPlan, Vec<GrantRoot>, PathBuf), String> {
    if !job.grants.network.is_empty() {
        return Err(
            "Bubblewrap currently blocks all networking and cannot honor target-scoped network grants"
                .to_string(),
        );
    }
    if !spec.program.is_absolute() {
        return Err("sandboxed executable path must be absolute".to_string());
    }
    let program_lexical = normalize_absolute_path(&spec.program)?;
    let program = spec
        .program
        .canonicalize()
        .map_err(|error| format!("resolving worker executable failed: {error}"))?;
    let program_metadata = fs::metadata(&program)
        .map_err(|error| format!("checking worker executable failed: {error}"))?;
    if !program_metadata.is_file() || program_metadata.mode() & 0o111 == 0 {
        return Err(format!(
            "sandbox worker is not an executable file: {}",
            spec.program.display()
        ));
    }

    let mut grants = Vec::<GrantRoot>::new();
    for (roots, writable) in [
        (&job.grants.read_roots, false),
        (&job.grants.write_roots, true),
    ] {
        for root in roots {
            let lexical = normalize_absolute_path(Path::new(root))?;
            let canonical = lexical
                .canonicalize()
                .map_err(|error| format!("resolving capability root {root} failed: {error}"))?;
            if !canonical.is_dir() {
                return Err(format!(
                    "capability root is not a directory: {}",
                    canonical.display()
                ));
            }
            validate_grant_root(&canonical, &lexical, writable)?;
            if let Some(existing) = grants
                .iter_mut()
                .find(|entry| entry.canonical == canonical && entry.lexical == lexical)
            {
                existing.writable |= writable;
            } else {
                grants.push(GrantRoot {
                    canonical,
                    lexical,
                    writable,
                });
            }
        }
    }

    let working_directory = match spec.current_dir.as_deref() {
        Some(path) => {
            let canonical = path
                .canonicalize()
                .map_err(|error| format!("resolving sandbox working directory failed: {error}"))?;
            if !canonical.is_dir() {
                return Err("sandbox working directory is not a directory".to_string());
            }
            if !grants
                .iter()
                .any(|root| canonical.starts_with(&root.canonical))
            {
                return Err(format!(
                    "sandbox working directory is outside capability grants: {}",
                    canonical.display()
                ));
            }
            canonical
        }
        None => PathBuf::from("/tmp"),
    };

    let mut plan = MountPlan::default();
    add_system_mounts(&mut plan)?;
    for root in &grants {
        plan.add(
            root.canonical.clone(),
            root.canonical.clone(),
            root.writable,
            MountKind::Directory,
        )?;
        if root.lexical != root.canonical {
            validate_mount_alias(&root.lexical, &root.canonical, root.writable)?;
            plan.add(
                root.canonical.clone(),
                root.lexical.clone(),
                root.writable,
                MountKind::Directory,
            )?;
        }
    }

    let mut bootstrap_paths = Vec::with_capacity(spec.bootstrap_read_paths.len());
    for path in &spec.bootstrap_read_paths {
        let lexical = normalize_absolute_path(path)?;
        let canonical = lexical.canonicalize().map_err(|error| {
            format!(
                "resolving bootstrap path {} failed: {error}",
                path.display()
            )
        })?;
        let metadata = fs::metadata(&canonical).map_err(|error| {
            format!("checking bootstrap path {} failed: {error}", path.display())
        })?;
        bootstrap_paths.push((!metadata.is_dir(), path_depth(&lexical), canonical, lexical));
    }
    // Mount explicitly named runtime directories before individual files within them.
    bootstrap_paths.sort_by_key(|(is_file, depth, _, _)| (*is_file, *depth));
    for (_, _, canonical, lexical) in bootstrap_paths {
        add_bootstrap_path(&mut plan, &canonical, &lexical, &grants)?;
    }
    // The executable itself is mounted as a file if no granted/system/runtime directory covers
    // it. Its containing directory is never implicitly exposed.
    add_bootstrap_path(&mut plan, &program, &program_lexical, &grants)?;
    validate_mount_nesting(&plan)?;
    Ok((plan, grants, working_directory))
}

fn validate_grant_root(canonical: &Path, lexical: &Path, writable: bool) -> Result<(), String> {
    for path in [canonical, lexical] {
        if is_broad_host_root(path) {
            return Err(format!(
                "broad host directories cannot be capability roots: {}",
                path.display()
            ));
        }
        if is_pseudo_filesystem(path) {
            return Err(format!(
                "host pseudo-filesystems cannot be capability roots: {}",
                path.display()
            ));
        }
        if writable && is_system_path(path) {
            return Err(format!(
                "system directories cannot be write grants: {}",
                path.display()
            ));
        }
    }
    Ok(())
}

fn add_system_mounts(plan: &mut MountPlan) -> Result<(), String> {
    for raw in SYSTEM_DIRS.iter().chain(OPTIONAL_SYSTEM_DIRS.iter()) {
        let path = Path::new(raw);
        if !path.exists() {
            continue;
        }
        let source = path
            .canonicalize()
            .map_err(|error| format!("resolving system directory {raw} failed: {error}"))?;
        if source.is_dir() {
            plan.add(source, path.to_path_buf(), false, MountKind::Directory)?;
        }
    }
    for raw in SYSTEM_FILES {
        let path = Path::new(raw);
        if !path.exists() {
            continue;
        }
        let source = path
            .canonicalize()
            .map_err(|error| format!("resolving system file {raw} failed: {error}"))?;
        let metadata = fs::metadata(&source)
            .map_err(|error| format!("checking system file {raw} failed: {error}"))?;
        if metadata.is_file() {
            plan.add(
                source,
                path.to_path_buf(),
                false,
                MountKind::File { mode: 0o444 },
            )?;
        }
    }
    Ok(())
}

fn add_bootstrap_path(
    plan: &mut MountPlan,
    canonical: &Path,
    lexical: &Path,
    grants: &[GrantRoot],
) -> Result<(), String> {
    let metadata = fs::metadata(canonical).map_err(|error| {
        format!(
            "checking bootstrap path {} failed: {error}",
            canonical.display()
        )
    })?;
    let is_dir = metadata.is_dir();
    if !is_dir && !metadata.is_file() {
        return Err(format!(
            "unsupported bootstrap file type: {}",
            canonical.display()
        ));
    }
    if is_broad_host_root(canonical)
        || is_broad_host_root(lexical)
        || is_pseudo_filesystem(canonical)
        || is_pseudo_filesystem(lexical)
    {
        return Err(format!("unsafe bootstrap path: {}", canonical.display()));
    }
    let covered_by_grant = grants
        .iter()
        .any(|root| canonical.starts_with(&root.canonical) && lexical.starts_with(&root.lexical));
    let covered_by_mount = plan.mounts.iter().any(|mount| {
        matches!(&mount.kind, MountKind::Directory)
            && canonical.starts_with(&mount.source)
            && lexical.starts_with(&mount.destination)
    });
    let covered_by_system = is_system_path(canonical) && is_system_path(lexical);
    if covered_by_grant || covered_by_mount || covered_by_system {
        return Ok(());
    }
    if is_dir {
        plan.add(
            canonical.to_path_buf(),
            lexical.to_path_buf(),
            false,
            MountKind::Directory,
        )
    } else {
        let mode = if metadata.mode() & 0o111 != 0 {
            0o555
        } else {
            0o444
        };
        plan.add(
            canonical.to_path_buf(),
            lexical.to_path_buf(),
            false,
            MountKind::File { mode },
        )
    }
}

fn validate_mount_alias(destination: &Path, source: &Path, writable: bool) -> Result<(), String> {
    if is_pseudo_filesystem(destination) {
        return Err(format!(
            "capability mount aliases cannot target pseudo-filesystems: {}",
            destination.display()
        ));
    }
    if writable && is_system_path(destination) {
        return Err(format!(
            "write grant alias targets a system directory: {}",
            destination.display()
        ));
    }
    if is_system_path(destination) && destination.canonicalize().ok().as_deref() != Some(source) {
        return Err(format!(
            "capability alias cannot replace a system path: {}",
            destination.display()
        ));
    }
    Ok(())
}

fn validate_mount_nesting(plan: &MountPlan) -> Result<(), String> {
    let mounts = plan.sorted();
    for (index, parent) in mounts.iter().enumerate() {
        if matches!(&parent.kind, MountKind::File { .. })
            && mounts[index + 1..]
                .iter()
                .any(|child| child.destination.starts_with(&parent.destination))
        {
            return Err(format!(
                "a file mount cannot contain another mount: {}",
                parent.destination.display()
            ));
        }
    }
    Ok(())
}

fn base_arguments() -> Vec<OsString> {
    let mut args = vec![
        "--unshare-user",
        "--unshare-ipc",
        "--unshare-pid",
        "--unshare-net",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--disable-userns",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--dir",
        "/etc",
        "--dir",
        "/tmp",
        "--dir",
        "/run",
        "--dir",
        "/proc",
        "--dir",
        "/dev",
    ]
    .into_iter()
    .map(OsString::from)
    .collect::<Vec<_>>();
    args.extend([
        OsString::from("--proc"),
        OsString::from("/proc"),
        OsString::from("--dev"),
        OsString::from("/dev"),
        OsString::from("--size"),
        OsString::from(TEMP_SIZE_BYTES),
        OsString::from("--tmpfs"),
        OsString::from("/tmp"),
        OsString::from("--size"),
        OsString::from(RUN_SIZE_BYTES),
        OsString::from("--tmpfs"),
        OsString::from("/run"),
        OsString::from("--dir"),
        OsString::from("/tmp/home"),
    ]);
    args
}

fn append_mounts(
    plan: &MountPlan,
    args: &mut Vec<OsString>,
    inherited_fds: &mut Vec<File>,
) -> Result<(), String> {
    for mount in plan.sorted() {
        match &mount.kind {
            MountKind::Directory => {
                args.push(OsString::from("--dir"));
                args.push(mount.destination.as_os_str().to_os_string());
                args.push(OsString::from(if mount.writable {
                    "--bind"
                } else {
                    "--ro-bind"
                }));
                args.push(mount.source.as_os_str().to_os_string());
                args.push(mount.destination.as_os_str().to_os_string());
            }
            MountKind::File { mode } => {
                let metadata = fs::metadata(&mount.source).map_err(|error| {
                    format!(
                        "checking bootstrap file {} failed: {error}",
                        mount.source.display()
                    )
                })?;
                if metadata.len() > MAX_BOOTSTRAP_FILE_BYTES {
                    return Err(format!(
                        "bootstrap file is too large to copy into the sandbox (limit {} MiB): {}",
                        MAX_BOOTSTRAP_FILE_BYTES / 1024 / 1024,
                        mount.source.display()
                    ));
                }
                let file = File::open(&mount.source).map_err(|error| {
                    format!(
                        "opening bootstrap file {} failed: {error}",
                        mount.source.display()
                    )
                })?;
                let fd = inherit_fd(&file, inherited_fds)?;
                args.push(OsString::from("--perms"));
                args.push(OsString::from(format!("{mode:04o}")));
                args.push(OsString::from("--bind-data"));
                args.push(OsString::from(fd.to_string()));
                args.push(mount.destination.as_os_str().to_os_string());
            }
        }
    }
    Ok(())
}

fn inherit_fd(file: &File, inherited_fds: &mut Vec<File>) -> Result<RawFd, String> {
    // Source descriptors stay close-on-exec; only this duplicate is exposed to Bubblewrap.
    let fd = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_DUPFD_CLOEXEC, FIRST_INHERITED_FD) };
    if fd < 0 {
        return Err(format!(
            "preparing sandbox file descriptor failed: {}",
            io::Error::last_os_error()
        ));
    }
    let inherited = unsafe { File::from_raw_fd(fd) };
    let raw = inherited.as_raw_fd();
    inherited_fds.push(inherited);
    Ok(raw)
}

fn append_isolated_environment(
    spec: &SandboxProcessSpec,
    grants: &[GrantRoot],
    args: &mut Vec<OsString>,
) -> Result<(), String> {
    args.push(OsString::from("--clearenv"));
    let mut path_value = None;
    for (name, value) in &spec.environment {
        validate_environment_pair(name, value)?;
        if name == OsStr::new("PATH") {
            path_value = Some(value.clone());
            continue;
        }
        if matches!(
            name.to_str(),
            Some("HOME" | "TMP" | "TEMP" | "TMPDIR" | "PWD")
        ) {
            continue;
        }
        push_environment(args, name, value);
    }
    let path = match path_value {
        Some(path) => filtered_path(&path, grants),
        None => default_path(),
    };
    push_environment(args, OsStr::new("PATH"), &path);
    push_environment(args, OsStr::new("HOME"), OsStr::new("/tmp/home"));
    push_environment(args, OsStr::new("TMPDIR"), OsStr::new("/tmp"));
    push_environment(args, OsStr::new("TEMP"), OsStr::new("/tmp"));
    push_environment(args, OsStr::new("TMP"), OsStr::new("/tmp"));
    Ok(())
}

fn push_environment(args: &mut Vec<OsString>, name: &OsStr, value: &OsStr) {
    args.push(OsString::from("--setenv"));
    args.push(name.to_os_string());
    args.push(value.to_os_string());
}

fn validate_environment_pair(name: &OsStr, value: &OsStr) -> Result<(), String> {
    let bytes = name.as_bytes();
    let first_is_valid = bytes
        .first()
        .is_some_and(|byte| byte.is_ascii_alphabetic() || *byte == b'_');
    let remaining_are_valid = bytes
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_');
    if !first_is_valid || !remaining_are_valid || value.as_bytes().contains(&0) {
        return Err("sandbox environment contains an invalid variable name or value".to_string());
    }
    Ok(())
}

fn filtered_path(raw: &OsStr, grants: &[GrantRoot]) -> OsString {
    let mut allowed = Vec::<PathBuf>::new();
    for path in std::env::split_paths(raw) {
        if path.as_os_str().is_empty() || !path.is_absolute() {
            continue;
        }
        let Ok(canonical) = path.canonicalize() else {
            continue;
        };
        if !canonical.is_dir() || is_broad_host_root(&canonical) || is_pseudo_filesystem(&canonical)
        {
            continue;
        }
        if is_system_path(&canonical)
            || grants
                .iter()
                .any(|root| canonical.starts_with(&root.canonical))
        {
            if !allowed.contains(&canonical) {
                allowed.push(canonical);
            }
        }
    }
    if allowed.is_empty() {
        return default_path();
    }
    std::env::join_paths(allowed).unwrap_or_else(|_| default_path())
}

fn default_path() -> OsString {
    OsString::from("/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
}

fn normalize_absolute_path(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("sandbox path must be absolute: {}", path.display()));
    }
    let mut normalized = PathBuf::from("/");
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            Component::Prefix(_) => {
                return Err(format!("invalid Linux sandbox path: {}", path.display()));
            }
        }
    }
    Ok(normalized)
}

fn is_broad_host_root(path: &Path) -> bool {
    if ["/", "/home", "/root", "/etc", "/var", "/tmp"]
        .iter()
        .any(|root| path == Path::new(root))
    {
        return true;
    }
    std::env::var_os("HOME")
        .and_then(|home| PathBuf::from(home).canonicalize().ok())
        .is_some_and(|home| path == home)
}

fn is_pseudo_filesystem(path: &Path) -> bool {
    ["/proc", "/sys", "/dev", "/run"]
        .iter()
        .any(|root| path.starts_with(root))
}

fn is_system_path(path: &Path) -> bool {
    SYSTEM_DIRS
        .iter()
        .any(|root| path.starts_with(Path::new(root)))
}

fn path_depth(path: &Path) -> usize {
    path.components().count()
}

fn locate_bubblewrap() -> Result<PathBuf, String> {
    let mut candidates = vec![
        PathBuf::from("/usr/bin/bwrap"),
        PathBuf::from("/bin/bwrap"),
        PathBuf::from("/usr/local/bin/bwrap"),
        PathBuf::from("/run/current-system/sw/bin/bwrap"),
    ];
    if let Some(path) = std::env::var_os("PATH") {
        candidates.extend(
            std::env::split_paths(&path)
                .filter(|directory| directory.is_absolute())
                .map(|directory| directory.join("bwrap")),
        );
    }
    candidates.sort();
    candidates.dedup();
    for candidate in candidates {
        let Ok(canonical) = candidate.canonicalize() else {
            continue;
        };
        if trusted_system_binary(&canonical) {
            return Ok(canonical);
        }
    }
    Err("no trusted Bubblewrap binary found; install a root-owned, non-writable bwrap".to_string())
}

fn probe_bubblewrap(bubblewrap: &Path) -> bool {
    let executable = [Path::new("/usr/bin/true"), Path::new("/bin/true")]
        .into_iter()
        .find(|path| path.is_file());
    let Some(executable) = executable else {
        return false;
    };
    let mut plan = MountPlan::default();
    if add_system_mounts(&mut plan).is_err() {
        return false;
    }
    let mut inherited_fds = Vec::new();
    let mut arguments = base_arguments();
    if append_mounts(&plan, &mut arguments, &mut inherited_fds).is_err() {
        return false;
    }
    let Ok(filter) = create_no_child_process_filter() else {
        return false;
    };
    let Ok(filter_fd) = inherit_fd(&filter, &mut inherited_fds) else {
        return false;
    };
    arguments.extend([
        OsString::from("--clearenv"),
        OsString::from("--chdir"),
        OsString::from("/tmp"),
        OsString::from("--seccomp"),
        OsString::from(filter_fd.to_string()),
        OsString::from("--"),
        executable.as_os_str().to_os_string(),
    ]);
    let inherited_numbers = inherited_fds
        .iter()
        .map(|fd: &File| fd.as_raw_fd())
        .collect::<Vec<_>>();
    let mut command = Command::new(bubblewrap);
    command
        .args(arguments)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    ProcessTree::prepare(&mut command);
    // SAFETY: this hook only clears CLOEXEC on the one filter fd immediately before exec.
    unsafe {
        command.pre_exec(move || {
            for fd in &inherited_numbers {
                let flags = libc::fcntl(*fd, libc::F_GETFD);
                if flags < 0 || libc::fcntl(*fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    command.status().is_ok_and(|status| status.success())
}

fn trusted_system_binary(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file()
        || metadata.uid() != 0
        || metadata.mode() & 0o022 != 0
        || metadata.mode() & 0o111 == 0
    {
        return false;
    }
    let mut parent = path.parent();
    while let Some(directory) = parent {
        let Ok(metadata) = fs::metadata(directory) else {
            return false;
        };
        if !metadata.is_dir() || metadata.uid() != 0 || metadata.mode() & 0o022 != 0 {
            return false;
        }
        if directory == Path::new("/") {
            break;
        }
        parent = directory.parent();
    }
    true
}

fn locate_sandbox_shell() -> Result<(PathBuf, &'static str), String> {
    [
        (Path::new("/usr/bin/bash"), "-u"),
        (Path::new("/bin/bash"), "-u"),
        (Path::new("/usr/bin/dash"), "-p"),
        (Path::new("/bin/dash"), "-p"),
    ]
    .into_iter()
    .find(|(path, _)| trusted_system_binary(path))
    .map(|(path, option)| (path.to_path_buf(), option))
    .ok_or_else(|| {
        "a trusted Bash or Dash shell is required to enforce the Linux per-job process limit"
            .to_string()
    })
}

fn process_limited_command(
    program: &Path,
    arguments: Vec<OsString>,
    process_limit_flag: &str,
) -> Vec<OsString> {
    let script = format!(
        "fail() {{ printf '%s\\n' 'Delta could not enforce the sandbox process limit' >&2; exit 125; }}; \
         option=$1; shift; \
         cap_limit() {{ case \"$1\" in unlimited) capped={MAX_JOB_PROCESSES};; \
         ''|*[!0-9]*) return 1;; *) if [ \"${{#1}}\" -gt 2 ] || \
         {{ [ \"${{#1}}\" -eq 2 ] && [ \"$1\" -gt {MAX_JOB_PROCESSES} ]; }}; \
         then capped={MAX_JOB_PROCESSES}; else capped=$1; fi;; esac; }}; \
         hard_file=/tmp/.delta-process-limit-hard; \
         soft_file=/tmp/.delta-process-limit-soft; \
         ulimit -H \"$option\" > \"$hard_file\" 2>/dev/null || fail; \
         IFS= read -r hard < \"$hard_file\" || fail; \
         ulimit -S \"$option\" > \"$soft_file\" 2>/dev/null || fail; \
         IFS= read -r soft < \"$soft_file\" || fail; \
         cap_limit \"$hard\" || fail; hard=$capped; \
         cap_limit \"$soft\" || fail; soft=$capped; \
         if [ \"$soft\" -gt \"$hard\" ]; then soft=$hard; fi; \
          ulimit -H \"$option\" \"$hard\" 2>/dev/null || fail; \
          ulimit -S \"$option\" \"$soft\" 2>/dev/null || fail; \
         exec \"$@\""
    );
    let mut command = vec![
        OsString::from("-c"),
        OsString::from(script),
        OsString::from("delta-process-limit"),
        OsString::from(process_limit_flag),
        program.as_os_str().to_os_string(),
    ];
    command.extend(arguments);
    command
}

fn create_no_child_process_filter() -> Result<File, String> {
    #[cfg(all(target_arch = "x86_64", target_endian = "little"))]
    const NATIVE_AUDIT_ARCH: u32 = 0xc000_003e;
    #[cfg(all(target_arch = "aarch64", target_endian = "little"))]
    const NATIVE_AUDIT_ARCH: u32 = 0xc000_00b7;
    #[cfg(not(any(
        all(target_arch = "x86_64", target_endian = "little"),
        all(target_arch = "aarch64", target_endian = "little")
    )))]
    return Err("no-exec sandboxing is not implemented for this Linux architecture".to_string());

    #[cfg(any(
        all(target_arch = "x86_64", target_endian = "little"),
        all(target_arch = "aarch64", target_endian = "little")
    ))]
    {
        const BPF_LD_W_ABS: u16 = 0x20;
        const BPF_JMP_JEQ_K: u16 = 0x15;
        const BPF_JMP_JSET_K: u16 = 0x45;
        const BPF_RET_K: u16 = 0x06;
        const RET_KILL_PROCESS: u32 = 0x8000_0000;
        const RET_ERRNO: u32 = 0x0005_0000;
        const RET_ALLOW: u32 = 0x7fff_0000;
        const CLONE_THREAD_FLAG: u32 = 0x0001_0000;
        const SYS_CLONE3: u32 = 435;
        #[cfg(target_arch = "x86_64")]
        const X32_SYSCALL_BIT: u32 = 0x4000_0000;

        fn stmt(code: u16, value: u32) -> libc::sock_filter {
            libc::sock_filter {
                code,
                jt: 0,
                jf: 0,
                k: value,
            }
        }
        fn jump(code: u16, value: u32, yes: u8, no: u8) -> libc::sock_filter {
            libc::sock_filter {
                code,
                jt: yes,
                jf: no,
                k: value,
            }
        }

        let mut instructions = vec![
            stmt(BPF_LD_W_ABS, 4),
            // A native architecture skips the kill instruction; every other architecture
            // reaches it before the filter reads syscall-specific fields.
            jump(BPF_JMP_JEQ_K, NATIVE_AUDIT_ARCH, 1, 0),
            stmt(BPF_RET_K, RET_KILL_PROCESS),
            stmt(BPF_LD_W_ABS, 0),
        ];
        #[cfg(target_arch = "x86_64")]
        {
            // x32 uses the x86_64 audit architecture with a high syscall-number bit. Reject
            // that ABI so it cannot bypass the native fork/clone syscall checks below.
            instructions.push(jump(BPF_JMP_JSET_K, X32_SYSCALL_BIT, 0, 1));
            instructions.push(stmt(BPF_RET_K, RET_ERRNO | libc::EPERM as u32));
        }
        #[cfg(target_arch = "x86_64")]
        for syscall in [libc::SYS_fork as u32, libc::SYS_vfork as u32] {
            instructions.push(jump(BPF_JMP_JEQ_K, syscall, 0, 1));
            instructions.push(stmt(BPF_RET_K, RET_ERRNO | libc::EPERM as u32));
        }
        instructions.push(jump(BPF_JMP_JEQ_K, SYS_CLONE3, 0, 1));
        instructions.push(stmt(BPF_RET_K, RET_ERRNO | libc::ENOSYS as u32));
        instructions.push(jump(BPF_JMP_JEQ_K, libc::SYS_clone as u32, 0, 3));
        instructions.push(stmt(BPF_LD_W_ABS, 16));
        instructions.push(jump(BPF_JMP_JSET_K, CLONE_THREAD_FLAG, 1, 0));
        instructions.push(stmt(BPF_RET_K, RET_ERRNO | libc::EPERM as u32));
        instructions.push(stmt(BPF_RET_K, RET_ALLOW));

        let name = CString::new("delta-capability-seccomp").unwrap();
        let raw_fd = unsafe { libc::memfd_create(name.as_ptr(), libc::MFD_CLOEXEC) };
        if raw_fd < 0 {
            return Err(format!(
                "creating the no-exec seccomp filter failed: {}",
                io::Error::last_os_error()
            ));
        }
        let mut file = unsafe { File::from_raw_fd(raw_fd) };
        for instruction in instructions {
            file.write_all(&instruction.code.to_ne_bytes())
                .and_then(|()| file.write_all(&[instruction.jt, instruction.jf]))
                .and_then(|()| file.write_all(&instruction.k.to_ne_bytes()))
                .map_err(|error| format!("writing the seccomp filter failed: {error}"))?;
        }
        file.flush()
            .and_then(|()| file.seek(SeekFrom::Start(0)).map(|_| ()))
            .map_err(|error| format!("preparing the seccomp filter failed: {error}"))?;
        Ok(file)
    }
}

fn apply_process_limits(timeout_secs: u64) -> io::Result<()> {
    let cpu_soft = timeout_secs
        .max(1)
        .min(libc::RLIM_INFINITY.saturating_sub(1));
    let cpu_hard = cpu_soft.saturating_add(1);
    let limits = [
        (
            libc::RLIMIT_AS,
            WORKER_ADDRESS_SPACE_LIMIT,
            WORKER_ADDRESS_SPACE_LIMIT,
        ),
        (libc::RLIMIT_CPU, cpu_soft, cpu_hard),
        (libc::RLIMIT_CORE, 0, 0),
    ];
    for (resource, current, maximum) in limits {
        let limit = libc::rlimit {
            rlim_cur: current,
            rlim_max: maximum,
        };
        if unsafe { libc::setrlimit(resource, &limit) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

struct LinuxSandboxProcess {
    child: Child,
    process_tree: ProcessTree,
}

impl LinuxSandboxProcess {
    fn new(child: Child) -> Self {
        let process_tree = ProcessTree::attach(&child);
        Self {
            child,
            process_tree,
        }
    }
}

impl SandboxProcess for LinuxSandboxProcess {
    fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>> {
        self.child
            .stdin
            .take()
            .map(|stream| Box::new(stream) as Box<dyn Write + Send>)
    }

    fn take_stdout(&mut self) -> Option<Box<dyn Read + Send>> {
        self.child
            .stdout
            .take()
            .map(|stream| Box::new(stream) as Box<dyn Read + Send>)
    }

    fn take_stderr(&mut self) -> Option<Box<dyn Read + Send>> {
        self.child
            .stderr
            .take()
            .map(|stream| Box::new(stream) as Box<dyn Read + Send>)
    }

    fn try_wait(&mut self) -> io::Result<Option<ProcessExit>> {
        self.child.try_wait().map(|status| {
            status.map(|status| ProcessExit {
                code: status.code(),
            })
        })
    }

    fn wait(&mut self) -> io::Result<ProcessExit> {
        self.child.wait().map(|status| ProcessExit {
            code: status.code(),
        })
    }

    fn terminate(&mut self) {
        self.process_tree.kill(&mut self.child);
    }

    fn release(&mut self) {
        self.process_tree.release();
    }
}

impl Drop for LinuxSandboxProcess {
    fn drop(&mut self) {
        match self.child.try_wait() {
            Ok(Some(_)) => self.process_tree.release(),
            Ok(None) | Err(_) => {
                self.process_tree.kill(&mut self.child);
                let _ = self.child.wait();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Read;

    fn spawn_process_load_job(
        backend: &LinuxSandboxBackend,
        shell: &Path,
        sleep: &Path,
        requested_children: usize,
        job_id: &str,
    ) -> (tempfile::TempDir, Box<dyn SandboxProcess>) {
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let script = "n=0; while [ \"$n\" -lt \"$1\" ]; do \"$2\" 30 >/dev/null 2>&1 & n=$((n+1)); done; jobs -p > /tmp/.delta-job-pids; count=0; while IFS= read -r pid; do [ -n \"$pid\" ] || continue; count=$((count+1)); kill \"$pid\" 2>/dev/null || true; done < /tmp/.delta-job-pids; printf 'JOB_COUNT=%s\\n' \"$count\"";
        let job = CapabilityJob::new("test.worker", job_id, serde_json::json!({}))
            .workspace(workspace.to_string_lossy().to_string())
            .grants(crate::capability::CapabilityGrants {
                read_roots: vec![workspace.to_string_lossy().to_string()],
                exec: true,
                ..Default::default()
            });
        let spec = SandboxProcessSpec {
            program: shell.to_path_buf(),
            arguments: vec![
                OsString::from("-c"),
                OsString::from(script),
                OsString::from("delta-process-count-test"),
                OsString::from(requested_children.to_string()),
                sleep.as_os_str().to_os_string(),
            ],
            environment: Vec::new(),
            current_dir: Some(workspace),
            bootstrap_read_paths: vec![shell.to_path_buf(), sleep.to_path_buf()],
        };
        (temp, backend.spawn(&job, spec).unwrap())
    }

    fn completed_process_count(mut process: Box<dyn SandboxProcess>) -> usize {
        let mut stdout = String::new();
        process
            .take_stdout()
            .unwrap()
            .read_to_string(&mut stdout)
            .unwrap();
        let status = process.wait().unwrap();
        assert_eq!(status.code, Some(0), "sandbox process probe: {stdout}");
        stdout
            .lines()
            .find_map(|line| line.strip_prefix("JOB_COUNT=")?.parse().ok())
            .expect("process-count probe should report its started children")
    }

    #[test]
    fn process_count_limit_fails_closed_for_root_uid() {
        assert!(!process_count_limit_enforceable(0));
        assert!(process_count_limit_enforceable(1000));
    }

    #[test]
    fn process_limit_wrapper_preserves_argv_and_does_not_fork_before_exec() {
        for option in ["-u", "-p"] {
            let command = process_limited_command(
                Path::new("/tmp/worker with spaces"),
                vec![OsString::from("--arg"), OsString::from("two words")],
                option,
            );
            assert_eq!(command[0], OsString::from("-c"));
            assert_eq!(command[2], OsString::from("delta-process-limit"));
            assert_eq!(command[3], OsString::from(option));
            assert_eq!(command[4], OsString::from("/tmp/worker with spaces"));
            assert_eq!(command[5], OsString::from("--arg"));
            assert_eq!(command[6], OsString::from("two words"));
            let script = command[1].to_string_lossy();
            assert!(script.contains("ulimit -H \"$option\""));
            assert!(script.contains("ulimit -S \"$option\""));
            assert!(script.contains("ulimit -H \"$option\" \"$hard\""));
            assert!(script.contains("ulimit -S \"$option\" \"$soft\""));
            assert!(
                !script.contains("$("),
                "the launcher must work under no-fork seccomp"
            );
        }
    }

    #[test]
    fn network_and_broad_filesystem_grants_fail_closed() {
        let mut job = CapabilityJob::new("test.worker", "job-network", serde_json::json!({}));
        job.grants.network.push("https://example.com".to_string());
        let spec = SandboxProcessSpec {
            program: PathBuf::from("/bin/sh"),
            arguments: Vec::new(),
            environment: Vec::new(),
            current_dir: None,
            bootstrap_read_paths: Vec::new(),
        };
        assert!(prepare_mount_plan(&job, &spec)
            .unwrap_err()
            .contains("cannot honor target-scoped network grants"));

        job.grants.network.clear();
        job.grants.read_roots.push("/".to_string());
        assert!(prepare_mount_plan(&job, &spec)
            .unwrap_err()
            .contains("broad host directories"));
    }

    #[test]
    fn working_directory_must_resolve_inside_a_capability_grant() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let mut job = CapabilityJob::new("test.worker", "job-cwd", serde_json::json!({}));
        job.grants
            .read_roots
            .push(workspace.path().to_string_lossy().to_string());
        let spec = SandboxProcessSpec {
            program: PathBuf::from("/bin/sh"),
            arguments: Vec::new(),
            environment: Vec::new(),
            current_dir: Some(outside.path().to_path_buf()),
            bootstrap_read_paths: Vec::new(),
        };

        assert!(prepare_mount_plan(&job, &spec)
            .unwrap_err()
            .contains("outside capability grants"));
    }

    #[test]
    fn a_worker_without_exec_gets_a_seccomp_filter() {
        let filter = create_no_child_process_filter().unwrap();
        let mut filter_bytes = Vec::new();
        File::try_clone(&filter)
            .unwrap()
            .read_to_end(&mut filter_bytes)
            .unwrap();
        assert!(filter_bytes.len() >= 8 * 6);
        let arch_jump = &filter_bytes[8..16];
        assert_eq!(u16::from_ne_bytes([arch_jump[0], arch_jump[1]]), 0x15);
        assert_eq!(
            arch_jump[2], 1,
            "native architecture must skip the kill instruction"
        );
        assert_eq!(
            arch_jump[3], 0,
            "unknown architecture must reach the kill instruction"
        );
    }

    #[test]
    fn bwrap_enforces_workspace_read_and_write_grants_when_available() {
        let Some(backend) = LinuxSandboxBackend::discover() else {
            eprintln!(
                "skipping Bubblewrap integration check: trusted bwrap namespaces are unavailable"
            );
            return;
        };

        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        let writable = workspace.join("output");
        fs::create_dir_all(&writable).unwrap();
        let readable = workspace.join("input.txt");
        fs::write(&readable, "allowed\n").unwrap();
        let outside = temp.path().join("outside.txt");
        fs::write(&outside, "secret\n").unwrap();
        let shell = [Path::new("/bin/sh"), Path::new("/usr/bin/sh")]
            .into_iter()
            .find(|path| path.is_file())
            .expect("Linux shell is installed");
        let script = "IFS= read -r input < \"$1\" || exit 11; [ \"$input\" = allowed ] || exit 12; printf 'written\\n' > \"$2\" || exit 13; if IFS= read -r secret < \"$3\" 2>/dev/null; then exit 14; fi; if printf 'blocked\\n' > \"$1\" 2>/dev/null; then exit 15; fi; /usr/bin/true 2>/dev/null && exit 16; printf 'ok\\n'";
        let job = CapabilityJob::new("test.worker", "job-isolation", serde_json::json!({}))
            .workspace(workspace.to_string_lossy().to_string())
            .grants(crate::capability::CapabilityGrants {
                read_roots: vec![workspace.to_string_lossy().to_string()],
                write_roots: vec![writable.to_string_lossy().to_string()],
                exec: false,
                ..Default::default()
            });
        let spec = SandboxProcessSpec {
            program: shell.to_path_buf(),
            arguments: vec![
                OsString::from("-c"),
                OsString::from(script),
                OsString::from("delta-sandbox-test"),
                readable.as_os_str().to_os_string(),
                writable.join("result.txt").into_os_string(),
                outside.clone().into_os_string(),
            ],
            environment: Vec::new(),
            current_dir: Some(workspace.clone()),
            bootstrap_read_paths: vec![shell.to_path_buf()],
        };
        let mut process = backend.spawn(&job, spec).unwrap();
        let mut stdout = String::new();
        process
            .take_stdout()
            .unwrap()
            .read_to_string(&mut stdout)
            .unwrap();
        let status = process.wait().unwrap();
        assert_eq!(status.code, Some(0), "sandbox output: {stdout}");
        assert!(stdout.contains("ok"));
        assert_eq!(
            fs::read_to_string(writable.join("result.txt")).unwrap(),
            "written\n"
        );
        assert_eq!(fs::read_to_string(readable).unwrap(), "allowed\n");
        assert_eq!(fs::read_to_string(outside).unwrap(), "secret\n");
    }

    #[test]
    fn bwrap_process_limits_are_per_job_and_cannot_be_exceeded_when_available() {
        let Some(backend) = LinuxSandboxBackend::discover() else {
            eprintln!(
                "skipping Bubblewrap process-limit check: trusted bwrap namespaces are unavailable"
            );
            return;
        };
        let shell = locate_sandbox_shell()
            .expect("the sandbox probe requires Bash or Dash")
            .0;
        let sleep = [Path::new("/usr/bin/sleep"), Path::new("/bin/sleep")]
            .into_iter()
            .find(|path| trusted_system_binary(path))
            .expect("a trusted sleep binary is installed");

        let (pressure_workspace, pressure_job) = spawn_process_load_job(
            &backend,
            &shell,
            sleep,
            MAX_JOB_PROCESSES as usize + 16,
            "job-process-limit-pressure",
        );
        let pressure_count = completed_process_count(pressure_job);
        drop(pressure_workspace);
        assert!(pressure_count > 0);
        assert!(
            pressure_count <= MAX_JOB_PROCESSES as usize,
            "one job started {pressure_count} children despite the {} process limit",
            MAX_JOB_PROCESSES
        );

        let (workspace_a, job_a) =
            spawn_process_load_job(&backend, &shell, sleep, 40, "job-process-limit-a");
        let (workspace_b, job_b) =
            spawn_process_load_job(&backend, &shell, sleep, 40, "job-process-limit-b");
        let count_a = completed_process_count(job_a);
        let count_b = completed_process_count(job_b);
        drop((workspace_a, workspace_b));
        assert_eq!(
            count_a, 40,
            "first job should receive its independent quota"
        );
        assert_eq!(
            count_b, 40,
            "second job should receive its independent quota"
        );
    }
}
