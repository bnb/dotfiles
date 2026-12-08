//! Fixtures shared by the test binaries: isolated git repos and a way to run `coord`.

#![allow(dead_code)] // each test binary uses its own subset

use std::path::Path;
use std::process::{Command, Output};

/// Keeps the user's global config (signing through 1Password, conditional includes) out of
/// every git process a test starts, coord's own included.
pub const ISOLATED_GIT: [(&str, &str); 2] = [("GIT_CONFIG_GLOBAL", "/dev/null"), ("GIT_CONFIG_NOSYSTEM", "1")];

/// Runs git in `dir` and returns its trimmed stdout, panicking on failure.
pub fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git").arg("-C").arg(dir).args(args).envs(ISOLATED_GIT).output().expect("git runs");
    assert!(output.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim_end().to_owned()
}

/// A fresh repo on `main` with an identity, so commits work without global config.
pub fn init_repo(dir: &Path) {
    std::fs::create_dir_all(dir).expect("repo dir");
    git(dir, &["init", "-q", "-b", "main"]);
    git(dir, &["config", "user.name", "test"]);
    git(dir, &["config", "user.email", "test@localhost"]);
    git(dir, &["config", "commit.gpgsign", "false"]);
}

/// Writes `files` and commits them all.
pub fn commit(dir: &Path, message: &str, files: &[(&str, &str)]) {
    for (name, content) in files {
        std::fs::write(dir.join(name), content).expect("write file");
    }
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "--allow-empty", "-m", message]);
}

/// Runs the built `coord` binary with isolated git config and extra environment.
pub fn coord(args: &[&str], envs: &[(&str, &Path)]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_coord"))
        .args(args)
        .envs(ISOLATED_GIT)
        .envs(envs.iter().map(|(key, value)| (*key, value.as_os_str())))
        .output()
        .expect("coord runs")
}

pub fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

pub fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

/// Runs coord, asserts it succeeded, and parses its JSON output.
pub fn coord_json(args: &[&str], envs: &[(&str, &Path)]) -> serde_json::Value {
    let output = coord(args, envs);
    assert!(output.status.success(), "coord {args:?} failed: {}", stderr(&output));
    serde_json::from_slice(&output.stdout).expect("coord prints JSON")
}

/// A GraphQL answer recorded from a real PR with `src/why/query.graphql`.
pub fn fixture(name: &str) -> serde_json::Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("fixture")).expect("fixture is JSON")
}

/// Puts a `gh` in `dir/bin` that saves its arguments to `dir/gh-args`, prints `answer`, and exits
/// with `code`. Returns a PATH with it first, so coord finds it before the real one.
pub fn fake_gh(dir: &Path, answer: &str, code: i32) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).expect("bin dir");
    std::fs::write(dir.join("gh-answer"), answer).expect("answer");
    let script = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{args}'\ncat '{answer}'\nexit {code}\n",
        args = dir.join("gh-args").display(),
        answer = dir.join("gh-answer").display(),
    );
    let gh = bin.join("gh");
    std::fs::write(&gh, script).expect("fake gh");
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&path))).expect("PATH").into()
}

/// A repo pushed to a bare `origin.git` the way GitHub serves it: `main`, plus each PR's head
/// at `refs/pull/<n>/head`. `work` is where commits get made, `clone` what coord watches.
pub struct Remote {
    pub work: std::path::PathBuf,
    pub origin: std::path::PathBuf,
    pub clone: std::path::PathBuf,
}

impl Remote {
    /// Starts `main` with `files` and clones it.
    pub fn new(dir: &Path, files: &[(&str, &str)]) -> Self {
        let (work, origin, clone) = (dir.join("work"), dir.join("origin.git"), dir.join("clone"));
        init_repo(&work);
        commit(&work, "base", files);
        git(dir, &["init", "-q", "--bare", "-b", "main", &origin.display().to_string()]);
        git(&work, &["remote", "add", "origin", &origin.display().to_string()]);
        git(&work, &["push", "-q", "origin", "main"]);
        git(dir, &["clone", "-q", &origin.display().to_string(), &clone.display().to_string()]);
        Self { work, origin, clone }
    }

    /// Commits `files` on a branch off `main` and publishes it as PR `n`'s head.
    pub fn open_pr(&self, n: u64, files: &[(&str, &str)]) {
        git(&self.work, &["switch", "-q", "-c", &format!("pr-{n}"), "main"]);
        commit(&self.work, &format!("pr {n}"), files);
        git(&self.work, &["push", "-q", "origin", &format!("HEAD:refs/pull/{n}/head")]);
        git(&self.work, &["switch", "-q", "main"]);
    }

    /// Commits `files` on `main`, pushes it, and returns the new tip.
    pub fn move_main(&self, message: &str, files: &[(&str, &str)]) -> String {
        commit(&self.work, message, files);
        git(&self.work, &["push", "-q", "origin", "main"]);
        git(&self.work, &["rev-parse", "main"])
    }
}

/// A running `coord why --watch`, read a line at a time.
pub struct Watching {
    child: std::process::Child,
    lines: std::sync::mpsc::Receiver<String>,
}

impl Watching {
    pub fn spawn(args: &[&str], envs: &[(&str, &Path)]) -> Self {
        use std::io::BufRead;
        let mut child = Command::new(env!("CARGO_BIN_EXE_coord"))
            .args(args)
            .envs(ISOLATED_GIT)
            .envs(envs.iter().map(|(key, value)| (*key, value.as_os_str())))
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("coord starts");
        let stdout = child.stdout.take().expect("stdout");
        let (send, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
                let _ = send.send(line);
            }
        });
        Self { child, lines }
    }

    /// The next line coord logs, failing the test if none comes within a minute.
    pub fn next_line(&mut self) -> String {
        match self.lines.recv_timeout(std::time::Duration::from_secs(60)) {
            Ok(line) => line,
            Err(_) => {
                use std::io::Read;
                let _ = self.child.kill();
                let mut stderr = String::new();
                if let Some(mut pipe) = self.child.stderr.take() {
                    let _ = pipe.read_to_string(&mut stderr);
                }
                panic!("coord logged nothing within a minute; stderr: {stderr}");
            }
        }
    }

    /// Sends SIGTERM and returns the exit code with every line logged since the last read. A watcher
    /// still running 30 seconds later ignored the signal: it gets killed, and the code is `None`.
    pub fn stop(mut self) -> (Option<i32>, Vec<String>) {
        use rustix::process::{Pid, Signal, kill_process};
        kill_process(Pid::from_child(&self.child), Signal::TERM).expect("SIGTERM");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let code = loop {
            if let Some(status) = self.child.try_wait().expect("coord's status") {
                break status.code();
            }
            if std::time::Instant::now() > deadline {
                let _ = self.child.kill();
                break None;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        (code, self.lines.iter().collect())
    }
}

/// A test that panics before `stop` would otherwise leave its watcher running for good.
impl Drop for Watching {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The `conflict` events in a prwatch PR file, each as (state, files).
pub fn conflict_events(path: &Path) -> Vec<(String, Vec<String>)> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    text.lines()
        // Lines that aren't JSON are skipped, as coord skips them.
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|event| event["event"] == "conflict")
        .map(|event| {
            let files = event["files"].as_array().expect("files").iter().map(|f| f.as_str().expect("path").to_owned());
            (event["state"].as_str().expect("state").to_owned(), files.collect())
        })
        .collect()
}
