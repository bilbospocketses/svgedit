// Single-instance guard for the launcher.
//
// Prevents double-launching the svgedit launcher. A Windows named mutex in
// the Local namespace (suffixed with the process token elevation) is used on
// Windows; an exclusive flock on a lock file is used on unix. The unix lock
// file sits in a folder of its own per level and user, so nothing another
// user (root included) creates can get in the way.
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
#[allow(unused_imports)]
pub use imp::InstanceGuard;
#[cfg(all(test, unix))]
use imp::{acquire_first, acquire_in, lock_dirs, LOCK_FILE};

#[cfg(windows)]
mod imp {
    use anyhow::Result;

    pub struct InstanceGuard {
        handle: windows::Win32::Foundation::HANDLE,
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
        Ok(Some(InstanceGuard { handle }))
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
    use anyhow::{bail, Context, Result};
    use rustix::fs::{fchmod, flock, fstat, mkdir, open, openat, FlockOperation, Mode, OFlags};
    use rustix::io::Errno;
    use rustix::process::{geteuid, Uid};
    use std::os::fd::OwnedFd;
    use std::path::{Path, PathBuf};

    pub const LOCK_FILE: &str = "instance.lock";

    pub struct InstanceGuard {
        pub(super) _file: OwnedFd,
    }

    // The effective id, because it decides who owns the files this process creates
    pub fn is_elevated() -> bool {
        geteuid().is_root()
    }

    /// The folders that can hold this user's lock, best first. The name carries the level and the
    /// user id, so no two users ever need the same folder, wherever they share the one above it.
    pub fn lock_dirs(
        runtime_dir: Option<&str>,
        data_root: Option<&Path>,
        tmp: &Path,
        uid: Uid,
    ) -> Vec<PathBuf> {
        let level = if uid.is_root() { "admin" } else { "user" };
        let name = format!("svgedit-{level}-{}", uid.as_raw());
        let runtime_dir = runtime_dir.filter(|dir| !dir.is_empty()).map(Path::new);
        [runtime_dir, data_root, Some(tmp)]
            .into_iter()
            .flatten()
            .map(|base| base.join(&name))
            .collect()
    }

    /// Opens `dir`, created for `uid` alone if it is missing. Refuses a link, and a folder of
    /// someone else's, who could swap the files in it.
    fn open_lock_dir(dir: &Path, uid: Uid) -> Result<OwnedFd> {
        if let Some(parent) = dir.parent() {
            std::fs::create_dir_all(parent)?;
        }
        match mkdir(dir, Mode::RWXU) {
            Ok(()) | Err(Errno::EXIST) => {}
            Err(e) => return Err(e.into()),
        }
        let folder = open(
            dir,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        // Everything from here on uses the opened folder, not its path, which could change
        let stat = fstat(&folder)?;
        if stat.st_uid != uid.as_raw() {
            bail!("it belongs to user {}, not {}", stat.st_uid, uid.as_raw());
        }
        if Mode::from_raw_mode(stat.st_mode).intersects(Mode::RWXG | Mode::RWXO) {
            fchmod(&folder, Mode::RWXU)?;
        }
        Ok(folder)
    }

    /// Takes the lock in `dir`. `None` means another instance holds it.
    pub fn acquire_in(dir: &Path, uid: Uid) -> Result<Option<InstanceGuard>> {
        let lock = || -> Result<Option<InstanceGuard>> {
            // CLOEXEC, or the server would inherit the lock and outlive the launcher with it
            let file = openat(
                open_lock_dir(dir, uid)?,
                LOCK_FILE,
                OFlags::WRONLY | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                Mode::RUSR | Mode::WUSR,
            )?;
            match flock(&file, FlockOperation::NonBlockingLockExclusive) {
                Ok(()) => Ok(Some(InstanceGuard { _file: file })),
                Err(Errno::WOULDBLOCK) => Ok(None),
                Err(e) => Err(e.into()),
            }
        };
        lock().with_context(|| format!("no instance lock in {}", dir.display()))
    }

    /// Takes the lock in the first of `dirs` that can hold one. A folder that cannot (root created
    /// the one above it, say) is logged and passed over, since running without a guard is worse.
    pub fn acquire_first(dirs: &[PathBuf], uid: Uid) -> Result<Option<InstanceGuard>> {
        let mut failures = Vec::new();
        for dir in dirs {
            match acquire_in(dir, uid) {
                Ok(outcome) => {
                    for failure in &failures {
                        crate::log::warn(&format!("{failure}; used {}", dir.display()));
                    }
                    return Ok(outcome);
                }
                Err(e) => failures.push(format!("{e:#}")),
            }
        }
        bail!("{}", failures.join("; "))
    }

    pub fn acquire(_name: &str) -> Result<Option<InstanceGuard>> {
        let runtime_dir = std::env::var("XDG_RUNTIME_DIR").ok();
        let data_root = crate::config::data_root_from_env().ok();
        let uid = geteuid();
        let dirs = lock_dirs(
            runtime_dir.as_deref(),
            data_root.as_deref(),
            Path::new("/tmp"),
            uid,
        );
        acquire_first(&dirs, uid)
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

    #[cfg(unix)]
    mod unix {
        use super::*;
        use rustix::process::{geteuid, Uid};
        use std::fs;
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
        use std::path::Path;

        fn mode(path: &Path) -> u32 {
            fs::metadata(path).unwrap().permissions().mode() & 0o777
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
        fn no_two_users_or_levels_share_a_folder() {
            let base = Path::new("/base");
            for runtime_dir in [Some("/base"), Some(""), None] {
                for data_root in [Some(base), None] {
                    let [root, user, other] = [0, 1000, 1001]
                        .map(|id| lock_dirs(runtime_dir, data_root, base, Uid::from_raw(id)));
                    assert!(!root.is_empty());
                    assert!(root.iter().all(|d| !user.contains(d) && !other.contains(d)));
                    assert!(user.iter().all(|d| !other.contains(d)));
                }
            }
        }

        #[test]
        fn user_and_admin_instances_coexist() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = |id| lock_dirs(None, None, tmp.path(), Uid::from_raw(id)).remove(0);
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
                    uid
                ),
                [
                    Path::new("/run/u/svgedit-user-1000"),
                    Path::new("/data/svgedit-user-1000"),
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
                let dirs = lock_dirs(unusable.to_str(), None, tmp.path(), geteuid());
                let first = acquire_first(&dirs, geteuid()).unwrap();
                assert!(first.is_some());
                assert!(acquire_first(&dirs, geteuid()).unwrap().is_none());
            }
        }

        #[test]
        fn names_every_folder_it_tried_when_none_can_be_used() {
            let tmp = tempfile::tempdir().unwrap();
            let file = tmp.path().join("file");
            fs::write(&file, "").unwrap();
            let dirs = [file.join("one"), file.join("two")];
            let error = acquire_first(&dirs, geteuid()).err().unwrap().to_string();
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
        fn a_child_process_does_not_inherit_the_lock() {
            let tmp = tempfile::tempdir().unwrap();
            let guard = acquire_in(&tmp.path().join("lock"), geteuid())
                .unwrap()
                .unwrap();
            assert!(rustix::io::fcntl_getfd(&guard._file)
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
