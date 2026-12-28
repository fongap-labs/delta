//! Windows process isolation using an AppContainer token and a per-job ACL SID.
//!
//! No network capabilities are added. Workspace access is granted to a unique
//! package SID for the lifetime of the job and revoked when its process tree is
//! gone. The process is created suspended and assigned to a bounded Job Object
//! before its first instruction runs.

use std::collections::BTreeMap;
use std::ffi::{c_void, OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    GetLastError, LocalFree, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, HLOCAL,
    WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSidToSidW, GetNamedSecurityInfoW, SetEntriesInAclW,
    SetNamedSecurityInfoW, EXPLICIT_ACCESS_W, GRANT_ACCESS, NO_MULTIPLE_TRUSTEE, REVOKE_ACCESS,
    SE_FILE_OBJECT, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, GetAppContainerFolderPath,
};
use windows_sys::Win32::Security::{
    AclSizeInformation, EqualSid, FreeSid, GetAclInformation, IsValidAcl, IsValidSid, ACL,
    ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION, PSID, SECURITY_ATTRIBUTES,
    SECURITY_CAPABILITIES, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_DELETE_CHILD, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_TRAVERSE,
};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_JOB_TIME,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::SystemServices::ACCESS_ALLOWED_ACE_TYPE;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
    InitializeProcThreadAttributeList, ResumeThread, UpdateProcThreadAttribute,
    WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

use super::abi::CapabilityJob;
use super::registry::{ProcessExit, SandboxBackend, SandboxProcess, SandboxProcessSpec};

const JOB_MEMORY_LIMIT: usize = 2 * 1024 * 1024 * 1024;
const ACTIVE_PROCESS_LIMIT: u32 = 64;
const WINDOWS_TICKS_PER_SECOND: u64 = 10_000_000;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

pub(crate) struct WindowsSandboxBackend;

impl SandboxBackend for WindowsSandboxBackend {
    fn spawn(
        &self,
        job: &CapabilityJob,
        spec: SandboxProcessSpec,
    ) -> Result<Box<dyn SandboxProcess>, String> {
        if !job.grants.network.is_empty() {
            return Err(
                "Windows AppContainer backend does not yet implement target-scoped network grants; refusing network access"
                    .to_string(),
            );
        }
        if !spec.program.is_absolute() {
            return Err("sandboxed executable path must be absolute".to_string());
        }

        let profile = AppContainerProfile::create()?;
        let temp = PrivateTempDir::create_under(&profile.folder.join("Temp"), "delta-cap")?;
        let mut spec = spec;
        let powershell_modules = stage_powershell_modules(&spec)?;
        if let Some(modules) = powershell_modules.as_ref() {
            let module_path = modules.path().join("Modules");
            spec.environment
                .retain(|(name, _)| !name.to_string_lossy().eq_ignore_ascii_case("PSModulePath"));
            spec.environment.push((
                OsString::from("PSModulePath"),
                module_path.as_os_str().to_os_string(),
            ));
            spec.bootstrap_read_paths.push(module_path);
        }
        let acl_grants = AclGrants::apply(job, &spec, temp.path(), profile.sid)?;
        let working_directory = match spec.current_dir.as_deref() {
            Some(path) => {
                let canonical = canonical_local_path(path)?;
                if !path_is_granted(&canonical, &job.grants.read_roots)
                    && !path_is_granted(&canonical, &job.grants.write_roots)
                {
                    return Err(format!(
                        "sandbox working directory is outside the capability grants: {}",
                        canonical.display()
                    ));
                }
                canonical
            }
            None => temp.path().to_path_buf(),
        };

        let process = spawn_appcontainer_process(
            job,
            &spec,
            &working_directory,
            temp.path(),
            &profile.folder,
            profile.sid,
        )?;

        Ok(Box::new(WindowsSandboxProcess {
            process: process.process,
            job: process.job,
            stdin: Some(process.stdin),
            stdout: Some(process.stdout),
            stderr: Some(process.stderr),
            acl_grants: Some(acl_grants),
            powershell_modules,
            profile: Some(profile),
            temp: Some(temp),
            released: false,
        }))
    }
}

struct AppContainerProfile {
    name: Vec<u16>,
    sid: *mut c_void,
    folder: PathBuf,
}

// This unique SID is only used by this value and follows it when ownership is
// transferred to the runner thread. The profile is never accessed concurrently.
unsafe impl Send for AppContainerProfile {}

impl AppContainerProfile {
    fn create() -> Result<Self, String> {
        let name = wide(&format!("Delta.Cap.{}", uuid::Uuid::new_v4().simple()));
        let display_name = wide("Delta capability");
        let description = wide("Ephemeral isolated Delta capability process");
        let mut sid = null_mut();
        // SAFETY: all strings are NUL-terminated and `sid` points to writable
        // storage. No capabilities are requested, which keeps networking off.
        let result = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                display_name.as_ptr(),
                description.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        };
        if result < 0 || sid.is_null() {
            return Err(format!(
                "creating Windows AppContainer profile failed (HRESULT 0x{:08x})",
                result as u32
            ));
        }
        let mut sid_string = null_mut();
        // SAFETY: the returned SID string is allocated by Windows and freed below.
        if unsafe { ConvertSidToStringSidW(sid, &mut sid_string) } == 0 {
            unsafe {
                FreeSid(sid);
                DeleteAppContainerProfile(name.as_ptr());
            }
            return Err(last_error("converting AppContainer SID to text"));
        }
        let mut folder_string = null_mut();
        // SAFETY: the SID string and output pointer are valid for this call.
        let folder_result = unsafe { GetAppContainerFolderPath(sid_string, &mut folder_string) };
        let folder = if folder_result >= 0 && !folder_string.is_null() {
            let mut length = 0usize;
            unsafe {
                while *folder_string.add(length) != 0 {
                    length += 1;
                }
                PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(
                    folder_string,
                    length,
                )))
            }
        } else {
            PathBuf::new()
        };
        unsafe {
            LocalFree(sid_string as HLOCAL);
            if !folder_string.is_null() {
                CoTaskMemFree(folder_string.cast());
            }
        }
        if folder_result < 0 || folder.as_os_str().is_empty() {
            unsafe {
                FreeSid(sid);
                DeleteAppContainerProfile(name.as_ptr());
            }
            return Err(format!(
                "resolving AppContainer profile folder failed (HRESULT 0x{:08x})",
                folder_result as u32
            ));
        }
        Ok(Self { name, sid, folder })
    }
}

impl Drop for AppContainerProfile {
    fn drop(&mut self) {
        if !self.sid.is_null() {
            // SAFETY: this SID was allocated by CreateAppContainerProfile.
            unsafe {
                FreeSid(self.sid);
            }
            self.sid = null_mut();
        }
        // SAFETY: `name` is the unique profile created by this value.
        unsafe {
            DeleteAppContainerProfile(self.name.as_ptr());
        }
    }
}

struct PrivateTempDir(Option<PathBuf>);

impl PrivateTempDir {
    fn create_under(parent: &Path, prefix: &str) -> Result<Self, String> {
        fs::create_dir_all(parent)
            .map_err(|error| format!("creating AppContainer temp root failed: {error}"))?;
        let path = parent.join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).map_err(|error| {
            format!("creating private capability temp directory failed: {error}")
        })?;
        let canonical = match path.canonicalize() {
            Ok(path) => path,
            Err(error) => {
                let _ = fs::remove_dir_all(&path);
                return Err(format!("resolving private temp directory failed: {error}"));
            }
        };
        Ok(Self(Some(canonical)))
    }

    fn path(&self) -> &Path {
        self.0
            .as_deref()
            .expect("private temp directory is present")
    }
}

impl Drop for PrivateTempDir {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_dir_all(path);
        }
    }
}

struct AclGrants {
    sid: *mut c_void,
    paths: Vec<PathBuf>,
}

// The SID is owned by the paired AppContainerProfile. AclGrants is moved with
// that profile and only used serially during grant setup and cleanup.
unsafe impl Send for AclGrants {}

impl AclGrants {
    fn apply(
        job: &CapabilityJob,
        spec: &SandboxProcessSpec,
        temp_dir: &Path,
        sid: *mut c_void,
    ) -> Result<Self, String> {
        let mut this = Self {
            sid,
            paths: Vec::new(),
        };
        for root in &job.grants.read_roots {
            this.grant_path(Path::new(root), FILE_GENERIC_READ | FILE_GENERIC_EXECUTE)?;
        }
        for root in &job.grants.write_roots {
            this.grant_path(
                Path::new(root),
                FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | FILE_DELETE_CHILD,
            )?;
        }
        if let Some(staging_dir) = &job.artifact_staging_dir {
            let staging = Path::new(staging_dir);
            if staging.exists() && path_is_granted(staging, &job.grants.write_roots) {
                this.grant_path(
                    staging,
                    FILE_GENERIC_READ
                        | FILE_GENERIC_WRITE
                        | FILE_GENERIC_EXECUTE
                        | FILE_DELETE_CHILD,
                )?;
            }
        }
        for path in &spec.bootstrap_read_paths {
            if is_system_path(path) {
                // System ACLs are never changed. PowerShell modules are staged
                // into a private read-only directory with this job's SID.
                continue;
            }
            this.grant_path(path, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE)?;
        }
        this.grant_path(
            temp_dir,
            FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | FILE_DELETE_CHILD,
        )?;
        Ok(this)
    }

    fn grant_path(&mut self, path: &Path, access: u32) -> Result<(), String> {
        let target = canonical_local_path(path)?;
        let metadata = fs::metadata(&target).map_err(|error| {
            format!(
                "checking sandbox grant path {} failed: {error}",
                target.display()
            )
        })?;
        // AppContainer tokens do not carry SeChangeNotifyPrivilege, so granting
        // the leaf alone is insufficient when its parent directories deny
        // traversal. Add traverse-only ACEs to each non-system ancestor; data
        // access remains limited to the explicit grant root and its children.
        let mut ancestor = target.parent();
        while let Some(path) = ancestor {
            if is_volume_root(path) || is_system_path(path) {
                break;
            }
            let parent = fs::metadata(path).map_err(|error| {
                format!(
                    "checking sandbox grant ancestor {} failed: {error}",
                    path.display()
                )
            })?;
            if !parent.is_dir() {
                return Err(format!(
                    "sandbox grant ancestor is not a directory: {}",
                    path.display()
                ));
            }
            if !ancestor_is_traversable(path, self.sid) {
                self.add_acl(path, FILE_TRAVERSE, false)?;
            }
            ancestor = path.parent();
        }
        let should_inherit = metadata.is_dir();
        self.add_acl(&target, access, should_inherit)
    }

    fn add_acl(&mut self, path: &Path, access: u32, should_inherit: bool) -> Result<(), String> {
        let path = path.to_path_buf();
        update_acl(&path, self.sid, access, should_inherit, GRANT_ACCESS)?;
        if !self.paths.contains(&path) {
            self.paths.push(path);
        }
        Ok(())
    }
}

impl Drop for AclGrants {
    fn drop(&mut self) {
        for path in self.paths.iter().rev() {
            let _ = update_acl(path, self.sid, 0, false, REVOKE_ACCESS);
        }
    }
}

/// Whether this DACL already lets one of `trustees` traverse the directory.
///
/// AppContainer tokens carry the package SID and ALL APPLICATION PACKAGES (and
/// Everyone on most systems), so a directory that already grants traverse to one
/// of them needs no extra ACE. Not mutating shared ancestors matters twice: the
/// write can block for minutes behind an ACL filter, and every added ACE must be
/// revoked later.
///
/// # Safety
/// `acl` must be null or point to a live, initialized Windows ACL allocation
/// that is not modified during this call. Each trustee must be a live valid SID.
unsafe fn acl_grants_traverse(acl: *const ACL, trustees: &[PSID]) -> bool {
    if acl.is_null() || unsafe { IsValidAcl(acl) } == 0 {
        return false;
    }
    let mut info = ACL_SIZE_INFORMATION {
        AceCount: 0,
        AclBytesInUse: 0,
        AclBytesFree: 0,
    };
    // SAFETY: the caller owns a live validated ACL; info is a writable local.
    if unsafe {
        GetAclInformation(
            acl,
            std::ptr::addr_of_mut!(info).cast(),
            std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    } == 0
    {
        return false;
    }
    let used = info.AclBytesInUse as usize;
    let header_size = std::mem::size_of::<ACL>();
    if used < header_size || used > usize::from(u16::MAX) {
        return false;
    }
    // SAFETY: the successful ACL size query bounds the initialized bytes in
    // the caller-owned ACL. The allocation stays alive and unmodified here.
    let bytes = unsafe { std::slice::from_raw_parts(acl.cast::<u8>(), used) };
    let Some(entries) = bytes.get(header_size..) else {
        return false;
    };
    // SAFETY: trustees remain live and valid by this function's contract.
    unsafe { acl_entries_grant_traverse(entries, info.AceCount, trustees) }
}

/// Parse only bounded ACE bytes. Never cast an arbitrary ACE to a larger Rust
/// struct: different ACE types and SIDs have different sizes.
/// # Safety
/// Each trustee must be a live valid SID for the duration of the call.
unsafe fn acl_entries_grant_traverse(mut entries: &[u8], count: u32, trustees: &[PSID]) -> bool {
    const ACE_HEADER_SIZE: usize = 4;
    const MASK_END: usize = 8;
    const SID_HEADER_SIZE: usize = 8;
    let mut granted = false;
    for _ in 0..count {
        let Some(header) = entries.get(..ACE_HEADER_SIZE) else {
            return false;
        };
        let size = usize::from(u16::from_le_bytes([header[2], header[3]]));
        if size < ACE_HEADER_SIZE || size % 4 != 0 {
            return false;
        }
        let Some(ace) = entries.get(..size) else {
            return false;
        };
        entries = &entries[size..];
        if u32::from(header[0]) != ACCESS_ALLOWED_ACE_TYPE {
            continue;
        }
        let Some(mask) = ace.get(ACE_HEADER_SIZE..MASK_END) else {
            return false;
        };
        let mask = u32::from_le_bytes([mask[0], mask[1], mask[2], mask[3]]);
        let Some(sid_bytes) = ace.get(MASK_END..) else {
            return false;
        };
        if sid_bytes.len() < SID_HEADER_SIZE {
            return false;
        }
        let sid_size = SID_HEADER_SIZE + usize::from(sid_bytes[1]) * 4;
        if sid_size > sid_bytes.len() || sid_bytes.as_ptr().align_offset(4) != 0 {
            return false;
        }
        let sid = sid_bytes.as_ptr().cast_mut().cast();
        // SAFETY: SID header and its variable-length subauthorities are fully
        // inside this ACE, DWORD-aligned, and remain alive for both API calls.
        if unsafe { IsValidSid(sid) } == 0 {
            return false;
        }
        if mask & FILE_TRAVERSE != 0
            && trustees.iter().any(|trustee| {
                // SAFETY: checked SID and caller-owned valid trustees; no writes.
                (unsafe { EqualSid(sid, *trustee) }) != 0
            })
        {
            granted = true;
        }
    }
    // A malformed/trailing entry must not cause an optimistic early success.
    granted && entries.is_empty()
}

/// Whether the directory already grants traverse to this sandbox token.
/// Reads only; any failure answers `false` so the caller keeps the old
/// grant-an-ACE behaviour.
fn ancestor_is_traversable(path: &Path, sid: PSID) -> bool {
    let mut trustees: Vec<PSID> = vec![sid];
    let mut allocated: Vec<HLOCAL> = Vec::new();
    // The well-known SIDs an AppContainer token is expected to carry.
    for text in ["S-1-1-0", "S-1-15-2-1"] {
        let text = wide(text);
        let mut raw = null_mut();
        // SAFETY: the string is NUL-terminated and `raw` is a valid output.
        if unsafe { ConvertStringSidToSidW(text.as_ptr(), &mut raw) } != 0 && !raw.is_null() {
            trustees.push(raw);
            allocated.push(raw as HLOCAL);
        }
    }
    let path_wide = wide_os(path.as_os_str());
    let mut acl = null_mut();
    let mut descriptor = null_mut();
    // SAFETY: the path is NUL-terminated and the outputs are valid locals.
    let status = unsafe {
        GetNamedSecurityInfoW(
            path_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        )
    };
    // SAFETY: on success the descriptor owns the ACL until LocalFree below;
    // every trustee was supplied by the caller or allocated above.
    let granted = status == 0 && unsafe { acl_grants_traverse(acl, &trustees) };
    unsafe {
        if !descriptor.is_null() {
            LocalFree(descriptor as HLOCAL);
        }
        for raw in allocated {
            LocalFree(raw);
        }
    }
    granted
}

fn update_acl(
    path: &Path,
    sid: *mut c_void,
    access: u32,
    should_inherit: bool,
    mode: i32,
) -> Result<(), String> {
    let path_wide = wide_os(path.as_os_str());
    let mut old_acl = null_mut();
    let mut security_descriptor = null_mut();
    // SAFETY: the path buffer is NUL-terminated and outputs point to writable
    // local variables. Windows allocates the descriptor with LocalAlloc.
    let status = unsafe {
        GetNamedSecurityInfoW(
            path_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut old_acl,
            null_mut(),
            &mut security_descriptor,
        )
    };
    if status != 0 {
        return Err(format!(
            "reading ACL for {} failed (Windows error {status})",
            path.display()
        ));
    }

    let explicit = EXPLICIT_ACCESS_W {
        grfAccessPermissions: access,
        grfAccessMode: mode,
        grfInheritance: if should_inherit {
            SUB_CONTAINERS_AND_OBJECTS_INHERIT
        } else {
            0
        },
        Trustee: TRUSTEE_W {
            pMultipleTrustee: null_mut(),
            MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_UNKNOWN,
            ptstrName: sid.cast(),
        },
    };
    let mut new_acl = null_mut();
    // SAFETY: `explicit` and `old_acl` remain valid for the duration of the call.
    let acl_status = unsafe { SetEntriesInAclW(1, &explicit, old_acl, &mut new_acl) };
    if acl_status != 0 {
        unsafe {
            if !security_descriptor.is_null() {
                LocalFree(security_descriptor as HLOCAL);
            }
        }
        return Err(format!(
            "building ACL for {} failed (Windows error {acl_status})",
            path.display()
        ));
    }

    // SAFETY: `new_acl` is the ACL returned by SetEntriesInAclW; the call copies
    // it onto the named file-system object before this allocation is released.
    let set_status = unsafe {
        SetNamedSecurityInfoW(
            path_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            new_acl,
            null_mut(),
        )
    };
    unsafe {
        if !new_acl.is_null() {
            LocalFree(new_acl as HLOCAL);
        }
        if !security_descriptor.is_null() {
            LocalFree(security_descriptor as HLOCAL);
        }
    }
    if set_status != 0 {
        return Err(format!(
            "applying ACL for {} failed (Windows error {set_status})",
            path.display()
        ));
    }
    Ok(())
}

struct SpawnedProcess {
    process: OwnedHandle,
    job: OwnedHandle,
    stdin: File,
    stdout: File,
    stderr: File,
}

fn spawn_appcontainer_process(
    job: &CapabilityJob,
    spec: &SandboxProcessSpec,
    working_directory: &Path,
    temp_dir: &Path,
    profile_folder: &Path,
    appcontainer_sid: *mut c_void,
) -> Result<SpawnedProcess, String> {
    let (child_stdin, parent_stdin) = pipe()?;
    let (parent_stdout, child_stdout) = pipe()?;
    let (parent_stderr, child_stderr) = pipe()?;
    make_noninheritable(&parent_stdin)?;
    make_noninheritable(&parent_stdout)?;
    make_noninheritable(&parent_stderr)?;

    let mut environment = BTreeMap::<String, (String, OsString)>::new();
    for (name, value) in &spec.environment {
        let name = name.to_string_lossy().into_owned();
        if name.is_empty() || name.contains('=') || name.contains('\0') {
            return Err("sandbox environment contains an invalid variable name".to_string());
        }
        environment.insert(name.to_ascii_uppercase(), (name, value.clone()));
    }
    environment.insert(
        "TEMP".to_string(),
        ("TEMP".to_string(), temp_dir.as_os_str().to_os_string()),
    );
    environment.insert(
        "TMP".to_string(),
        ("TMP".to_string(), temp_dir.as_os_str().to_os_string()),
    );
    environment.insert(
        "LOCALAPPDATA".to_string(),
        (
            "LOCALAPPDATA".to_string(),
            profile_folder.as_os_str().to_os_string(),
        ),
    );
    let environment_block = environment_block(&environment)?;

    let mut attributes_size = 0usize;
    // SAFETY: the first call is the documented size query (null list).
    unsafe {
        InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut attributes_size);
    }
    if attributes_size == 0 {
        return Err(last_error("sizing process attribute list"));
    }
    let mut attributes_storage = vec![0usize; attributes_size.div_ceil(size_of::<usize>())];
    let attributes = attributes_storage.as_mut_ptr().cast();
    // SAFETY: the aligned backing storage has the size returned by the size query.
    if unsafe { InitializeProcThreadAttributeList(attributes, 2, 0, &mut attributes_size) } == 0 {
        return Err(last_error("initializing process attribute list"));
    }
    struct AttributeListGuard(*mut c_void);
    impl Drop for AttributeListGuard {
        fn drop(&mut self) {
            unsafe { DeleteProcThreadAttributeList(self.0.cast()) }
        }
    }
    let _attributes_guard = AttributeListGuard(attributes);

    let inherited_handles = [
        child_stdin.as_raw_handle() as HANDLE,
        child_stdout.as_raw_handle() as HANDLE,
        child_stderr.as_raw_handle() as HANDLE,
    ];
    // SAFETY: handles are valid, inheritable pipe ends held until process creation.
    if unsafe {
        UpdateProcThreadAttribute(
            attributes,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            inherited_handles.as_ptr().cast(),
            size_of_val(&inherited_handles),
            null_mut(),
            null(),
        )
    } == 0
    {
        return Err(last_error("setting inherited pipe handles"));
    }

    let security_capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: appcontainer_sid,
        Capabilities: null_mut(),
        CapabilityCount: 0,
        Reserved: 0,
    };
    // SAFETY: `security_capabilities` remains alive until CreateProcessW returns.
    if unsafe {
        UpdateProcThreadAttribute(
            attributes,
            0,
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
            (&security_capabilities as *const SECURITY_CAPABILITIES).cast(),
            size_of::<SECURITY_CAPABILITIES>(),
            null_mut(),
            null(),
        )
    } == 0
    {
        return Err(last_error("setting AppContainer process token"));
    }

    let program_wide = wide_os(spec.program.as_os_str());
    let mut command_line = command_line(spec.program.as_os_str(), &spec.arguments);
    let working_directory = wide_os(working_directory.as_os_str());
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = child_stdin.as_raw_handle() as HANDLE;
    startup.StartupInfo.hStdOutput = child_stdout.as_raw_handle() as HANDLE;
    startup.StartupInfo.hStdError = child_stderr.as_raw_handle() as HANDLE;
    startup.lpAttributeList = attributes;
    let mut process_info = PROCESS_INFORMATION::default();
    let creation_flags = CREATE_SUSPENDED
        | CREATE_UNICODE_ENVIRONMENT
        | EXTENDED_STARTUPINFO_PRESENT
        | CREATE_NO_WINDOW;
    // SAFETY: all strings and structures are valid for the synchronous API call;
    // only the three explicitly listed pipe handles are inherited.
    let created = unsafe {
        CreateProcessW(
            program_wide.as_ptr(),
            command_line.as_mut_ptr(),
            null(),
            null(),
            1,
            creation_flags,
            environment_block.as_ptr().cast(),
            working_directory.as_ptr(),
            &startup.StartupInfo,
            &mut process_info,
        )
    };
    if created == 0 {
        return Err(last_error("creating AppContainer process"));
    }
    // Parent copies of the child-side pipe handles close at this point.
    drop(child_stdin);
    drop(child_stdout);
    drop(child_stderr);
    // SAFETY: process_info handles were just returned by CreateProcessW.
    let process = unsafe { OwnedHandle::from_raw_handle(process_info.hProcess as RawHandle) };
    let thread = unsafe { OwnedHandle::from_raw_handle(process_info.hThread as RawHandle) };

    // A breakaway child cannot race ahead before it has joined the kill-on-close
    // job. Assignment failure always terminates the suspended process.
    // SAFETY: CreateJobObjectW returns a new job handle on success.
    let job_handle = unsafe { CreateJobObjectW(null(), null()) };
    if job_handle.is_null() {
        unsafe {
            windows_sys::Win32::System::Threading::TerminateProcess(
                process.as_raw_handle() as HANDLE,
                1,
            )
        };
        return Err(last_error("creating process Job Object"));
    }
    let process_job = unsafe { OwnedHandle::from_raw_handle(job_handle as RawHandle) };
    if let Err(error) = configure_job_object(
        process_job.as_raw_handle() as HANDLE,
        job.timeout_secs,
        job.grants.exec,
    ) {
        unsafe {
            windows_sys::Win32::System::Threading::TerminateProcess(
                process.as_raw_handle() as HANDLE,
                1,
            )
        };
        unsafe {
            WaitForSingleObject(
                process.as_raw_handle() as HANDLE,
                windows_sys::Win32::System::Threading::INFINITE,
            );
        }
        return Err(error);
    }
    // SAFETY: both handles are live and owned above.
    if unsafe {
        AssignProcessToJobObject(
            process_job.as_raw_handle() as HANDLE,
            process.as_raw_handle() as HANDLE,
        )
    } == 0
    {
        unsafe {
            windows_sys::Win32::System::Threading::TerminateProcess(
                process.as_raw_handle() as HANDLE,
                1,
            )
        };
        unsafe {
            WaitForSingleObject(
                process.as_raw_handle() as HANDLE,
                windows_sys::Win32::System::Threading::INFINITE,
            );
        }
        return Err(last_error("assigning process to Job Object"));
    }
    // SAFETY: suspended primary thread returned by CreateProcessW is owned above.
    if unsafe { ResumeThread(thread.as_raw_handle() as HANDLE) } == u32::MAX {
        unsafe { TerminateJobObject(process_job.as_raw_handle() as HANDLE, 1) };
        return Err(last_error("resuming sandbox process"));
    }

    Ok(SpawnedProcess {
        process,
        job: process_job,
        stdin: parent_stdin.into(),
        stdout: parent_stdout.into(),
        stderr: parent_stderr.into(),
    })
}

fn pipe() -> Result<(OwnedHandle, OwnedHandle), String> {
    let mut read = null_mut();
    let mut write = null_mut();
    let security = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    // SAFETY: pointers refer to writable outputs and a valid attributes struct.
    if unsafe { CreatePipe(&mut read, &mut write, &security, 0) } == 0 {
        return Err(last_error("creating worker pipes"));
    }
    let read = unsafe { OwnedHandle::from_raw_handle(read as RawHandle) };
    let write = unsafe { OwnedHandle::from_raw_handle(write as RawHandle) };
    Ok((read, write))
}

fn make_noninheritable(handle: &OwnedHandle) -> Result<(), String> {
    // SAFETY: `handle` is a live pipe handle; clearing inheritance prevents
    // the process from receiving the parent end of its standard streams.
    if unsafe { SetHandleInformation(handle.as_raw_handle() as HANDLE, HANDLE_FLAG_INHERIT, 0) }
        == 0
    {
        return Err(last_error("restricting pipe handle inheritance"));
    }
    Ok(())
}

fn environment_block(
    environment: &BTreeMap<String, (String, OsString)>,
) -> Result<Vec<u16>, String> {
    let mut variables = environment
        .iter()
        .map(|(_, (name, value))| {
            if value.encode_wide().any(|unit| unit == 0) {
                return Err("sandbox environment contains a NUL character".to_string());
            }
            let mut entry = name.encode_utf16().collect::<Vec<_>>();
            entry.push(b'=' as u16);
            entry.extend(value.encode_wide());
            Ok(entry)
        })
        .collect::<Result<Vec<_>, String>>()?;
    variables.sort();
    let mut block = Vec::new();
    for variable in variables {
        block.extend(variable);
        block.push(0);
    }
    block.push(0);
    if environment.is_empty() {
        block.push(0);
    }
    Ok(block)
}

fn command_line(program: &OsStr, arguments: &[OsString]) -> Vec<u16> {
    let mut line = quote_argument(program);
    for argument in arguments {
        line.push(b' ' as u16);
        line.extend(quote_argument(argument));
    }
    line.push(0);
    line
}

fn quote_argument(argument: &OsStr) -> Vec<u16> {
    let value = argument.encode_wide().collect::<Vec<_>>();
    let must_quote = value.is_empty()
        || value
            .iter()
            .any(|unit| matches!(*unit, 0x20 | 0x09 | 0x0a | 0x0b | 0x22));
    if !must_quote {
        return value;
    }
    let mut result = vec![b'"' as u16];
    let mut slashes = 0usize;
    for unit in value {
        if unit == b'\\' as u16 {
            slashes += 1;
        } else if unit == b'"' as u16 {
            result.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2 + 1));
            result.push(unit);
            slashes = 0;
        } else {
            result.extend(std::iter::repeat_n(b'\\' as u16, slashes));
            result.push(unit);
            slashes = 0;
        }
    }
    result.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2));
    result.push(b'"' as u16);
    result
}

fn canonical_local_path(path: &Path) -> Result<PathBuf, String> {
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("resolving sandbox path {} failed: {error}", path.display()))?;
    let rendered = canonical.to_string_lossy().to_ascii_lowercase();
    if rendered.starts_with("\\\\.\\")
        || rendered.starts_with("\\\\?\\unc\\")
        || (rendered.starts_with("\\\\") && !rendered.starts_with("\\\\?\\"))
        || rendered.starts_with("//")
    {
        return Err(format!(
            "network and device paths cannot be granted to AppContainer: {}",
            path.display()
        ));
    }
    if is_volume_root(&canonical) {
        return Err("granting access to a whole volume is not allowed".to_string());
    }
    Ok(canonical)
}

fn is_volume_root(path: &Path) -> bool {
    let mut components = path.components();
    matches!(
        (components.next(), components.next(), components.next()),
        (
            Some(std::path::Component::Prefix(_)),
            Some(std::path::Component::RootDir),
            None
        ) | (Some(std::path::Component::RootDir), None, None)
    )
}

fn is_system_path(path: &Path) -> bool {
    let Some(system_root) = std::env::var_os("SystemRoot") else {
        return false;
    };
    let Ok(path) = path.canonicalize() else {
        return false;
    };
    let Ok(root) = PathBuf::from(system_root).canonicalize() else {
        return false;
    };
    let path = path.to_string_lossy().to_lowercase();
    let root = root
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    path == root
        || path
            .strip_prefix(&root)
            .is_some_and(|suffix| suffix.starts_with(['\\', '/']))
}

fn stage_powershell_modules(spec: &SandboxProcessSpec) -> Result<Option<PrivateTempDir>, String> {
    let is_powershell = spec.program.file_name().is_some_and(|name| {
        name.to_string_lossy()
            .eq_ignore_ascii_case("powershell.exe")
    });
    if !is_powershell {
        return Ok(None);
    }
    let Some(home) = spec.program.parent() else {
        return Ok(None);
    };
    let source = home.join("Modules");
    if !is_system_path(&source) {
        return Ok(None);
    }
    if !source.is_dir() {
        return Err("trusted PowerShell module directory is missing".to_string());
    }

    let modules = PrivateTempDir::create_under(&std::env::temp_dir(), "delta-cap-modules")?;
    let source_root = source
        .canonicalize()
        .map_err(|error| format!("resolving trusted PowerShell modules failed: {error}"))?;
    copy_module_tree(&source_root, &source_root, &modules.path().join("Modules"))?;
    Ok(Some(modules))
}

fn copy_module_tree(source_root: &Path, source: &Path, destination: &Path) -> Result<(), String> {
    fs::create_dir(destination)
        .map_err(|error| format!("creating staged PowerShell module directory failed: {error}"))?;
    let entries = fs::read_dir(source)
        .map_err(|error| format!("reading trusted PowerShell modules failed: {error}"))?;
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("reading PowerShell module entry failed: {error}"))?;
        let source_path = entry.path();
        let metadata = fs::symlink_metadata(&source_path)
            .map_err(|error| format!("inspecting PowerShell module entry failed: {error}"))?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("trusted PowerShell modules contain a reparse point".to_string());
        }
        let canonical = source_path
            .canonicalize()
            .map_err(|error| format!("resolving PowerShell module entry failed: {error}"))?;
        if !canonical.starts_with(source_root) {
            return Err("trusted PowerShell module entry escaped its system directory".to_string());
        }
        let destination_path = destination.join(entry.file_name());
        if metadata.is_dir() {
            copy_module_tree(source_root, &canonical, &destination_path)?;
        } else if metadata.is_file() {
            fs::copy(&canonical, &destination_path)
                .map_err(|error| format!("staging PowerShell module file failed: {error}"))?;
        } else {
            return Err("trusted PowerShell module tree contains an unsupported file".to_string());
        }
    }
    Ok(())
}

fn path_is_granted(path: &Path, roots: &[String]) -> bool {
    let target = path
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    roots.iter().any(|root| {
        let root = Path::new(root)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(root))
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_lowercase();
        target == root
            || target
                .strip_prefix(&root)
                .is_some_and(|rest| rest.starts_with(['\\', '/']))
    })
}

struct WindowsSandboxProcess {
    process: OwnedHandle,
    job: OwnedHandle,
    stdin: Option<File>,
    stdout: Option<File>,
    stderr: Option<File>,
    acl_grants: Option<AclGrants>,
    powershell_modules: Option<PrivateTempDir>,
    profile: Option<AppContainerProfile>,
    temp: Option<PrivateTempDir>,
    released: bool,
}

impl WindowsSandboxProcess {
    fn cleanup(&mut self) {
        self.acl_grants.take();
        self.powershell_modules.take();
        self.temp.take();
        self.profile.take();
    }
}

impl SandboxProcess for WindowsSandboxProcess {
    fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>> {
        self.stdin.take().map(|file| Box::new(file) as _)
    }

    fn take_stdout(&mut self) -> Option<Box<dyn Read + Send>> {
        self.stdout.take().map(|file| Box::new(file) as _)
    }

    fn take_stderr(&mut self) -> Option<Box<dyn Read + Send>> {
        self.stderr.take().map(|file| Box::new(file) as _)
    }

    fn try_wait(&mut self) -> io::Result<Option<ProcessExit>> {
        let state = unsafe { WaitForSingleObject(self.process.as_raw_handle() as HANDLE, 0) };
        if state == WAIT_TIMEOUT {
            return Ok(None);
        }
        if state != WAIT_OBJECT_0 {
            return Err(io::Error::last_os_error());
        }
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(self.process.as_raw_handle() as HANDLE, &mut code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Some(ProcessExit {
            code: Some(code as i32),
        }))
    }

    fn wait(&mut self) -> io::Result<ProcessExit> {
        let state = unsafe {
            WaitForSingleObject(
                self.process.as_raw_handle() as HANDLE,
                windows_sys::Win32::System::Threading::INFINITE,
            )
        };
        if state != WAIT_OBJECT_0 {
            return Err(io::Error::last_os_error());
        }
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(self.process.as_raw_handle() as HANDLE, &mut code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(ProcessExit {
            code: Some(code as i32),
        })
    }

    fn terminate(&mut self) {
        unsafe {
            TerminateJobObject(self.job.as_raw_handle() as HANDLE, 1);
        }
    }

    fn release(&mut self) {
        if !self.released {
            // A sandboxed command does not leave descendants behind after its
            // protocol completes. Terminate the remaining tree, then revoke
            // the package SID's filesystem access before returning.
            self.terminate();
            let _ = self.wait();
            self.cleanup();
            self.released = true;
        }
    }
}

impl Drop for WindowsSandboxProcess {
    fn drop(&mut self) {
        if !self.released {
            self.terminate();
            let _ = self.wait();
            self.cleanup();
        }
    }
}

fn configure_job_object(
    job_handle: HANDLE,
    timeout_secs: u64,
    is_exec_granted: bool,
) -> Result<(), String> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_JOB_MEMORY
        | JOB_OBJECT_LIMIT_JOB_TIME;
    limits.BasicLimitInformation.ActiveProcessLimit = if is_exec_granted {
        ACTIVE_PROCESS_LIMIT
    } else {
        1
    };
    limits.BasicLimitInformation.PerJobUserTimeLimit = timeout_secs
        .max(1)
        .saturating_mul(WINDOWS_TICKS_PER_SECOND)
        .min(i64::MAX as u64) as i64;
    limits.JobMemoryLimit = JOB_MEMORY_LIMIT;
    // SAFETY: the pointer names a valid initialized limits structure.
    let configured = unsafe {
        SetInformationJobObject(
            job_handle,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if configured == 0 {
        return Err(last_error("configuring process resource limits"));
    }
    Ok(())
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

fn wide_os(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

fn last_error(action: &str) -> String {
    let error = unsafe { GetLastError() };
    format!("{action} failed (Windows error {error})")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capability::shell::{lock_shell_test, SHELL_TEST_TIMEOUT_SECS};
    use crate::capability::CapabilityGrants;
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::System::JobObjects::QueryInformationJobObject;

    fn powershell() -> PathBuf {
        PathBuf::from(std::env::var_os("SystemRoot").expect("Windows SystemRoot"))
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe")
    }

    fn job(workspace: &Path, network: Vec<String>) -> CapabilityJob {
        let workspace = workspace.canonicalize().unwrap();
        let mut job = CapabilityJob::new("sandbox.test", "sandbox-test", serde_json::json!({}))
            .workspace(workspace.to_string_lossy().as_ref())
            .with_timeout(SHELL_TEST_TIMEOUT_SECS);
        job.grants = CapabilityGrants {
            read_roots: vec![workspace.to_string_lossy().to_string()],
            write_roots: vec![workspace.to_string_lossy().to_string()],
            network,
            ..CapabilityGrants::default()
        };
        job
    }

    #[test]
    fn job_object_configuration_applies_memory_process_and_time_limits() {
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        assert!(!handle.is_null(), "creating a test Job Object failed");
        let handle = unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) };
        configure_job_object(handle.as_raw_handle() as HANDLE, 7, true).unwrap();

        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        let queried = unsafe {
            QueryInformationJobObject(
                handle.as_raw_handle() as HANDLE,
                JobObjectExtendedLimitInformation,
                (&mut limits as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                null_mut(),
            )
        };
        assert_ne!(queried, 0, "reading Job Object limits failed");
        let flags = limits.BasicLimitInformation.LimitFlags;
        assert_ne!(flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0);
        assert_ne!(flags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS, 0);
        assert_ne!(flags & JOB_OBJECT_LIMIT_JOB_MEMORY, 0);
        assert_ne!(flags & JOB_OBJECT_LIMIT_JOB_TIME, 0);
        assert_eq!(
            limits.BasicLimitInformation.ActiveProcessLimit,
            ACTIVE_PROCESS_LIMIT
        );
        assert_eq!(limits.JobMemoryLimit, JOB_MEMORY_LIMIT);
        assert_eq!(
            limits.BasicLimitInformation.PerJobUserTimeLimit,
            (7 * WINDOWS_TICKS_PER_SECOND) as i64
        );
    }

    fn spec(workspace: &Path, command: String) -> SandboxProcessSpec {
        let program = powershell();
        let system32 = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        let environment = ["SystemRoot", "WINDIR", "PATH", "PATHEXT"]
            .into_iter()
            .filter_map(|name| std::env::var_os(name).map(|value| (name.into(), value)))
            .collect();
        SandboxProcessSpec {
            program: program.clone(),
            arguments: vec![
                OsString::from("-NoLogo"),
                OsString::from("-NoProfile"),
                OsString::from("-NonInteractive"),
                OsString::from("-Command"),
                OsString::from(command),
            ],
            environment,
            current_dir: Some(workspace.canonicalize().unwrap()),
            bootstrap_read_paths: vec![
                program.clone(),
                system32,
                program.parent().unwrap().join("Modules"),
            ],
        }
    }

    fn quoted(path: &Path) -> String {
        format!("'{}'", path.to_string_lossy().replace('\'', "''"))
    }

    fn run_script(job: &CapabilityJob, spec: SandboxProcessSpec) -> (i32, String) {
        let backend = WindowsSandboxBackend;
        let mut process = backend.spawn(job, spec).unwrap();
        drop(process.take_stdin());
        let mut stdout = process.take_stdout().unwrap();
        let mut stderr = process.take_stderr().unwrap();
        let (output_tx, output_rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut stdout_bytes = Vec::new();
            let mut stderr_bytes = Vec::new();
            let _ = stdout.read_to_end(&mut stdout_bytes);
            let _ = stderr.read_to_end(&mut stderr_bytes);
            let _ = output_tx.send((stdout_bytes, stderr_bytes));
        });
        let started = Instant::now();
        let exit = loop {
            if let Some(exit) = process.try_wait().unwrap() {
                break exit;
            }
            if started.elapsed() > Duration::from_secs(SHELL_TEST_TIMEOUT_SECS) {
                process.terminate();
                let _ = process.wait();
                process.release();
                let (stdout, stderr) = output_rx
                    .recv_timeout(Duration::from_secs(2))
                    .unwrap_or_default();
                let output = format!(
                    "{}{}",
                    String::from_utf8_lossy(&stdout),
                    String::from_utf8_lossy(&stderr)
                );
                panic!(
                    "AppContainer process did not finish within {SHELL_TEST_TIMEOUT_SECS} seconds: {output}"
                );
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        process.release();
        let (stdout, stderr) = output_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let output = format!(
            "{}{}",
            String::from_utf8_lossy(&stdout),
            String::from_utf8_lossy(&stderr)
        );
        (exit.code.unwrap_or(-1), output)
    }

    use windows_sys::Win32::Security::{
        AddAccessAllowedAce, AddAccessDeniedAce, InitializeAcl, ACL_REVISION,
    };

    fn test_sid(text: &str) -> PSID {
        let text = wide(text);
        let mut sid = null_mut();
        // SAFETY: the string is NUL-terminated and `sid` is a valid output.
        assert_ne!(
            unsafe { ConvertStringSidToSidW(text.as_ptr(), &mut sid) },
            0
        );
        sid
    }

    #[test]
    fn traverse_detection_only_counts_allow_aces_for_the_trustees() {
        let mut buffer = vec![0u32; 256];
        let acl = buffer.as_mut_ptr() as *mut ACL;
        // SAFETY: the buffer is larger than the ACL we build inside it.
        assert_ne!(
            unsafe { InitializeAcl(acl, (buffer.len() * 4) as u32, ACL_REVISION) },
            0
        );
        let everyone = test_sid("S-1-1-0");
        let packages = test_sid("S-1-15-2-1");
        // A plain read grant is not traverse.
        assert_ne!(
            unsafe { AddAccessAllowedAce(acl, ACL_REVISION, FILE_GENERIC_READ, everyone) },
            0
        );
        assert!(!unsafe { acl_grants_traverse(acl, &[everyone]) });
        assert!(!unsafe { acl_grants_traverse(acl, &[packages]) });
        // A deny ACE is not an access-allowed ACE and cannot grant traversal.
        assert_ne!(
            unsafe { AddAccessDeniedAce(acl, ACL_REVISION, FILE_TRAVERSE, everyone) },
            0
        );
        assert!(!unsafe { acl_grants_traverse(acl, &[everyone]) });
        // Adding traverse for the package SID satisfies that trustee only.
        assert_ne!(
            unsafe { AddAccessAllowedAce(acl, ACL_REVISION, FILE_TRAVERSE, packages) },
            0
        );
        assert!(unsafe { acl_grants_traverse(acl, &[packages]) });
        assert!(unsafe { acl_grants_traverse(acl, &[everyone, packages]) });
        assert!(!unsafe { acl_grants_traverse(acl, &[everyone]) });
        // SAFETY: both SIDs were allocated by ConvertStringSidToSidW.
        unsafe {
            LocalFree(everyone as HLOCAL);
            LocalFree(packages as HLOCAL);
        }
    }

    #[test]
    fn traverse_detection_rejects_truncated_ace_and_sid() {
        // A DWORD-aligned access-allowed ACE for S-1-1-0 (Everyone), with
        // one subauthority. The parser checks header, mask and SID separately.
        let valid = [
            u32::from_le_bytes([ACCESS_ALLOWED_ACE_TYPE as u8, 0, 20, 0]),
            FILE_TRAVERSE,
            u32::from_le_bytes([1, 1, 0, 0]),
            u32::from_le_bytes([0, 0, 0, 1]),
            0,
        ];
        let everyone = test_sid("S-1-1-0");
        // SAFETY: `valid` is an initialized, aligned array and everyone is live.
        let bytes = unsafe {
            std::slice::from_raw_parts(valid.as_ptr().cast::<u8>(), std::mem::size_of_val(&valid))
        };
        assert!(unsafe { acl_entries_grant_traverse(bytes, 1, &[everyone]) });
        // Reject a short header and out-of-bounds ACE before reading any payload.
        for length in [0, 1, 3, 4, 8, 12, 19] {
            assert!(!unsafe { acl_entries_grant_traverse(&bytes[..length], 1, &[everyone]) });
        }
        let mut truncated_sid = valid;
        truncated_sid[2] = u32::from_le_bytes([1, 15, 0, 0]);
        // SAFETY: this initialized local has the same valid allocation length;
        // the malformed SID declares subauthorities outside the ACE.
        let malformed = unsafe {
            std::slice::from_raw_parts(
                truncated_sid.as_ptr().cast::<u8>(),
                std::mem::size_of_val(&truncated_sid),
            )
        };
        assert!(!unsafe { acl_entries_grant_traverse(malformed, 1, &[everyone]) });
        assert!(!unsafe { acl_entries_grant_traverse(bytes, 2, &[everyone]) });
        // SAFETY: everyone was allocated by ConvertStringSidToSidW.
        unsafe { LocalFree(everyone as HLOCAL) };
    }

    #[test]
    fn appcontainer_limits_filesystem_access() {
        let _guard = lock_shell_test();
        let workspace = tempfile::tempdir().unwrap();
        let outside = workspace.path().parent().unwrap();
        let outside_read =
            outside.join(format!("delta-sandbox-secret-{}.txt", uuid::Uuid::new_v4()));
        let outside_write =
            outside.join(format!("delta-sandbox-output-{}.txt", uuid::Uuid::new_v4()));
        fs::write(&outside_read, "secret outside the grant").unwrap();
        let inside = workspace.path().join("inside.txt");
        let command = format!(
            "$inside={}; Set-Content -LiteralPath $inside -Value 'allowed' -NoNewline -ErrorAction Stop; if ((Get-Content -LiteralPath $inside -Raw -ErrorAction Stop) -ne 'allowed') {{ exit 11 }}; try {{ $null=Get-Content -LiteralPath {} -Raw -ErrorAction Stop; exit 12 }} catch {{ }}; try {{ Set-Content -LiteralPath {} -Value 'denied' -ErrorAction Stop; exit 13 }} catch {{ }}; exit 0",
            quoted(&inside),
            quoted(&outside_read),
            quoted(&outside_write)
        );
        let (code, output) = run_script(
            &job(workspace.path(), Vec::new()),
            spec(workspace.path(), command),
        );
        let _ = fs::remove_file(outside_read);
        let output_created = outside_write.exists();
        let _ = fs::remove_file(outside_write);
        assert_eq!(code, 0, "sandbox script failed: {output}");
        let inside_contents = fs::read_to_string(&inside).unwrap_or_else(|error| {
            panic!("reading granted file failed: {error}; PowerShell output: {output}")
        });
        assert_eq!(inside_contents, "allowed");
        assert!(
            !output_created,
            "AppContainer wrote outside its write grant"
        );
    }

    #[test]
    fn appcontainer_loads_built_in_powershell_modules_read_only() {
        let _guard = lock_shell_test();
        let workspace = tempfile::tempdir().unwrap();
        let command = "$module=($env:PSModulePath -split ';')[0]; $path=Join-Path $module 'delta-module-write-probe.txt'; try { Set-Content -LiteralPath $path -Value 'denied' -ErrorAction Stop; exit 41 } catch { }; if (Test-Path -LiteralPath $path) { exit 42 }; exit 0";

        let (code, output) = run_script(
            &job(workspace.path(), Vec::new()),
            spec(workspace.path(), command.to_string()),
        );

        assert_eq!(code, 0, "PowerShell module isolation failed: {output}");
    }

    #[test]
    fn read_only_capability_cannot_write_its_ungranted_staging_directory() {
        let _guard = lock_shell_test();
        let workspace = tempfile::tempdir().unwrap();
        let staging = workspace.path().join(".delta/staging/read-only-job");
        fs::create_dir_all(&staging).unwrap();
        let output = staging.join("must-not-exist.txt");
        let mut job = job(workspace.path(), Vec::new());
        job.grants.write_roots.clear();
        job.artifact_staging_dir = Some(staging.to_string_lossy().to_string());
        let command = format!(
            "try {{ Set-Content -LiteralPath {} -Value 'denied' -ErrorAction Stop; exit 31 }} catch {{ exit 0 }}",
            quoted(&output)
        );

        let (code, diagnostic) = run_script(&job, spec(workspace.path(), command));

        assert_eq!(
            code, 0,
            "read-only worker failed unexpectedly: {diagnostic}"
        );
        assert!(!output.exists(), "read-only capability wrote to staging");
    }

    #[test]
    fn appcontainer_without_network_capability_cannot_connect_to_loopback() {
        let _guard = lock_shell_test();
        let workspace = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let command = format!(
            "$client=[System.Net.Sockets.TcpClient]::new(); $task=$client.ConnectAsync('127.0.0.1', {}); if ($task.Wait(2500)) {{ try {{ $task.GetAwaiter().GetResult(); exit 14 }} catch {{ exit 0 }} }}; exit 0",
            port
        );
        let (code, output) = run_script(
            &job(workspace.path(), Vec::new()),
            spec(workspace.path(), command),
        );
        let accepted = listener.accept().is_ok();
        assert_eq!(code, 0, "network probe failed: {output}");
        assert!(
            !accepted,
            "AppContainer opened a loopback network connection"
        );
    }

    #[test]
    fn job_object_termination_stops_the_sandboxed_process_tree() {
        use base64::Engine;

        let _guard = lock_shell_test();
        let workspace = tempfile::tempdir().unwrap();
        let started = workspace.path().join("child-started.txt");
        let late = workspace.path().join("child-late-write.txt");
        let child_stdout = workspace.path().join("child-stdout.txt");
        let child_stderr = workspace.path().join("child-stderr.txt");
        let child_command = format!(
            "[System.IO.File]::WriteAllText({}, 'started'); [System.Threading.Thread]::Sleep(3000); [System.IO.File]::WriteAllText({}, 'late')",
            quoted(&started),
            quoted(&late)
        );
        let encoded = base64::engine::general_purpose::STANDARD.encode(
            child_command
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        let child_args = format!("-NoProfile -NonInteractive -EncodedCommand {encoded}");
        let command = format!(
            "try {{ [Console]::Error.WriteLine('before child spawn'); $child=Start-Process -FilePath {} -ArgumentList {} -NoNewWindow -RedirectStandardOutput {} -RedirectStandardError {} -PassThru -ErrorAction Stop; [Console]::Error.WriteLine(\"after child spawn: $($child.Id)\"); $deadline=[DateTime]::UtcNow.AddSeconds(10); while (![System.IO.File]::Exists({}) -and !$child.HasExited -and [DateTime]::UtcNow -lt $deadline) {{ [System.Threading.Thread]::Sleep(50) }}; if (![System.IO.File]::Exists({})) {{ $code=if ($child.HasExited) {{ $child.ExitCode }} else {{ 'still running' }}; $errorText=if ([System.IO.File]::Exists({})) {{ [System.IO.File]::ReadAllText({}) }} else {{ '' }}; [Console]::Error.WriteLine(\"child failed: exit=$code stderr=$errorText\"); exit 23 }}; exit 0 }} catch {{ [Console]::Error.WriteLine($_.Exception.ToString()); exit 22 }}",
            quoted(&powershell()),
            quoted(Path::new(&child_args)),
            quoted(&child_stdout),
            quoted(&child_stderr),
            quoted(&started),
            quoted(&started),
            quoted(&child_stderr),
            quoted(&child_stderr)
        );
        let mut job = job(workspace.path(), Vec::new());
        job.grants.exec = true;
        let (code, output) = run_script(&job, spec(workspace.path(), command));
        assert_eq!(code, 0, "child process did not start: {output}");
        assert!(started.exists(), "child did not begin executing");
        std::thread::sleep(Duration::from_secs(3));
        assert!(
            !late.exists(),
            "a descendant continued running after the root process exited"
        );
    }

    #[test]
    fn terminating_a_sandboxed_process_returns_a_nonzero_exit() {
        let _guard = lock_shell_test();
        let workspace = tempfile::tempdir().unwrap();
        let mut process = WindowsSandboxBackend
            .spawn(
                &job(workspace.path(), Vec::new()),
                spec(workspace.path(), "Start-Sleep -Seconds 30".to_string()),
            )
            .unwrap();
        drop(process.take_stdin());
        process.terminate();
        let exit = process.wait().unwrap();
        process.release();
        assert_ne!(exit.code, Some(0));
    }

    #[test]
    fn target_network_grant_fails_closed_until_firewall_scoping_exists() {
        let workspace = tempfile::tempdir().unwrap();
        let job = job(workspace.path(), vec!["example.com".to_string()]);
        let error =
            match WindowsSandboxBackend.spawn(&job, spec(workspace.path(), "exit 0".to_string())) {
                Ok(_) => panic!("network-granted job unexpectedly started"),
                Err(error) => error,
            };
        assert!(error.contains("target-scoped network grants"));
    }
}
