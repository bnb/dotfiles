//! Fixed examples that pin the human-readable output and real transcript shapes.

mod support;

use std::fs;
use std::io::Write;

use coord::census::transcript;
use jiff::{SignedDuration, Timestamp};
use serde_json::Value;
use serde_json::json;
use support::{Remote, Watching, commit, conflict_events, coord, fake_gh, fixture, git, init_repo, stderr, stdout};

#[test]
fn merge_plan_report_for_three_branches_two_conflicting() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let repo = tmp.path().join("repo");
    init_repo(&repo);
    commit(&repo, "base", &[("CHANGELOG.md", "base\n")]);
    for branch in ["ci-fix", "feature-a", "feature-b"] {
        git(&repo, &["switch", "-q", "-c", branch, "main"]);
        commit(&repo, branch, &[(&format!("{branch}.txt"), branch)]);
    }
    for branch in ["feature-a", "feature-b"] {
        git(&repo, &["switch", "-q", branch]);
        commit(&repo, "changelog", &[("CHANGELOG.md", branch)]);
    }
    git(&repo, &["switch", "-q", "main"]);
    let short = |rev: &str| git(&repo, &["rev-parse", "--short=7", rev]);
    let repo_arg = repo.display().to_string();
    let output = coord(
        &["merge-plan", "--repo", &repo_arg, "--base", "main", "#12=feature-a", "#13=ci-fix", "#14=feature-b"],
        &[],
    );
    assert!(output.status.success(), "{}", stderr(&output));
    let expected = format!(
        "base main {}

heads
  #12  feature-a  {}  clean
  #13  ci-fix     {}  clean
  #14  feature-b  {}  clean

pairs that conflict (1 of 3)
  #12 x #14: CHANGELOG.md

hot files
  CHANGELOG.md (1 pair)

chain (auto order)
  1. #13 lands clean
  2. #12 lands clean
  3. #14 needs main merged in after #12: CHANGELOG.md
",
        short("main"),
        short("feature-a"),
        short("ci-fix"),
        short("feature-b"),
    );
    assert_eq!(stdout(&output), expected);
}

#[test]
fn census_report_shows_a_live_session_and_a_stalled_job() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let claude = tmp.path().join("claude");
    let repo = tmp.path().join("app");
    init_repo(&repo);
    commit(&repo, "first", &[("a.txt", "a")]);
    let five_minutes_ago = Timestamp::now() - SignedDuration::from_mins(5);
    let two_hours_ago = Timestamp::now() - SignedDuration::from_hours(2);
    fs::create_dir_all(claude.join("sessions")).expect("sessions");
    fs::create_dir_all(claude.join("jobs/bbbbbbbb")).expect("jobs");
    fs::create_dir_all(claude.join("projects/-app")).expect("projects");
    let live = json!({
        "pid": std::process::id(), "sessionId": "aaaaaaaa-1111", "cwd": repo, "kind": "interactive",
        "name": "a name long enough that the table has to cut it short", "status": "busy",
        "updatedAt": five_minutes_ago.as_millisecond(),
    });
    fs::write(claude.join("sessions/1.json"), live.to_string()).expect("session");
    let stalled = json!({
        "sessionId": "bbbbbbbb-2222", "state": "working", "name": "stalled job", "cwd": tmp.path().join("gone"),
        "updatedAt": two_hours_ago.to_string(),
    });
    fs::write(claude.join("jobs/bbbbbbbb/state.json"), stalled.to_string()).expect("job");
    let lines = [
        json!({ "type": "user", "message": { "content": "ship\nit" }, "timestamp": five_minutes_ago.to_string() }),
        json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": "shipped" }] } }),
    ];
    let transcript: String = lines.iter().map(|line| format!("{line}\n")).collect();
    fs::write(claude.join("projects/-app/aaaaaaaa-1111.jsonl"), transcript).expect("transcript");

    let claude_arg = claude.display().to_string();
    let output = coord(&["census", "--claude-dir", &claude_arg], &[]);
    assert!(output.status.success(), "{}", stderr(&output));
    let expected = "\
NAME                                      ID        KIND         STATUS   ALIVE  REPO@BRANCH  DIRTY  UNPUSHED  AGE
a name long enough that the table has t…  aaaaaaaa  interactive  busy     yes    app@main     0      1         5m
    > ship it
    < shipped
stalled job                               bbbbbbbb  -            working  no     -            -      -         2h
";
    assert_eq!(stdout(&output), expected);
}

/// A mid-turn message as Claude Code 2.1 writes it, trimmed to the fields that matter.
#[test]
fn queued_human_message_counts_as_the_last_prompt() {
    let line = r#"{"parentUuid":"58131a9a","isSidechain":false,"attachment":{"type":"queued_command","prompt":"remove my personal chores completely","commandMode":"prompt","origin":{"kind":"human"},"timestamp":"2026-10-30T22:25:13.024Z","humanTurn":true},"type":"attachment","uuid":"b0914702","timestamp":"2026-10-30T22:25:13.024Z","renderedRole":"system"}"#;
    let earlier =
        r#"{"type":"user","message":{"role":"user","content":"first prompt"},"timestamp":"2026-10-30T22:20:00Z"}"#;
    let tail = transcript::parse_lines(format!("{earlier}\n{line}\n").as_bytes());
    assert_eq!(tail.last_user_prompt.as_deref(), Some("remove my personal chores completely"));
    assert_eq!(tail.last_timestamp, Some("2026-10-30T22:25:13.024Z".parse().expect("timestamp")));
}

/// Runs `coord why` with `answer` as what gh prints, from a directory that isn't a clone.
fn why(answer: &Value, args: &[&str]) -> std::process::Output {
    let tmp = tempfile::tempdir().expect("tempdir");
    let path = fake_gh(tmp.path(), &answer.to_string(), 0);
    let dir = tmp.path().display().to_string();
    let mut cli = vec!["why", "--repo-dir", &dir];
    cli.extend(args);
    coord(&cli, &[("PATH", &path)])
}

#[test]
fn why_a_dirty_stacked_pr_is_blocked() {
    let output = why(&fixture("localnetwork-875"), &["875", "-R", "cutenode/localnetwork"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let expected = "\
cutenode/localnetwork#875 blocked, 4 blockers: refactor(web): drop the project migration plan
  merge state: DIRTY, CONFLICTING: the owner merges bnb/loc-287-djs-venue-claim-hidden in
  approval: no approval (REVIEW_REQUIRED)
  ci: CI concluded CANCELLED on 3f08328: https://github.com/cutenode/localnetwork/actions/runs/47978912836
  base: stacked on bnb/loc-287-djs-venue-claim-hidden (#874), not main
  local: skipped, the clone lacks ee77e9c and 3f08328 (git fetch origin bnb/loc-287-djs-venue-claim-hidden pull/875/head)
";
    assert_eq!(stdout(&output), expected);
}

/// Its required checks read SKIPPED, which GitHub lets through; the CI run itself passed.
#[test]
fn why_a_queued_pr_shows_its_place() {
    let output = why(&fixture("localnetwork-842-queued"), &["842", "-R", "cutenode/localnetwork"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let expected = "\
cutenode/localnetwork#842 queued at position 1 (AWAITING_CHECKS): feat(loclib-model): one track identity key, with its TypeScript copy
  local: skipped, the clone lacks 3102c21 and eed4e82 (git fetch origin main pull/842/head)
";
    assert_eq!(stdout(&output), expected);
}

/// tsdocrs #22 between its rebase (09:30Z) and re-approval (15:47Z) on 2026-12-08: GitHub said
/// APPROVED and CLEAN, but the approval was on 4b7a97a, the head before the force push. The rest
/// is the recorded answer from after it merged.
#[test]
fn why_an_approval_on_a_pre_rebase_head_needs_another() {
    let mut answer = fixture("tsdocrs-22");
    let pr = &mut answer["data"]["repository"]["pullRequest"];
    pr["state"] = "OPEN".into();
    pr["mergeable"] = "MERGEABLE".into();
    pr["mergeStateStatus"] = "CLEAN".into();
    pr["reviews"]["nodes"][0]["commit"]["oid"] = "4b7a97a6093fd0f97f1d9ecf0c46642ed491da01".into();
    let output = why(&answer, &["22", "-R", "cutenode/tsdocrs"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let expected = "\
cutenode/tsdocrs#22 blocked, 1 blocker: chore(deps-dev): bump oxfmt from 0.77.0 to 0.81.0
  approval: approved on 4b7a97a by bnb, but the head is 120f434: needs re-approval
  local: skipped, the clone lacks 688ecfc and 120f434 (git fetch origin main pull/22/head)
";
    assert_eq!(stdout(&output), expected);
}

#[test]
fn why_a_merged_pr_says_so_and_nothing_else() {
    let output = why(&fixture("localnetwork-842"), &["842", "-R", "cutenode/localnetwork"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(
        stdout(&output),
        "cutenode/localnetwork#842 merged: feat(loclib-model): one track identity key, with its TypeScript copy\n"
    );
}

/// A title is anyone's input: an escape sequence in it reaches the report as plain text, never as
/// a command to the terminal.
#[test]
fn why_drops_terminal_control_characters_from_github_text() {
    let mut answer = fixture("localnetwork-842");
    answer["data"]["repository"]["pullRequest"]["title"] = "feat: \u{1b}]0;pwned\u{7}one \u{1b}[31mkey\u{9b}2J".into();
    let output = why(&answer, &["842", "-R", "cutenode/localnetwork"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(stdout(&output), "cutenode/localnetwork#842 merged: feat: ]0;pwnedone [31mkey2J\n");
}

/// Main moving onto a PR's file makes it conflict: the watcher logs each check and appends a
/// `conflict` event only when a PR's state changes, then exits 0 on SIGTERM.
#[test]
fn watch_records_a_pr_that_main_made_conflict() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let remote = Remote::new(tmp.path(), &[("a.txt", "base\n"), ("b.txt", "base\n")]);
    remote.open_pr(1, &[("a.txt", "pr 1\n")]);
    remote.open_pr(2, &[("b.txt", "pr 2\n")]);
    let events = tmp.path().join("events");
    let clone = remote.clone.display().to_string();
    let events_arg = events.display().to_string();
    let args = ["why", "--watch", &clone, "-R", "test/demo", "--events-dir", &events_arg, "1", "2"];
    let mut watching = Watching::spawn(&args, &[]);

    let base = git(&remote.work, &["rev-parse", "--short=7", "main"]);
    assert_eq!(watching.next_line(), format!("main {base}: #1 clean (recorded), #2 clean (recorded)"));
    let tip = remote.move_main("main edits b", &[("b.txt", "main\n")]);
    let log = events.join("demo/branch-main.jsonl");
    // A line for the main commit already checked changes nothing, even with a poll to itself.
    let full_base = git(&remote.work, &["rev-parse", "main~1"]);
    fs::write(&log, format!("{{\"event\":\"workflow_run\",\"sha\":\"{full_base}\"}}\n")).expect("a repeat");
    std::thread::sleep(std::time::Duration::from_millis(1_200));
    let line = format!("{{\"event\":\"workflow_run\",\"action\":\"requested\",\"prs\":[],\"sha\":\"{tip}\"}}\n");
    fs::OpenOptions::new()
        .append(true)
        .open(&log)
        .and_then(|mut file| file.write_all(line.as_bytes()))
        .expect("main's event");
    assert_eq!(watching.next_line(), format!("main {}: #1 clean, #2 conflicting (recorded)", &tip[..7]));

    let (code, rest) = watching.stop();
    assert_eq!(code, Some(0));
    assert!(rest.is_empty(), "{rest:?}");
    assert_eq!(conflict_events(&events.join("demo/pr-1.jsonl")), [("clean".to_owned(), vec![])]);
    let pr2 = conflict_events(&events.join("demo/pr-2.jsonl"));
    assert_eq!(pr2, [("clean".to_owned(), vec![]), ("conflicting".to_owned(), vec!["b.txt".to_owned()])]);
}
