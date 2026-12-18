//! A command and everything it starts, as one unit that can be ended together.
//!
//! The shell tool runs a command line through the platform shell, and that line may start
//! further processes (`npm run dev`, `sleep 600 &`). Ending only the shell leaves them running
//! with nobody watching. Each command therefore gets its own process group (Unix) or Job Object
//! (Windows), and a timeout or a cancel ends the whole group.
//!
//! The direct-process compatibility path leaves a background child running when the root exits.
//! Sandboxed processes instead terminate remaining descendants on release, so a child cannot
//! outlive its per-job grants or Job Object.

use std::io::{self, Read, Write};
use std::process::{Child, Command};

use super::registry::{ProcessExit, SandboxProcess};

pub(crate) struct ProcessTree {
    #[cfg(windows)]
    job: windows::Job,
}

impl ProcessTree {
    /// Put the command in a process group of its own. Call before `spawn`.
    pub(crate) fn prepare(command: &mut Command) {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(not(unix))]
        let _ = command;
    }

    /// Start tracking the spawned `child` and everything it starts from here on.
    pub(crate) fn attach(child: &Child) -> Self {
        #[cfg(windows)]
        {
            Self {
                job: windows::Job::around(child),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = child;
            Self {}
        }
    }

    /// End the child and every process it started. Safe to call on a child that already exited.
    pub(crate) fn kill(&self, child: &mut Child) {
        #[cfg(unix)]
        {
            // SAFETY: `kill` takes plain integers. The negative pid names the process group that
            // `prepare` made, whose id is the child's pid; the child has not been waited for yet,
            // so the id cannot have been handed to another process.
            unsafe {
                libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        self.job.terminate();
        let _ = child.kill();
    }

    /// The command finished on its own: whatever it left running is no longer this tool's to end.
    pub(crate) fn release(&self) {
        #[cfg(windows)]
        self.job.release();
    }
}

/// Unified child-process ownership for native runners and sandboxed workers.
/// The sandbox implementation owns its Job Object; direct children retain the
/// existing platform process-group/Job Object behavior used by isolated tests.
pub(crate) struct ManagedProcess {
    inner: ManagedProcessInner,
}

enum ManagedProcessInner {
    Direct { child: Child, tree: ProcessTree },
    Sandboxed(Box<dyn SandboxProcess>),
}

impl ManagedProcess {
    pub(crate) fn direct(child: Child) -> Self {
        let tree = ProcessTree::attach(&child);
        Self {
            inner: ManagedProcessInner::Direct { child, tree },
        }
    }

    pub(crate) fn sandboxed(child: Box<dyn SandboxProcess>) -> Self {
        Self {
            inner: ManagedProcessInner::Sandboxed(child),
        }
    }

    pub(crate) fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>> {
        match &mut self.inner {
            ManagedProcessInner::Direct { child, .. } => {
                child.stdin.take().map(|stream| Box::new(stream) as _)
            }
            ManagedProcessInner::Sandboxed(child) => child.take_stdin(),
        }
    }

    pub(crate) fn take_stdout(&mut self) -> Option<Box<dyn Read + Send>> {
        match &mut self.inner {
            ManagedProcessInner::Direct { child, .. } => {
                child.stdout.take().map(|stream| Box::new(stream) as _)
            }
            ManagedProcessInner::Sandboxed(child) => child.take_stdout(),
        }
    }

    pub(crate) fn take_stderr(&mut self) -> Option<Box<dyn Read + Send>> {
        match &mut self.inner {
            ManagedProcessInner::Direct { child, .. } => {
                child.stderr.take().map(|stream| Box::new(stream) as _)
            }
            ManagedProcessInner::Sandboxed(child) => child.take_stderr(),
        }
    }

    pub(crate) fn try_wait(&mut self) -> io::Result<Option<ProcessExit>> {
        match &mut self.inner {
            ManagedProcessInner::Direct { child, .. } => child.try_wait().map(|status| {
                status.map(|status| ProcessExit {
                    code: status.code(),
                })
            }),
            ManagedProcessInner::Sandboxed(child) => child.try_wait(),
        }
    }

    pub(crate) fn wait(&mut self) -> io::Result<ProcessExit> {
        match &mut self.inner {
            ManagedProcessInner::Direct { child, .. } => child.wait().map(|status| ProcessExit {
                code: status.code(),
            }),
            ManagedProcessInner::Sandboxed(child) => child.wait(),
        }
    }

    pub(crate) fn terminate(&mut self) {
        match &mut self.inner {
            ManagedProcessInner::Direct { child, tree } => tree.kill(child),
            ManagedProcessInner::Sandboxed(child) => child.terminate(),
        }
    }

    pub(crate) fn release(&mut self) {
        match &mut self.inner {
            ManagedProcessInner::Direct { tree, .. } => tree.release(),
            ManagedProcessInner::Sandboxed(child) => child.release(),
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A Job Object holding the command. While it is open, closing its last handle (which also
    /// happens when Delta itself dies) ends every process in it.
    pub(crate) struct Job(HANDLE);

    // The handle is only used through `&self` calls that Windows allows from any thread, and
    // closed once on drop. A worker session that owns one is moved between threads.
    unsafe impl Send for Job {}

    impl Job {
        /// A job around `child`, or an empty one when Windows refuses; ending the tree then falls
        /// back to ending the child alone. A process the child started in the instant before it
        /// joined the job is not covered.
        pub(crate) fn around(child: &Child) -> Self {
            // SAFETY: plain Win32 calls with valid arguments; the handles are owned by `Job`.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Self(std::ptr::null_mut());
                }
                let job = Self(job);
                if !job.set_flags(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
                    || AssignProcessToJobObject(job.0, child.as_raw_handle() as HANDLE) == 0
                {
                    return Self(std::ptr::null_mut());
                }
                job
            }
        }

        fn set_flags(&self, flags: u32) -> bool {
            // SAFETY: `info` is a zeroed plain-data struct of the size passed with it.
            unsafe {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = flags;
                SetInformationJobObject(
                    self.0,
                    JobObjectExtendedLimitInformation,
                    std::ptr::addr_of!(info).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) != 0
            }
        }

        pub(crate) fn terminate(&self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is a job handle owned by this value.
                unsafe {
                    TerminateJobObject(self.0, 1);
                }
            }
        }

        pub(crate) fn release(&self) {
            if !self.0.is_null() {
                self.set_flags(0);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: closes the handle this value owns, once.
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }
}
