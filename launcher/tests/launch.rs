//! Runs the built launcher with stand-ins for Node and the browser, and looks at which Node ran
//! and which address the browser was given.
//! These tests run on Unix only. The launcher on Windows is looked at in the Windows guests.
#![cfg(unix)]

use rustix::fs::{flock, FlockOperation};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tempfile::TempDir;

/// One test at a time. A process that another test starts would inherit a script this one still
/// has open for writing, and the system does not run such a script.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

struct App {
    dir: TempDir,
    _turn: MutexGuard<'static, ()>,
    _user_turn: File,
}

/// Every launcher of one user holds the same lock in /tmp, so another run of these tests, from
/// another checkout, has to wait. The user's own svgedit can hold it for hours, so that is said.
fn wait_for_other_runs() -> File {
    let user = rustix::process::geteuid();
    let id = user.as_raw();
    let file = File::create(format!("/tmp/svgedit-launch-tests-{id}")).unwrap();
    flock(&file, FlockOperation::LockExclusive).unwrap();
    let level = if user.is_root() { "admin" } else { "user" };
    if let Ok(lock) = File::open(format!("/tmp/svgedit-{level}-{id}/instance.lock")) {
        assert!(
            flock(&lock, FlockOperation::NonBlockingLockShared).is_ok(),
            "svgedit is running on this computer; quit it and run the tests again"
        );
    }
    file
}

/// A running launcher, stopped the way a user's system stops it.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let pid = rustix::process::Pid::from_child(&self.0);
        if self.0.try_wait().unwrap().is_none() {
            rustix::process::kill_process(pid, rustix::process::Signal::TERM).unwrap();
            self.0.wait().unwrap();
        }
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn script(path: &Path, body: &str) {
    write(path, &format!("#!/bin/sh\n{body}\n"));
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// Something that answers /healthz like a server of ours, until the tests end.
fn healthy_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for mut socket in listener.incoming().flatten() {
            let _ = socket.read(&mut [0u8; 256]);
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
        }
    });
    port
}

impl App {
    fn new() -> Self {
        let turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let app = Self {
            dir: tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap(),
            _turn: turn,
            _user_turn: wait_for_other_runs(),
        };
        write(&app.at("app/current/dist/server/index.js"), "");
        fs::hard_link(env!("CARGO_BIN_EXE_svgedit"), app.at("app/current/svgedit")).unwrap();
        fs::create_dir_all(app.at("runtime")).unwrap();
        let opened = app.at("opened");
        script(
            &app.at("bin/xdg-open"),
            &format!("echo \"$1\" >> '{}'", opened.display()),
        );
        app
    }

    fn at(&self, path: &str) -> PathBuf {
        self.dir.path().join(path)
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.at(path)).unwrap_or_default()
    }

    /// A stand-in for Node that says it ran, and prints what our server prints.
    fn node(&self, path: &str, name: &str, port: u16) {
        let ran = self.at("ran");
        script(
            &self.at(path),
            &format!(
                "echo {name} >> '{}'\necho 'svgedit server listening on http://127.0.0.1:{port}/'\nexec sleep 1000000",
                ran.display()
            ),
        );
    }

    fn launcher(&self) -> Command {
        let mut command = Command::new(self.at("app/current/svgedit"));
        command
            .env_clear()
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", self.at("bin").display()),
            )
            .env("HOME", self.at("home"))
            .env("XDG_RUNTIME_DIR", self.at("runtime"))
            .env("SVGEDIT_DATA_ROOT", self.at("data"))
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        command
    }

    /// Start the launcher and wait until it opened the browser, gave up or ended.
    fn start(&self, command: &mut Command) -> Running {
        let mut running = Running(command.spawn().unwrap());
        self.wait_for_browser(1, || running.0.try_wait().unwrap().is_some());
        running
    }

    /// Start the launcher while another one runs, and wait until it ended. One that starts a server
    /// of its own never ends by itself, so that is looked for as well.
    fn start_again(&self, command: &mut Command) {
        let mut again = Running(command.spawn().unwrap());
        loop {
            let ended = again.0.try_wait().unwrap();
            assert_eq!(self.read("ran"), "bundled\n", "it started a second server");
            if let Some(status) = ended {
                assert!(status.success(), "it ended with {status}");
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn wait_for_browser(&self, times: usize, mut ended: impl FnMut() -> bool) {
        let log = "data/logs/svgedit-launcher.log";
        while self.read("opened").lines().count() < times
            && !self.read(log).contains("not opening")
            && !ended()
        {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

const BUNDLED: &str = "app/current/seed/node/node";

#[test]
fn runs_the_node_that_ships_with_it() {
    for elsewhere in [
        "data/dependencies/node/node",
        "data/dependencies/node/bin/node",
    ] {
        let app = App::new();
        app.node(BUNDLED, "bundled", healthy_server());
        app.node(elsewhere, "other", healthy_server());
        let _running = app.start(&mut app.launcher());
        assert_eq!(app.read("ran"), "bundled\n", "with a Node in {elsewhere}");
    }
}

#[test]
fn runs_the_node_that_svgedit_deps_path_names() {
    let app = App::new();
    app.node(BUNDLED, "bundled", healthy_server());
    app.node("chosen/node/node", "chosen", healthy_server());
    let _running = app.start(app.launcher().env("SVGEDIT_DEPS_PATH", app.at("chosen")));
    assert_eq!(app.read("ran"), "chosen\n");
}

/// On Windows all users share config.json, and only the first of them can write it.
#[test]
fn opens_its_own_server_when_config_json_names_another() {
    let app = App::new();
    let (own, first_users) = (healthy_server(), healthy_server());
    let config = app.at("data/config.json");
    write(&config, &format!("{{\"webPort\":{first_users}}}"));
    fs::set_permissions(&config, fs::Permissions::from_mode(0o444)).unwrap();
    app.node(BUNDLED, "bundled", own);

    let _running = app.start(&mut app.launcher());
    let url = format!("http://localhost:{own}/\n");
    assert_eq!(app.read("opened"), url);

    // Starting the app again only opens the browser, on the same server.
    app.start_again(&mut app.launcher());
    app.wait_for_browser(2, || false);
    assert_eq!(app.read("opened"), url.repeat(2));

    // So does a start that sees neither its runtime folder nor its data folder.
    let mut elsewhere = app.launcher();
    elsewhere
        .env_remove("XDG_RUNTIME_DIR")
        .env("SVGEDIT_DATA_ROOT", app.at("other-data"));
    app.start_again(&mut elsewhere);
    app.wait_for_browser(3, || {
        let log = "other-data/logs/svgedit-launcher.log";
        app.read(log).contains("not opening")
    });
    assert_eq!(app.read("opened"), url.repeat(3));
    assert_eq!(app.read("ran"), "bundled\n");
}
