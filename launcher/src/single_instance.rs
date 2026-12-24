// Single-instance guard for the launcher.
//
// Prevents double-launching the svgedit launcher. A Windows named mutex in
// the Local namespace (suffixed with the process token elevation) is used on
// Windows; an exclusive flock on a lock file is used on unix.
//
// Two mutex names exist so ONE non-elevated and ONE elevated instance can
// legitimately coexist (e.g. admin instance for service work while normal
// instance runs).

const MUTEX_BASE: &str = r"Local\svgedit-SingleInstance";

/// Build the canonical mutex name for THIS process's elevation level.
pub fn current_mutex_name() -> String {
    let suffix = if imp::is_elevated() { "Admin" } else { "User" };
    format!("{MUTEX_BASE}-{suffix}")
}

pub use imp::acquire;
#[cfg(unix)]
#[allow(unused_imports)] // used by the unix test; not by the bin
pub use imp::acquire_at;
#[allow(unused_imports)]
pub use imp::is_elevated;
pub use imp::running_port;
pub use imp::InstanceGuard;

#[cfg(windows)]
mod imp {
    use anyhow::Result;
    use std::sync::atomic::{AtomicU32, Ordering};
    use windows::Win32::System::Memory::{
        CreateFileMappingW, MapViewOfFile, OpenFileMappingW, UnmapViewOfFile, FILE_MAP,
        FILE_MAP_READ, FILE_MAP_WRITE, MEMORY_MAPPED_VIEW_ADDRESS, PAGE_READWRITE,
    };

    pub struct InstanceGuard {
        handle: windows::Win32::Foundation::HANDLE,
        port: Option<SharedPort>,
    }

    impl InstanceGuard {
        /// Tell a second launch where the server listens, or that it no longer does.
        pub fn publish_port(&self, port: Option<u16>) {
            if let Some(shared) = &self.port {
                shared
                    .cell()
                    .store(port.unwrap_or(0).into(), Ordering::SeqCst);
            }
        }
    }

    /// The port the launcher that holds the mutex published, if its server listens.
    pub fn running_port(name: &str) -> Option<u16> {
        let port = SharedPort::open(name).ok()?.cell().load(Ordering::Relaxed);
        u16::try_from(port).ok().filter(|port| *port != 0)
    }

    /// Four bytes of memory named after the mutex. Like the mutex, they belong to one session
    /// and end with the launcher, so nobody ever reads the port of one that is gone.
    struct SharedPort {
        mapping: windows::Win32::Foundation::HANDLE,
        view: MEMORY_MAPPED_VIEW_ADDRESS,
    }

    impl SharedPort {
        const SIZE: u32 = 4;

        fn create(name: &str) -> Result<Self> {
            use windows::core::PCWSTR;
            use windows::Win32::Foundation::INVALID_HANDLE_VALUE;
            let wide = Self::wide_name(name);
            // SAFETY: the name is null-terminated and outlives the call.
            let mapping = unsafe {
                CreateFileMappingW(
                    INVALID_HANDLE_VALUE,
                    None,
                    PAGE_READWRITE,
                    0,
                    Self::SIZE,
                    PCWSTR::from_raw(wide.as_ptr()),
                )?
            };
            let shared = Self::map(mapping, FILE_MAP_WRITE)?;
            // Still an earlier launcher's memory if a second launch has it open right now.
            shared.cell().store(0, Ordering::SeqCst);
            Ok(shared)
        }

        fn open(name: &str) -> Result<Self> {
            use windows::core::PCWSTR;
            let wide = Self::wide_name(name);
            // SAFETY: the name is null-terminated and outlives the call.
            let mapping = unsafe {
                OpenFileMappingW(FILE_MAP_READ.0, false, PCWSTR::from_raw(wide.as_ptr()))?
            };
            Self::map(mapping, FILE_MAP_READ)
        }

        fn wide_name(name: &str) -> Vec<u16> {
            crate::widestr::to_wide(&format!("{name}-Port"))
        }

        fn map(mapping: windows::Win32::Foundation::HANDLE, access: FILE_MAP) -> Result<Self> {
            // SAFETY: `mapping` is an open handle. It is closed once, here or in Drop.
            let view = unsafe { MapViewOfFile(mapping, access, 0, 0, Self::SIZE as usize) };
            if view.Value.is_null() {
                let error = windows::core::Error::from_win32();
                unsafe {
                    let _ = windows::Win32::Foundation::CloseHandle(mapping);
                }
                return Err(error.into());
            }
            Ok(Self { mapping, view })
        }

        fn cell(&self) -> &AtomicU32 {
            // SAFETY: the view starts a page, holds four bytes and lives as long as self. Only a
            // guard stores, and `create` mapped its view for writing. The view from `open` is
            // read-only, where the only atomic access Rust allows is a small relaxed load. That is
            // enough for the port: it is one independent four-byte value.
            unsafe { &*(self.view.Value as *const AtomicU32) }
        }
    }

    impl Drop for SharedPort {
        fn drop(&mut self) {
            unsafe {
                let _ = UnmapViewOfFile(self.view);
                let _ = windows::Win32::Foundation::CloseHandle(self.mapping);
            }
        }
    }

    impl Drop for InstanceGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(self.handle);
            }
        }
    }

    pub fn acquire(name: &str) -> Result<Option<InstanceGuard>> {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
        use windows::Win32::System::Threading::CreateMutexW;

        let wide = crate::widestr::to_wide(name);
        let handle = unsafe { CreateMutexW(None, false, PCWSTR::from_raw(wide.as_ptr()))? };
        let last = unsafe { GetLastError() };
        if last == ERROR_ALREADY_EXISTS {
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(handle);
            }
            return Ok(None);
        }
        let port = SharedPort::create(name)
            .map_err(|e| crate::log::warn(&format!("a second launch cannot learn the port: {e:#}")))
            .ok();
        Ok(Some(InstanceGuard { handle, port }))
    }

    pub fn is_elevated() -> bool {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token: HANDLE = HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION::default();
            let mut size = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                Some(&mut elevation as *mut _ as *mut std::ffi::c_void),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut size,
            );
            let _ = CloseHandle(token);
            if ok.is_err() {
                return false;
            }
            elevation.TokenIsElevated != 0
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use anyhow::Result;
    use rustix::fs::{flock, FlockOperation};
    use std::fs::{File, OpenOptions};
    use std::os::unix::fs::FileExt;
    use std::path::{Path, PathBuf};

    pub struct InstanceGuard {
        file: File,
    }

    impl InstanceGuard {
        /// Tell a second launch where the server listens, or that it no longer does. The lock
        /// file holds the port, and it is only read while somebody holds the lock.
        pub fn publish_port(&self, port: Option<u16>) {
            let text = port.map_or(String::new(), |port| port.to_string());
            let written = self
                .file
                .set_len(0)
                .and_then(|()| self.file.write_all_at(text.as_bytes(), 0));
            if let Err(e) = written {
                crate::log::warn(&format!("a second launch cannot learn the port: {e}"));
            }
        }
    }

    /// The port the launcher that holds the lock published, if its server listens.
    pub fn running_port(_name: &str) -> Option<u16> {
        running_port_at(&lock_path())
    }

    pub fn running_port_at(path: &Path) -> Option<u16> {
        std::fs::read_to_string(path).ok()?.parse().ok()
    }

    pub fn is_elevated() -> bool {
        rustix::process::getuid().is_root()
    }

    pub fn lock_path() -> PathBuf {
        if let Ok(x) = std::env::var("XDG_RUNTIME_DIR") {
            if !x.is_empty() {
                return PathBuf::from(x).join("svgedit.lock");
            }
        }
        let data_root =
            crate::config::data_root_from_env().unwrap_or_else(|_| PathBuf::from("/tmp"));
        data_root.join("control").join("instance.lock")
    }

    pub fn acquire_at(path: &Path) -> Result<Option<InstanceGuard>> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(path)?;
        match flock(&file, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => {
                let guard = InstanceGuard { file };
                guard.publish_port(None); // the last launcher's port may still be there
                Ok(Some(guard))
            }
            Err(e) if e == rustix::io::Errno::WOULDBLOCK => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn acquire(_name: &str) -> Result<Option<InstanceGuard>> {
        acquire_at(&lock_path())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn windows_second_acquire_is_denied_while_first_held() {
        let name = r"Local\svgedit-test-si-windows";
        let g1 = acquire(name).unwrap();
        assert!(g1.is_some(), "first acquire should win");
        let g2 = acquire(name).unwrap();
        assert!(
            g2.is_none(),
            "second acquire should be denied while first held"
        );
        drop(g1);
        let g3 = acquire(name).unwrap();
        assert!(g3.is_some(), "after release, acquire should win again");
    }

    #[test]
    #[cfg(windows)]
    fn windows_second_launch_reads_the_port_only_while_the_server_listens() {
        let name = r"Local\svgedit-test-si-port";
        assert_eq!(running_port(name), None, "nothing runs");
        let guard = acquire(name).unwrap().unwrap();
        assert_eq!(running_port(name), None, "the server is still starting");
        guard.publish_port(Some(65535));
        assert_eq!(running_port(name), Some(65535));
        guard.publish_port(None);
        assert_eq!(running_port(name), None, "the server ended");
        guard.publish_port(Some(8137));
        drop(guard);
        assert_eq!(running_port(name), None, "the launcher ended");
    }

    #[test]
    #[cfg(unix)]
    fn linux_second_acquire_is_denied_while_first_held() {
        let dir = tempfile::tempdir().unwrap();
        let lock = dir.path().join("instance.lock");
        let g1 = acquire_at(&lock).unwrap();
        assert!(g1.is_some());
        let g2 = acquire_at(&lock).unwrap();
        assert!(g2.is_none());
        drop(g1);
        let g3 = acquire_at(&lock).unwrap();
        assert!(g3.is_some());
    }

    #[test]
    #[cfg(unix)]
    fn linux_second_launch_reads_the_port_only_while_the_server_listens() {
        let dir = tempfile::tempdir().unwrap();
        let lock = dir.path().join("instance.lock");
        assert_eq!(imp::running_port_at(&lock), None, "nothing runs");
        let guard = acquire_at(&lock).unwrap().unwrap();
        assert_eq!(imp::running_port_at(&lock), None, "still starting");
        guard.publish_port(Some(65535));
        assert_eq!(imp::running_port_at(&lock), Some(65535));
        guard.publish_port(Some(8137));
        assert_eq!(imp::running_port_at(&lock), Some(8137));
        guard.publish_port(None);
        assert_eq!(imp::running_port_at(&lock), None, "the server ended");

        // A launcher that was killed leaves its port. The next one clears it.
        guard.publish_port(Some(8137));
        drop(guard);
        let _next = acquire_at(&lock).unwrap().unwrap();
        assert_eq!(imp::running_port_at(&lock), None);
    }

    #[test]
    fn mutex_name_is_branded_and_privilege_suffixed() {
        let n = current_mutex_name();
        assert!(n.contains("svgedit-SingleInstance"));
        assert!(n.ends_with("User") || n.ends_with("Admin"));
    }
}
