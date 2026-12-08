//! `coord why --watch`: follows prwatch's `branch-main.jsonl` the way `tail -F` does, and each
//! time main moves, fetches, reruns the local conflict check for every PR, and appends a
//! `conflict` event to each PR's `pr-<n>.jsonl` whose state changed. GitHub sends no event when
//! mergeability changes; this is the event. Nothing here calls GitHub's API. It runs until
//! SIGTERM or SIGINT, then exits 0.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context, Result};
use jiff::Timestamp;
use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};
use signal_hook::consts::{SIGINT, SIGTERM};

use super::local::{self, LocalState};
use super::repo_slug;
use crate::census::expand_tilde;
use crate::cli::WhyArgs;
use crate::git::Git;
use crate::text::short_sha;

/// How often the events file is checked for growth. It's a local stat, so it can be often.
const POLL: Duration = Duration::from_secs(1);
/// prwatch files main's events as `branch-main.jsonl`, so main is the base here.
const MAIN: &str = "main";

pub fn run(args: &WhyArgs, dir: &Path, out: &mut dyn Write) -> Result<()> {
    let git = Git::new(dir);
    let (_, name) = repo_slug(args.repo.as_deref(), &git)?;
    let home = std::env::home_dir();
    let events = match &args.events_dir {
        Some(events) => expand_tilde(events, home.as_deref()),
        None => home.context("no home directory; pass --events-dir")?.join(".claude/coordinator/prwatch/events"),
    };
    // Monitor and TaskStop end a watcher with a signal; finishing the current step and returning
    // makes that a clean exit.
    let stop = Arc::new(AtomicBool::new(false));
    for signal in [SIGTERM, SIGINT] {
        signal_hook::flag::register(signal, Arc::clone(&stop))?;
    }
    let mut watcher = Watcher::start(dir, events.join(name), &args.prs, out)?;
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(POLL);
        watcher.step(out)?;
    }
    Ok(())
}

/// One line appended to `pr-<n>.jsonl`, shaped like prwatch's own.
#[derive(Debug, Serialize)]
struct ConflictEvent<'a> {
    ts: Timestamp,
    event: &'static str,
    prs: [u64; 1],
    /// The PR's head.
    sha: &'a str,
    /// Main's tip it was checked against.
    base: &'a str,
    state: LocalState,
    files: &'a [String],
}

/// The fields of a prwatch line this reads.
#[derive(Debug, Deserialize)]
struct EventLine {
    event: Option<String>,
    sha: Option<String>,
    state: Option<LocalState>,
}

struct Watcher {
    git: Git,
    events: PathBuf,
    prs: Vec<u64>,
    main_log: Follow,
    /// Main's tip at the last check.
    checked: Option<String>,
    /// Each PR's last recorded state, from its file at the start.
    states: FxHashMap<u64, LocalState>,
}

impl Watcher {
    /// Starts following the end of `branch-main.jsonl` in `events` for the clone in `dir`, and
    /// checks every PR once, since main may have moved while nothing watched.
    fn start(dir: &Path, events: PathBuf, prs: &[u64], out: &mut dyn Write) -> Result<Self> {
        let mut states = FxHashMap::default();
        for &pr in prs {
            if let Some(state) = last_recorded(&events.join(format!("pr-{pr}.jsonl")))? {
                states.insert(pr, state);
            }
        }
        let main_log = Follow::at_end(events.join(format!("branch-{MAIN}.jsonl")));
        let mut watcher = Self { git: Git::new(dir), events, prs: prs.to_vec(), main_log, checked: None, states };
        watcher.check(out)?;
        Ok(watcher)
    }

    /// Reads what was appended to `branch-main.jsonl` since the last step, and checks again when
    /// a line names a main commit other than the one last checked. Main's runs log several lines
    /// per push, so most lines change nothing.
    fn step(&mut self, out: &mut dyn Write) -> Result<()> {
        let lines = self.main_log.read_new()?;
        let moved = lines
            .iter()
            .filter_map(|line| serde_json::from_str::<EventLine>(line).ok()?.sha)
            .any(|sha| self.checked.as_ref() != Some(&sha));
        if moved {
            self.check(out)?;
        }
        Ok(())
    }

    /// Fetches main and every PR head, checks each PR, records the ones whose state changed, and
    /// logs one line: `main <sha>: #<n> <state>, ...`, with "(recorded)" after each change.
    fn check(&mut self, out: &mut dyn Write) -> Result<()> {
        let main_ref = format!("refs/remotes/origin/{MAIN}");
        let mut fetch = vec![
            "fetch".to_owned(),
            "--quiet".to_owned(),
            // Other agents work in this clone; FETCH_HEAD is theirs.
            "--no-write-fetch-head".to_owned(),
            "origin".to_owned(),
            format!("+refs/heads/{MAIN}:{main_ref}"),
        ];
        // PR heads go under refs/coord/, out of `git branch -r` and everyone's way.
        fetch.extend(self.prs.iter().map(|pr| format!("+refs/pull/{pr}/head:{}", pr_ref(*pr))));
        self.git.run(&fetch.iter().map(String::as_str).collect::<Vec<_>>())?;
        let main = self.git.commit_id(&main_ref)?;
        let mut log = Vec::new();
        for &pr in &self.prs {
            let head = self.git.commit_id(&pr_ref(pr))?;
            let local = local::check(&self.git, &main, &head)?;
            let state = local.state.as_str();
            if self.states.get(&pr) == Some(&local.state) {
                log.push(format!("#{pr} {state}"));
                continue;
            }
            log.push(format!("#{pr} {state} (recorded)"));
            let event = ConflictEvent {
                ts: Timestamp::now(),
                event: "conflict",
                prs: [pr],
                sha: &head,
                base: &main,
                state: local.state,
                files: &local.files,
            };
            let line = format!("{}\n", serde_json::to_string(&event)?);
            let path = self.events.join(format!("pr-{pr}.jsonl"));
            fs::create_dir_all(&self.events).with_context(|| format!("couldn't create {}", self.events.display()))?;
            // One write of one line to an O_APPEND file, so prwatch's own appends can't split it.
            OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .and_then(|mut file| file.write_all(line.as_bytes()))
                .with_context(|| format!("couldn't append to {}", path.display()))?;
            self.states.insert(pr, local.state);
        }
        writeln!(out, "main {}: {}", short_sha(&main), log.join(", "))?;
        self.checked = Some(main);
        Ok(())
    }
}

fn pr_ref(pr: u64) -> String {
    format!("refs/coord/pr/{pr}")
}

/// The state of the last `conflict` event in a PR's events file, if it has one.
fn last_recorded(path: &Path) -> Result<Option<LocalState>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err).with_context(|| format!("couldn't read {}", path.display())),
    };
    Ok(text
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<EventLine>(line).ok())
        .find(|line| line.event.as_deref() == Some("conflict"))
        .and_then(|line| line.state))
}

/// Follows a file by name, like `tail -F`: it may not exist yet, and when it's replaced or
/// truncated, reading starts again from the top of the new one.
struct Follow {
    path: PathBuf,
    /// Device and inode of the file being read.
    id: Option<(u64, u64)>,
    offset: u64,
    /// The start of a line whose newline hasn't been written yet.
    partial: Vec<u8>,
}

impl Follow {
    /// Skips what's already there, like `tail -n0 -F`.
    fn at_end(path: PathBuf) -> Self {
        let meta = fs::metadata(&path).ok();
        Self {
            id: meta.as_ref().map(|m| (m.dev(), m.ino())),
            offset: meta.map_or(0, |m| m.len()),
            path,
            partial: Vec::new(),
        }
    }

    /// Whole lines written since the last call.
    fn read_new(&mut self) -> Result<Vec<String>> {
        // Missing for now, as before it's first written or mid-rotation; the next call looks again.
        let Ok(mut file) = File::open(&self.path) else {
            return Ok(Vec::new());
        };
        let meta = file.metadata()?;
        let id = Some((meta.dev(), meta.ino()));
        if self.id != id || meta.len() < self.offset {
            self.id = id;
            self.offset = 0;
            self.partial.clear();
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let read = file.read_to_end(&mut self.partial)?;
        self.offset += read as u64;
        let Some(end) = self.partial.iter().rposition(|byte| *byte == b'\n') else {
            return Ok(Vec::new());
        };
        let rest = self.partial.split_off(end + 1);
        let complete = std::mem::replace(&mut self.partial, rest);
        Ok(String::from_utf8_lossy(&complete).lines().map(str::to_owned).collect())
    }
}
