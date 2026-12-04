//! Owner-only access for the files that hold credentials.
//!
//! On Unix a private file has mode `0600` from the moment it is created (`durability.rs`). Windows
//! has no mode bits, so the file would otherwise carry whatever its folder grants. This module
//! restricts a file to the current user's SID (inheritance removed) and can verify the result. The
//! check compares SIDs read from the saved DACL, never account names, so it does not depend on the
//! language of the system.

use std::path::{Path, PathBuf};

/// SDDL writes the local Administrator (RID 500) as `LA` and the local Guest (RID 501) as `LG`;
/// the built-in administrator account of a CI runner is spelled that way.
fn trustee_is_user(trustee: &str, user_sid: &str) -> bool {
    if trustee.eq_ignore_ascii_case(user_sid) {
        return true;
    }
    let rid = user_sid.rsplit('-').next().unwrap_or("");
    (trustee.eq_ignore_ascii_case("LA") && rid == "500")
        || (trustee.eq_ignore_ascii_case("LG") && rid == "501")
}

/// True when the DACL in `sddl` is protected (does not inherit), has no inherited entry and grants
/// access to `user_sid` only. `sddl` is the text of one security descriptor, for example
/// `D:PAI(A;;FA;;;S-1-5-21-1-2-3-1001)`.
pub fn sddl_grants_only(sddl: &str, user_sid: &str) -> bool {
    let Some(dacl_start) = sddl.find("D:") else {
        return false;
    };
    let dacl = &sddl[dacl_start + 2..];
    let flags_end = dacl.find('(').unwrap_or(dacl.len());
    let flags = &dacl[..flags_end];
    if !flags.contains('P') {
        return false;
    }
    let mut grants = 0;
    let mut rest = &dacl[flags_end..];
    while let Some(open) = rest.find('(') {
        let Some(close) = rest[open..].find(')') else {
            return false;
        };
        let entry = &rest[open + 1..open + close];
        rest = &rest[open + close + 1..];
        let fields: Vec<&str> = entry.split(';').collect();
        if fields.len() < 6 {
            return false;
        }
        let (ace_type, ace_flags, trustee) = (fields[0], fields[1], fields[5]);
        if ace_flags.contains("ID") {
            return false;
        }
        if ace_type.starts_with('A') {
            if !trustee_is_user(trustee, user_sid) {
                return false;
            }
            grants += 1;
        }
    }
    grants > 0
}

/// Restrict `path` to the current user and report whether the restriction is verified in place.
/// Never fails the caller: a `false` result means "applied best effort, could not confirm".
pub fn restrict_owner_only(path: &Path, is_directory: bool) -> bool {
    imp::restrict(path, is_directory)
}

/// Verify, without changing anything, that `path` is restricted to the current user.
pub fn is_owner_only(path: &Path) -> bool {
    imp::is_restricted(path)
}

/// Restrict a SQLite database file and its `-wal`/`-shm` sidecar files to the current user, and
/// on Windows also the containing directory so files SQLite creates later inherit the same
/// restriction (closing the window between a sidecar being created and the next hardening pass).
/// Unix copies the database file's mode to the sidecars it creates, so hardening the main file
/// covers them. Best effort like [`restrict_owner_only`]: `false` means "applied, could not
/// confirm" (for example on a file system without ACLs), never an error.
pub fn harden_sqlite_files(path: &Path) -> bool {
    let mut verified = restrict_owner_only(path, false);
    for suffix in ["-wal", "-shm"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        let sidecar = PathBuf::from(name);
        if sidecar.exists() {
            verified &= restrict_owner_only(&sidecar, false);
        }
    }
    #[cfg(windows)]
    if let Some(dir) = path.parent() {
        verified &= restrict_owner_only(dir, true);
    }
    if !verified {
        eprintln!(
            "[delta-core] warning: could not confirm owner-only access for {}",
            path.display()
        );
    }
    verified
}

#[cfg(unix)]
mod imp {
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    pub fn restrict(path: &Path, is_directory: bool) -> bool {
        let mode = if is_directory { 0o700 } else { 0o600 };
        if std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).is_err() {
            return false;
        }
        mode_is(path, mode)
    }

    pub fn is_restricted(path: &Path) -> bool {
        let Ok(metadata) = std::fs::metadata(path) else {
            return false;
        };
        let mode = if metadata.is_dir() { 0o700 } else { 0o600 };
        mode_is(path, mode)
    }

    fn mode_is(path: &Path, expected: u32) -> bool {
        std::fs::metadata(path)
            .map(|metadata| metadata.permissions().mode() & 0o777 == expected)
            .unwrap_or(false)
    }
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::path::Path;
    use std::ptr::{addr_of, null_mut};

    use windows_sys::Win32::Foundation::{LocalFree, HANDLE, HLOCAL};
    use windows_sys::Win32::Security::Authorization::{
        GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW, EXPLICIT_ACCESS_W,
        NO_MULTIPLE_TRUSTEE, SET_ACCESS, SE_FILE_OBJECT, TRUSTEE_IS_SID, TRUSTEE_IS_USER,
        TRUSTEE_W,
    };
    use windows_sys::Win32::Security::{
        EqualSid, GetAce, GetSecurityDescriptorControl, GetTokenInformation, TokenUser,
        ACCESS_ALLOWED_ACE, ACL, DACL_SECURITY_INFORMATION, INHERITED_ACE,
        PROTECTED_DACL_SECURITY_INFORMATION, SE_DACL_PROTECTED, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
        TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    // ACCESS_ALLOWED_ACE_TYPE from the Win32 ACE header.
    const ALLOW_ACE_TYPE: u8 = 0;

    struct LocalAllocation(*mut c_void);

    impl Drop for LocalAllocation {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: Win32 allocated this memory with LocalAlloc.
                unsafe { LocalFree(self.0 as HLOCAL) };
            }
        }
    }

    // The TOKEN_USER record and its SID both live inside this aligned allocation.
    struct UserToken(Vec<usize>);

    impl UserToken {
        fn current() -> Option<Self> {
            let mut token: HANDLE = null_mut();
            // SAFETY: the pseudo-handle is valid and the output is writable.
            if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
                return None;
            }
            // SAFETY: OpenProcessToken returned an owned token handle.
            let token = unsafe { OwnedHandle::from_raw_handle(token as RawHandle) };
            let handle = token.as_raw_handle() as HANDLE;
            let mut size = 0;
            unsafe { GetTokenInformation(handle, TokenUser, null_mut(), 0, &mut size) };
            if (size as usize) < size_of::<TOKEN_USER>() {
                return None;
            }
            let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
            // SAFETY: the aligned buffer has at least the requested size.
            if unsafe {
                GetTokenInformation(
                    handle,
                    TokenUser,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut size,
                )
            } == 0
            {
                return None;
            }
            Some(Self(buffer))
        }

        fn sid(&self) -> *mut c_void {
            // SAFETY: GetTokenInformation initialized the aligned TOKEN_USER record.
            unsafe { (*self.0.as_ptr().cast::<TOKEN_USER>()).User.Sid }
        }
    }

    fn wide_path(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    pub fn restrict(path: &Path, is_directory: bool) -> bool {
        let Some(user) = UserToken::current() else {
            return false;
        };
        let explicit = EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: SET_ACCESS,
            grfInheritance: if is_directory {
                SUB_CONTAINERS_AND_OBJECTS_INHERIT
            } else {
                0
            },
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_USER,
                ptstrName: user.sid().cast(),
            },
        };
        let mut acl = null_mut();
        // SAFETY: a new ACL is built from the single user SID, not the old ACL.
        let status = unsafe { SetEntriesInAclW(1, &explicit, null_mut(), &mut acl) };
        let _allocation = LocalAllocation(acl.cast());
        if status != 0 || acl.is_null() {
            return false;
        }
        let path = wide_path(path);
        // SAFETY: the new ACL is valid and remains allocated throughout the call.
        let status = unsafe {
            SetNamedSecurityInfoW(
                path.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                acl,
                null_mut(),
            )
        };
        status == 0 && verify_acl(&path, &user)
    }

    pub fn is_restricted(path: &Path) -> bool {
        UserToken::current().is_some_and(|user| verify_acl(&wide_path(path), &user))
    }

    fn verify_acl(path: &[u16], user: &UserToken) -> bool {
        let mut acl: *mut ACL = null_mut();
        let mut descriptor = null_mut();
        // SAFETY: the path is NUL-terminated and the outputs are writable.
        let status = unsafe {
            GetNamedSecurityInfoW(
                path.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut acl,
                null_mut(),
                &mut descriptor,
            )
        };
        let _allocation = LocalAllocation(descriptor);
        if status != 0 || acl.is_null() || descriptor.is_null() {
            return false;
        }
        let mut flags = 0;
        let mut revision = 0;
        // SAFETY: the descriptor owns a valid DACL for the duration of this check.
        if unsafe { GetSecurityDescriptorControl(descriptor, &mut flags, &mut revision) } == 0
            || flags & SE_DACL_PROTECTED == 0
            || unsafe { (*acl).AceCount } != 1
        {
            return false;
        }
        let mut entry = null_mut();
        // SAFETY: index zero is within the single-entry ACL.
        if unsafe { GetAce(acl, 0, &mut entry) } == 0 || entry.is_null() {
            return false;
        }
        // SAFETY: the first ACE has a valid header. Check the type before reading its SID.
        let header = unsafe { &*entry.cast::<windows_sys::Win32::Security::ACE_HEADER>() };
        if header.AceType != ALLOW_ACE_TYPE
            || u32::from(header.AceFlags) & INHERITED_ACE != 0
            || usize::from(header.AceSize) < size_of::<ACCESS_ALLOWED_ACE>()
        {
            return false;
        }
        let ace = entry.cast::<ACCESS_ALLOWED_ACE>();
        // SAFETY: this is an access-allowed ACE; its variable-length SID begins at SidStart.
        unsafe {
            (*ace).Mask == FILE_ALL_ACCESS
                && EqualSid(addr_of!((*ace).SidStart).cast_mut().cast(), user.sid()) != 0
        }
    }
}

#[cfg(not(any(unix, windows)))]
mod imp {
    use std::path::Path;

    pub fn restrict(_path: &Path, _is_directory: bool) -> bool {
        false
    }

    pub fn is_restricted(_path: &Path) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER: &str = "S-1-5-21-1111-2222-3333-1001";

    #[test]
    fn a_protected_dacl_for_the_user_only_is_accepted() {
        let sddl = format!("D:P(A;;FA;;;{USER})");
        assert!(sddl_grants_only(&sddl, USER));
        assert!(
            sddl_grants_only(&sddl, &USER.to_lowercase()),
            "SIDs compare without case"
        );
    }

    #[test]
    fn well_known_groups_inherited_entries_and_open_dacls_are_rejected() {
        assert!(!sddl_grants_only(
            &format!("D:P(A;;FA;;;{USER})(A;;FA;;;SY)"),
            USER
        ));
        assert!(!sddl_grants_only(
            &format!("D:P(A;;FA;;;{USER})(A;;FA;;;BA)"),
            USER
        ));
        assert!(!sddl_grants_only(&format!("D:PAI(A;ID;FA;;;{USER})"), USER));
        assert!(
            !sddl_grants_only(&format!("D:(A;;FA;;;{USER})"), USER),
            "not protected"
        );
        assert!(!sddl_grants_only("D:P(A;;FA;;;S-1-5-21-9-9-9-500)", USER));
        assert!(!sddl_grants_only("D:P", USER), "no entries at all");
        assert!(!sddl_grants_only("garbage", USER));
        assert!(!sddl_grants_only("D:P(A;;FA;;;", USER), "truncated");
    }

    #[test]
    fn the_local_administrator_alias_counts_only_for_rid_500() {
        let admin = "S-1-5-21-1111-2222-3333-500";
        assert!(sddl_grants_only("D:PAI(A;;FA;;;LA)", admin));
        assert!(!sddl_grants_only("D:PAI(A;;FA;;;LA)", USER));
        assert!(!sddl_grants_only("D:PAI(A;;FA;;;LA)(A;;FA;;;SY)", admin));
    }

    #[test]
    fn deny_entries_do_not_count_as_grants() {
        assert!(sddl_grants_only(
            &format!("D:P(D;;FA;;;WD)(A;;FA;;;{USER})"),
            USER
        ));
    }

    #[test]
    fn a_restricted_file_verifies_and_a_loose_one_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("secret.json");
        std::fs::write(&file, b"{}").unwrap();
        assert!(restrict_owner_only(&file, false));
        assert!(is_owner_only(&file));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!is_owner_only(&file));
        }
    }

    #[test]
    fn sqlite_hardening_covers_the_database_and_existing_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("run_events.db");
        std::fs::write(&db, b"").unwrap();
        std::fs::write(dir.path().join("run_events.db-wal"), b"").unwrap();
        assert!(harden_sqlite_files(&db));
        assert!(is_owner_only(&db));
        assert!(is_owner_only(&dir.path().join("run_events.db-wal")));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&db).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                std::fs::metadata(dir.path().join("run_events.db-wal"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn sqlite_hardening_skips_missing_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("side-effects.db");
        std::fs::write(&db, b"").unwrap();
        assert!(harden_sqlite_files(&db));
        assert!(is_owner_only(&db));
        assert!(!dir.path().join("side-effects.db-wal").exists());
    }
}
