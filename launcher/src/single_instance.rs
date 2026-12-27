// Single-instance guard for the launcher.
//
// Prevents double-launching the svgedit launcher. A Windows named mutex in
// the Local namespace (suffixed with the process token elevation) is used on
// Windows; an exclusive flock on lock files is used on unix. A unix lock file
// sits in a folder of its own per level and user, so nothing another user (root
// included) creates can get in the way; in the data folder also per computer. An
// instance holds one in every place that can have it, because two starts do not
// always see the same places.
//
// Two names exist on both, one per privilege level, so ONE non-elevated and ONE elevated instance can
// legitimately coexist (e.g. admin instance for service work while normal
// instance runs).

const MUTEX_BASE: &str = r"Local\svgedit-SingleInstance";

/// Build the canonical mutex name for THIS process's elevation level.
pub fn current_mutex_name() -> String {
    let suffix = if imp::is_elevated() { "Admin" } else { "User" };
    format!("{MUTEX_BASE}-{suffix}")
}

pub use imp::acquire;
#[allow(unused_imports)]
pub use imp::is_elevated;
pub use imp::running_port;
pub use imp::InstanceGuard;
#[cfg(all(test, unix))]
use imp::{acquire_all, lock_dirs, own_lock_dirs, running_port_in, take, LOCK_FILE};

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
    use anyhow::{bail, Result};
    use rustix::fs::{fchmod, flock, fstat, mkdir, open, openat, FlockOperation, Mode, OFlags};
    use rustix::io::Errno;
    use rustix::process::{geteuid, Uid};
    use rustix::system::uname;
    use std::fs::File;
    use std::io::Read;
    use std::os::fd::OwnedFd;
    use std::os::unix::fs::FileExt;
    use std::path::{Path, PathBuf};

    pub const LOCK_FILE: &str = "instance.lock";

    pub struct InstanceGuard {
        pub(super) files: Vec<File>,
    }

    impl InstanceGuard {
        /// Tell a second launch where the server listens, or that it no longer does. Every lock
        /// file gets the port, because a second launch may see only some of them.
        pub fn publish_port(&self, port: Option<u16>) {
            for file in &self.files {
                write_port(file, port);
            }
        }
    }

    fn write_port(file: &File, port: Option<u16>) {
        let text = port.map_or(String::new(), |port| port.to_string());
        let written = file
            .set_len(0)
            .and_then(|()| file.write_all_at(text.as_bytes(), 0));
        if let Err(e) = written {
            crate::log::warn(&format!("a second launch cannot learn the port: {e}"));
        }
    }

    /// The port the launcher that holds the lock published, if its server listens.
    pub fn running_port(_name: &str) -> Option<u16> {
        let uid = geteuid();
        running_port_in(&own_lock_dirs(uid), uid)
    }

    /// Looks at every one of `dirs`, because the launcher that runs may hold only some of them. A
    /// port in a lock that nobody holds is left over from a launcher that was killed.
    pub fn running_port_in(dirs: &[PathBuf], uid: Uid) -> Option<u16> {
        dirs.iter().find_map(|dir| {
            let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
            let folder = open_own_dir(dir, uid).ok()?;
            let mut file = File::from(openat(folder, LOCK_FILE, flags, Mode::empty()).ok()?);
            // No port to give. Asking would hold a free lock for an instant, and deny a new start
            if file.metadata().ok()?.len() == 0 {
                return None;
            }
            let free = flock(&file, FlockOperation::NonBlockingLockShared);
            if free != Err(Errno::WOULDBLOCK) {
                return None;
            }
            // Only now, because whoever takes the lock empties the file
            let mut text = String::new();
            file.read_to_string(&mut text).ok()?;
            text.parse().ok()
        })
    }

    // The effective id, because it decides who owns the files this process creates
    pub fn is_elevated() -> bool {
        geteuid().is_root()
    }

    /// The folders that can hold this user's locks, in the order to take them. The name carries the
    /// level and the user id, so no two users ever need the same folder, wherever they share the
    /// one above it. A relative runtime folder is ignored: it means another place for each start.
    ///
    /// In the data folder the name carries the computer too. Computers can share a home folder, and
    /// each of them runs an svgedit of its own. A computer without a name leaves that folder out.
    /// The runtime folder and /tmp belong to one computer, so nothing there names it. Two starts
    /// thus meet there even when only one of them could read the computer's name.
    pub fn lock_dirs(
        runtime_dir: Option<&str>,
        data_root: Option<&Path>,
        tmp: &Path,
        computer: &[u8],
        uid: Uid,
    ) -> Vec<PathBuf> {
        let level = if uid.is_root() { "admin" } else { "user" };
        let name = format!("svgedit-{level}-{}", uid.as_raw());
        let runtime_dir = runtime_dir.map(Path::new).filter(|dir| dir.is_absolute());
        let data_root = data_root.filter(|_| !computer.is_empty());
        // The kernel takes any bytes as a name, a slash too
        let computer: String = computer
            .iter()
            .map(|&byte| match byte {
                b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' => char::from(byte),
                _ => '_',
            })
            .collect();
        [
            runtime_dir.map(|base| base.join(&name)),
            data_root.map(|base| base.join(format!("{name}-{computer}"))),
            Some(tmp.join(&name)),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    /// Opens `dir`. Refuses a link, and a folder of someone else's, who could swap the files in it.
    fn open_own_dir(dir: &Path, uid: Uid) -> Result<OwnedFd> {
        let folder = open(
            dir,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        let owner = fstat(&folder)?.st_uid;
        if owner != uid.as_raw() {
            bail!("it belongs to user {owner}, not {}", uid.as_raw());
        }
        Ok(folder)
    }

    /// Opens `dir`, created for `uid` alone if it is missing.
    fn open_lock_dir(dir: &Path, uid: Uid) -> Result<OwnedFd> {
        if let Some(parent) = dir.parent() {
            std::fs::create_dir_all(parent)?;
        }
        match mkdir(dir, Mode::RWXU) {
            Ok(()) | Err(Errno::EXIST) => {}
            Err(e) => return Err(e.into()),
        }
        // Everything from here on uses the opened folder, not its path, which could change
        let folder = open_own_dir(dir, uid)?;
        // Too open, or, when it was made under a strict umask, closed to its own user
        let all = Mode::RWXU | Mode::RWXG | Mode::RWXO;
        if Mode::from_raw_mode(fstat(&folder)?.st_mode) & all != Mode::RWXU {
            fchmod(&folder, Mode::RWXU)?;
        }
        Ok(folder)
    }

    /// Adds the lock in `dir` to `held`, without a port. False means another instance holds it.
    pub fn take(dir: &Path, uid: Uid, held: &mut Vec<File>) -> Result<bool> {
        // CLOEXEC, or the server would inherit the lock and outlive the launcher with it
        let file = File::from(openat(
            open_lock_dir(dir, uid)?,
            LOCK_FILE,
            OFlags::WRONLY | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )?);
        // Two of the folders can be one, reached by two paths. flock would refuse this second open
        // file because of our own lock, so look for that first
        let id = |file: &File| fstat(file).map(|stat| (stat.st_dev, stat.st_ino));
        let this = id(&file)?;
        for other in held.iter() {
            if id(other)? == this {
                return Ok(true);
            }
        }
        match flock(&file, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => {
                write_port(&file, None); // the last launcher's port may still be there
                held.push(file);
                Ok(true)
            }
            Err(Errno::WOULDBLOCK) => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    /// Takes the lock in every one of `dirs` that can hold one, and keeps them all, because another
    /// start may see only some of these folders. `None` means another instance holds one of them;
    /// the locks taken before it are free again. A folder that cannot hold a lock (root created the
    /// one above it, say) is logged and passed over, since running without a guard is worse.
    pub fn acquire_all(dirs: &[PathBuf], uid: Uid) -> Result<Option<InstanceGuard>> {
        let mut held = Vec::new();
        let mut failures = Vec::new();
        let mut denied = false;
        for dir in dirs {
            match take(dir, uid, &mut held) {
                Ok(true) => {}
                Ok(false) => {
                    denied = true;
                    break;
                }
                Err(e) => failures.push(format!("no instance lock in {}: {e:#}", dir.display())),
            }
        }
        if held.is_empty() && !denied {
            bail!("{}", failures.join("; "));
        }
        for failure in &failures {
            crate::log::warn(&format!("{failure}; passed over"));
        }
        if denied {
            return Ok(None);
        }
        Ok(Some(InstanceGuard { files: held }))
    }

    /// This computer's name, from the kernel. Empty when it has none.
    fn computer_name() -> Vec<u8> {
        uname().nodename().to_bytes().to_vec()
    }

    /// The lock folders of a launcher started in this process's environment.
    pub fn own_lock_dirs(uid: Uid) -> Vec<PathBuf> {
        let runtime_dir = std::env::var("XDG_RUNTIME_DIR").ok();
        let data_root = crate::config::data_root_from_env().ok();
        lock_dirs(
            runtime_dir.as_deref(),
            data_root.as_deref(),
            Path::new("/tmp"),
            &computer_name(),
            uid,
        )
    }

    pub fn acquire(_name: &str) -> Result<Option<InstanceGuard>> {
        let uid = geteuid();
        // Said here and not in `own_lock_dirs`, which a waiting start calls again and again
        if computer_name().is_empty() {
            crate::log::warn("no instance lock in the data folder: this computer has no name");
        }
        acquire_all(&own_lock_dirs(uid), uid)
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

    #[cfg(unix)]
    mod unix {
        use super::*;
        use anyhow::Result;
        use rustix::process::{geteuid, Uid};
        use std::fs;
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
        use std::path::{Path, PathBuf};

        fn mode(path: &Path) -> u32 {
            fs::metadata(path).unwrap().permissions().mode() & 0o777
        }

        fn acquire_in(dir: &Path, uid: Uid) -> Result<Option<InstanceGuard>> {
            acquire_all(&[dir.to_path_buf()], uid)
        }

        /// A start that sees `dirs`. `None` when it is denied.
        fn start(dirs: &[PathBuf]) -> Option<InstanceGuard> {
            acquire_all(dirs, geteuid()).unwrap()
        }

        #[test]
        fn second_acquire_is_denied_while_first_held() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join("lock");
            let g1 = acquire_in(&dir, geteuid()).unwrap();
            assert!(g1.is_some());
            assert!(acquire_in(&dir, geteuid()).unwrap().is_none());
            drop(g1);
            assert!(acquire_in(&dir, geteuid()).unwrap().is_some());
        }

        #[test]
        fn second_launch_reads_the_port_only_while_the_server_listens() {
            let tmp = tempfile::tempdir().unwrap();
            let dirs = [tmp.path().join("lock")];
            let port = || running_port_in(&dirs, geteuid());
            assert_eq!(port(), None, "nothing runs");
            let guard = start(&dirs).unwrap();
            assert_eq!(port(), None, "still starting");
            guard.publish_port(Some(65535));
            assert_eq!(port(), Some(65535));
            guard.publish_port(Some(8137));
            assert_eq!(port(), Some(8137));
            guard.publish_port(None);
            assert_eq!(port(), None, "the server ended");

            // A launcher that was killed leaves its port. The next one clears it.
            guard.publish_port(Some(8137));
            drop(guard);
            assert_eq!(port(), None, "the launcher ended");
            let _next = start(&dirs).unwrap();
            assert_eq!(port(), None, "the next one is still starting");
        }

        #[test]
        fn a_launch_that_sees_other_folders_reads_the_same_port() {
            let tmp = tempfile::tempdir().unwrap();
            let [run, data, shared] = ["run", "data", "shared"].map(|name| tmp.path().join(name));
            let with = [run, shared.clone()];
            let without = [data, shared];
            for (first, second) in [(&with, &without), (&without, &with)] {
                let running = start(first).unwrap();
                running.publish_port(Some(8137));
                assert!(start(second).is_none());
                assert_eq!(running_port_in(second, geteuid()), Some(8137));
            }
        }

        #[test]
        fn a_port_in_a_lock_that_nobody_holds_is_passed_over() {
            let tmp = tempfile::tempdir().unwrap();
            let [killed, running] = ["killed", "running"].map(|name| tmp.path().join(name));
            start(std::slice::from_ref(&killed))
                .unwrap()
                .publish_port(Some(1111));
            let guard = start(std::slice::from_ref(&running)).unwrap();
            let port = || running_port_in(&[killed.clone(), running.clone()], geteuid());
            assert_eq!(port(), None, "still starting");
            guard.publish_port(Some(8137));
            assert_eq!(port(), Some(8137));
        }

        #[test]
        fn an_old_port_is_gone_before_the_next_folder_is_tried() {
            let tmp = tempfile::tempdir().unwrap();
            let dirs = ["first", "later"].map(|name| tmp.path().join(name));
            start(&dirs[..1]).unwrap().publish_port(Some(1111));
            let old = fs::read_to_string(dirs[0].join(LOCK_FILE)).unwrap();
            assert_eq!(old, "1111", "a killed launcher leaves its port");

            let mut files = Vec::new();
            assert!(take(&dirs[0], geteuid(), &mut files).unwrap());
            let port = || running_port_in(&dirs, geteuid());
            assert_eq!(port(), None, "the later folder is still missing");
            let guard = InstanceGuard { files };
            guard.publish_port(Some(8137));
            assert_eq!(port(), Some(8137));
        }

        #[test]
        #[cfg(target_os = "linux")]
        fn reads_the_port_only_when_somebody_holds_the_lock() {
            use rustix::fs::inotify::{add_watch, init, CreateFlags, WatchFlags};
            use rustix::io::Errno;
            let tmp = tempfile::tempdir().unwrap();
            let dirs = [tmp.path().join("lock")];
            let guard = start(&dirs).unwrap();
            guard.publish_port(Some(8137));

            let reads = init(CreateFlags::NONBLOCK | CreateFlags::CLOEXEC).unwrap();
            add_watch(&reads, dirs[0].join(LOCK_FILE), WatchFlags::ACCESS).unwrap();
            let was_read = || match rustix::io::read(&reads, &mut [0u8; 64]) {
                Ok(_) => true,
                Err(Errno::WOULDBLOCK) => false,
                Err(e) => panic!("{e}"),
            };
            assert_eq!(running_port_in(&dirs, geteuid()), Some(8137));
            assert!(was_read(), "somebody holds the lock");
            drop(guard);
            assert_eq!(running_port_in(&dirs, geteuid()), None);
            assert!(!was_read(), "nobody holds the lock");
        }

        #[test]
        fn does_not_read_a_port_that_someone_else_could_have_written() {
            let tmp = tempfile::tempdir().unwrap();
            let dirs = [tmp.path().join("lock")];
            let guard = start(&dirs).unwrap();
            guard.publish_port(Some(8137));
            let someone_else = Uid::from_raw(geteuid().as_raw() + 1);
            assert_eq!(running_port_in(&dirs, someone_else), None);
            let link = tmp.path().join("link");
            symlink(&dirs[0], &link).unwrap();
            assert_eq!(running_port_in(&[link], geteuid()), None);
        }

        #[test]
        fn no_two_users_or_levels_share_a_folder() {
            let base = Path::new("/base");
            for runtime_dir in [Some("/base"), Some(""), None] {
                for data_root in [Some(base), None] {
                    let [root, user, other] = [0, 1000, 1001].map(|id| {
                        lock_dirs(runtime_dir, data_root, base, b"pc", Uid::from_raw(id))
                    });
                    assert!(!root.is_empty());
                    assert!(root.iter().all(|d| !user.contains(d) && !other.contains(d)));
                    assert!(user.iter().all(|d| !other.contains(d)));
                }
            }
        }

        #[test]
        fn user_and_admin_instances_coexist() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = |id| lock_dirs(None, None, tmp.path(), b"pc", Uid::from_raw(id)).remove(0);
            let user = acquire_in(&dir(1000), geteuid()).unwrap();
            let admin = acquire_in(&dir(0), geteuid()).unwrap();
            assert!(user.is_some() && admin.is_some());
            assert!(acquire_in(&dir(1000), geteuid()).unwrap().is_none());
            assert!(acquire_in(&dir(0), geteuid()).unwrap().is_none());
        }

        #[test]
        fn prefers_the_runtime_folder_then_the_data_root_then_tmp() {
            let uid = Uid::from_raw(1000);
            assert_eq!(
                lock_dirs(
                    Some("/run/u"),
                    Some(Path::new("/data")),
                    Path::new("/tmp"),
                    b"pc",
                    uid
                ),
                [
                    Path::new("/run/u/svgedit-user-1000"),
                    Path::new("/data/svgedit-user-1000-pc"),
                    Path::new("/tmp/svgedit-user-1000"),
                ]
            );
        }

        #[test]
        fn a_folder_that_cannot_be_written_still_leaves_a_guard() {
            let tmp = tempfile::tempdir().unwrap();
            let read_only = tmp.path().join("read-only");
            fs::create_dir(&read_only).unwrap();
            fs::set_permissions(&read_only, fs::Permissions::from_mode(0o500)).unwrap();
            // Not a folder at all, which stops root as well
            let file = tmp.path().join("file");
            fs::write(&file, "").unwrap();

            for unusable in [&read_only, &file] {
                let dirs = lock_dirs(unusable.to_str(), None, tmp.path(), b"pc", geteuid());
                let first = acquire_all(&dirs, geteuid()).unwrap();
                assert!(first.is_some());
                assert!(acquire_all(&dirs, geteuid()).unwrap().is_none());
            }
        }

        #[test]
        fn starts_with_and_without_a_runtime_folder_see_each_other() {
            let tmp = tempfile::tempdir().unwrap();
            let run = tmp.path().join("run");
            let data = tmp.path().join("data");
            let with = lock_dirs(run.to_str(), Some(&data), tmp.path(), b"pc", geteuid());
            let without = lock_dirs(None, Some(&data), tmp.path(), b"pc", geteuid());
            for (first, second) in [(&with, &without), (&without, &with)] {
                let running = start(first);
                assert!(running.is_some());
                assert!(start(second).is_none());
                drop(running);
                assert!(start(second).is_some());
            }
        }

        /// The folders of a start on `computer`. `place` holds its runtime folder and its /tmp; the
        /// data folder is one for all.
        fn dirs_on(shared: &Path, place: &str, computer: &[u8]) -> Vec<PathBuf> {
            let [run, tmp] = ["run", "tmp"].map(|name| shared.join(place).join(name));
            let data = shared.join("data");
            lock_dirs(run.to_str(), Some(&data), &tmp, computer, geteuid())
        }

        #[test]
        fn two_computers_that_share_a_data_folder_each_run_their_own() {
            let tmp = tempfile::tempdir().unwrap();
            let [one, two] = ["one", "two"].map(|pc| dirs_on(tmp.path(), pc, pc.as_bytes()));
            let first = start(&one).unwrap();
            first.publish_port(Some(1111));
            let second = start(&two).expect("the other computer's lock is in the way");
            assert_eq!(running_port_in(&two, geteuid()), None, "still starting");
            second.publish_port(Some(2222));
            assert_eq!(running_port_in(&one, geteuid()), Some(1111));
            assert_eq!(running_port_in(&two, geteuid()), Some(2222));
        }

        #[test]
        fn starts_on_one_computer_meet_in_the_data_folder() {
            let tmp = tempfile::tempdir().unwrap();
            let [first, second] = ["first", "second"].map(|at| dirs_on(tmp.path(), at, b"pc"));
            let running = start(&first).unwrap();
            running.publish_port(Some(8137));
            assert!(start(&second).is_none());
            assert_eq!(running_port_in(&second, geteuid()), Some(8137));
        }

        #[test]
        fn starts_on_one_computer_meet_in_tmp_even_when_one_cannot_read_its_name() {
            for (one, other) in [("pc", "pc"), ("pc", ""), ("", "pc"), ("", "")] {
                let tmp = tempfile::tempdir().unwrap();
                let [first, second] = [("first", one), ("second", other)].map(|(at, computer)| {
                    let [run, data] = ["run", "data"].map(|name| tmp.path().join(at).join(name));
                    let computer = computer.as_bytes();
                    lock_dirs(run.to_str(), Some(&data), tmp.path(), computer, geteuid())
                });
                let running = start(&first).unwrap();
                running.publish_port(Some(8137));
                assert!(start(&second).is_none(), "{one:?}, {other:?}");
                let port = running_port_in(&second, geteuid());
                assert_eq!(port, Some(8137), "{one:?}, {other:?}");
            }
        }

        #[test]
        fn a_computers_name_is_one_part_of_the_path() {
            for name in [&b"a/b"[..], b"/", b"..", b"../../up", b"a\nb", b"\xff\xfe"] {
                let tmp = tempfile::tempdir().unwrap();
                let dirs = dirs_on(tmp.path(), "own", name);
                let shown = name.escape_ascii();
                assert_eq!(dirs[1].parent(), Some(&*tmp.path().join("data")), "{shown}");
                let _running = start(&dirs).unwrap();
                assert!(dirs[1].join(LOCK_FILE).is_file(), "{shown}");
            }
        }

        #[test]
        fn a_computer_without_a_name_gets_a_guard_outside_the_data_folder() {
            let tmp = tempfile::tempdir().unwrap();
            let dirs = dirs_on(tmp.path(), "own", b"");
            let running = start(&dirs);
            assert!(running.is_some());
            assert!(start(&dirs).is_none());
            assert!(!tmp.path().join("data").exists());
        }

        #[test]
        #[cfg(target_os = "linux")]
        fn takes_the_computers_name_from_the_kernel() {
            let name = fs::read_to_string("/proc/sys/kernel/hostname").unwrap();
            let (data, tmp) = (Path::new("/data"), Path::new("/tmp"));
            let expected = lock_dirs(None, Some(data), tmp, name.trim_end().as_bytes(), geteuid());
            let own = own_lock_dirs(geteuid());
            assert!(
                own.iter()
                    .any(|dir| dir.file_name() == expected[0].file_name()),
                "{own:?} has no {:?}",
                expected[0]
            );
        }

        #[test]
        fn a_runtime_folder_that_appears_later_is_no_second_chance() {
            let tmp = tempfile::tempdir().unwrap();
            let run = tmp.path().join("run");
            // Not a folder yet, so the first start cannot use it
            fs::write(&run, "").unwrap();
            let dirs = lock_dirs(run.to_str(), None, tmp.path(), b"pc", geteuid());
            let running = start(&dirs);
            assert!(running.is_some());
            fs::remove_file(&run).unwrap();
            fs::create_dir(&run).unwrap();
            assert!(start(&dirs).is_none());
        }

        #[test]
        fn a_runtime_folder_that_is_made_again_is_no_second_chance() {
            let tmp = tempfile::tempdir().unwrap();
            let run = tmp.path().join("run");
            let dirs = lock_dirs(run.to_str(), None, tmp.path(), b"pc", geteuid());
            let running = start(&dirs);
            assert!(running.is_some());
            fs::remove_dir_all(&run).unwrap();
            fs::create_dir(&run).unwrap();
            assert!(start(&dirs).is_none());
        }

        #[test]
        fn ignores_a_relative_runtime_folder() {
            let [data, tmp] = ["/data", "/tmp"].map(Path::new);
            let uid = Uid::from_raw(1000);
            for relative in ["run", "./run", "../run"] {
                assert_eq!(
                    lock_dirs(Some(relative), Some(data), tmp, b"pc", uid),
                    lock_dirs(None, Some(data), tmp, b"pc", uid)
                );
            }
        }

        #[test]
        fn a_denied_start_leaves_no_lock_behind() {
            let tmp = tempfile::tempdir().unwrap();
            let [free, taken] = ["free", "taken"].map(|name| tmp.path().join(name));
            let running = start(std::slice::from_ref(&taken));
            assert!(running.is_some());
            assert!(start(&[free.clone(), taken]).is_none());
            assert!(start(&[free]).is_some());
        }

        #[test]
        fn takes_the_locks_on_both_sides_of_an_unusable_folder() {
            let tmp = tempfile::tempdir().unwrap();
            let file = tmp.path().join("file");
            fs::write(&file, "").unwrap();
            let [before, after] = ["before", "after"].map(|name| tmp.path().join(name));
            let running = start(&[before.clone(), file.join("lock"), after.clone()]);
            assert!(running.is_some());
            assert!(start(&[before]).is_none());
            assert!(start(&[after]).is_none());
        }

        #[test]
        fn does_not_deny_itself_a_folder_it_reaches_twice() {
            let tmp = tempfile::tempdir().unwrap();
            let [base, data] = ["base", "data"].map(|name| tmp.path().join(name));
            fs::create_dir(&base).unwrap();
            let link = tmp.path().join("link");
            symlink(&base, &link).unwrap();
            let slash = format!("{}/", base.display());
            for other in [base.as_path(), Path::new(&slash), &link] {
                // The data folder's name is another one, so only these two can be the same folder
                let dirs = lock_dirs(other.to_str(), Some(&data), &base, b"pc", geteuid());
                let running = start(&dirs);
                assert!(running.is_some(), "{}", other.display());
                assert!(start(&dirs).is_none(), "{}", other.display());
                drop(running);
                assert!(start(&dirs).is_some(), "{}", other.display());
            }
        }

        #[test]
        fn names_every_folder_it_tried_when_none_can_be_used() {
            let tmp = tempfile::tempdir().unwrap();
            let file = tmp.path().join("file");
            fs::write(&file, "").unwrap();
            let dirs = [file.join("one"), file.join("two")];
            let error = acquire_all(&dirs, geteuid()).err().unwrap().to_string();
            for dir in &dirs {
                assert!(error.contains(dir.to_str().unwrap()), "{error}");
            }
        }

        #[test]
        fn does_not_follow_a_planted_folder_link() {
            let tmp = tempfile::tempdir().unwrap();
            let target = tmp.path().join("target");
            fs::create_dir(&target).unwrap();
            let dir = tmp.path().join("lock");
            symlink(&target, &dir).unwrap();
            assert!(acquire_in(&dir, geteuid()).is_err());
            assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        }

        #[test]
        fn does_not_follow_a_planted_file_link() {
            let tmp = tempfile::tempdir().unwrap();
            let target = tmp.path().join("target");
            let dir = tmp.path().join("lock");
            fs::create_dir(&dir).unwrap();
            symlink(&target, dir.join(LOCK_FILE)).unwrap();
            assert!(acquire_in(&dir, geteuid()).is_err());
            assert!(!target.exists());
        }

        #[test]
        fn refuses_a_folder_that_belongs_to_someone_else() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join("lock");
            fs::create_dir(&dir).unwrap();
            // The folder is this user's, so asking as another id is the same mismatch
            let someone_else = Uid::from_raw(geteuid().as_raw() + 1);
            assert!(acquire_in(&dir, someone_else).is_err());
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        }

        #[test]
        fn keeps_the_folder_and_the_lock_file_private() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join("lock");
            drop(acquire_in(&dir, geteuid()).unwrap());
            assert_eq!(mode(&dir), 0o700);
            assert_eq!(mode(&dir.join(LOCK_FILE)), 0o600);

            fs::set_permissions(&dir, fs::Permissions::from_mode(0o777)).unwrap();
            drop(acquire_in(&dir, geteuid()).unwrap());
            assert_eq!(mode(&dir), 0o700);
        }

        #[test]
        fn opens_up_a_folder_made_under_a_strict_umask() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join("lock");
            fs::create_dir(&dir).unwrap();
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o600)).unwrap();
            assert!(acquire_in(&dir, geteuid()).unwrap().is_some());
            assert_eq!(mode(&dir), 0o700);
        }

        #[test]
        fn a_child_process_does_not_inherit_the_lock() {
            let tmp = tempfile::tempdir().unwrap();
            let guard = acquire_in(&tmp.path().join("lock"), geteuid())
                .unwrap()
                .unwrap();
            assert!(rustix::io::fcntl_getfd(&guard.files[0])
                .unwrap()
                .contains(rustix::io::FdFlags::CLOEXEC));
        }

        #[test]
        fn is_elevated_when_the_files_it_creates_belong_to_root() {
            let file = tempfile::NamedTempFile::new().unwrap();
            let owner = file.as_file().metadata().unwrap().uid();
            assert_eq!(is_elevated(), owner == 0);
        }
    }

    #[test]
    fn mutex_name_is_branded_and_privilege_suffixed() {
        let n = current_mutex_name();
        assert!(n.contains("svgedit-SingleInstance"));
        assert!(n.ends_with("User") || n.ends_with("Admin"));
    }
}
