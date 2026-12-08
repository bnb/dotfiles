//! Properties of `coord why`: the verdict against a model of the merge coordinator's rules, the
//! command end to end with a fake gh and a real clone, and `--watch` against a bare origin.

use std::fs;
use std::path::Path;

use coord::why::github::Response;
use coord::why::local::{Local, LocalState};
use coord::why::render;
use coord::why::slug_from_url;
use coord::why::verdict::{self, Kind, Verdict};
use hegel::generators as gs;
use hegel::{Generator, HealthCheck, TestCase};
use serde_json::{Value, json};

use crate::support::{
    Remote, Watching, commit, conflict_events, coord, fake_gh, fixture, git, init_repo, stderr, stdout,
};

const FIXTURES: [&str; 6] = [
    "localnetwork-842",
    "localnetwork-842-queued",
    "localnetwork-874",
    "localnetwork-875",
    "localnetwork-911",
    "tsdocrs-22",
];
const HEAD: &str = "1111111111111111111111111111111111111111";
const OLD_HEAD: &str = "2222222222222222222222222222222222222222";
const TIP: &str = "3333333333333333333333333333333333333333";
const OLD_TIP: &str = "4444444444444444444444444444444444444444";
const CHECK_NAMES: [&str; 3] = ["CI passed", "PR issue passed", "lint"];

fn pick<T: Clone>(tc: &TestCase, options: &[T]) -> T {
    options[tc.draw(gs::integers::<usize>().max_value(options.len() - 1))].clone()
}

/// A report on a check, as the rollup holds it, and whether GitHub counts it as passing.
fn draw_report(tc: &TestCase, name: &str) -> (Value, bool) {
    let (kind, state, passing) = pick(
        tc,
        &[
            ("run", "SUCCESS", true),
            ("run", "SKIPPED", true),
            ("run", "NEUTRAL", true),
            ("run", "FAILURE", false),
            ("run", "CANCELLED", false),
            ("run", "IN_PROGRESS", false),
            ("status", "SUCCESS", true),
            ("status", "PENDING", false),
            ("status", "FAILURE", false),
        ],
    );
    let report = match (kind, state) {
        ("run", "IN_PROGRESS") => json!({ "name": name, "status": "IN_PROGRESS", "conclusion": null }),
        ("run", _) => json!({ "name": name, "status": "COMPLETED", "conclusion": state }),
        _ => json!({ "context": name, "state": state }),
    };
    (report, passing)
}

/// Every input `coord why` reads is drawn, its JSON built from a recorded answer, and the
/// blockers compared with what the coordinator's rules say they should be, in their order.
#[hegel::test(test_cases = 400)]
fn verdict_matches_the_rules(tc: TestCase) {
    let mut answer = fixture(pick(&tc, &FIXTURES));
    let state = pick(&tc, &["OPEN", "OPEN", "OPEN", "MERGED", "CLOSED"]);
    // Everything else passes on a mergeable, unqueued PR, so a BLOCKED with nothing to show for it
    // comes up.
    let clear = tc.draw(gs::booleans());
    let draft = !clear && tc.draw(gs::booleans());
    let queue_enabled = tc.draw(gs::booleans());
    let mergeable = if clear { "MERGEABLE" } else { pick(&tc, &["MERGEABLE", "CONFLICTING", "UNKNOWN"]) };
    let statuses: &[&str] = if clear {
        &["BLOCKED", "CLEAN"]
    } else {
        &["CLEAN", "BLOCKED", "BEHIND", "DIRTY", "DRAFT", "HAS_HOOKS", "UNKNOWN", "UNSTABLE"]
    };
    let status = pick(&tc, statuses);
    let decisions = if clear { vec!["APPROVED"] } else { vec!["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"] };
    let decision = tc.draw(gs::optional(gs::sampled_from(decisions)));
    let approval =
        if clear { "head" } else { pick(&tc, &["none", "head", "old", "old by a deleted account", "no commit"]) };
    let queue = if clear {
        None
    } else {
        tc.draw(gs::optional(gs::sampled_from(vec!["QUEUED", "AWAITING_CHECKS", "UNMERGEABLE", "LOCKED"])))
    };
    let default_branch = tc.draw(gs::optional(gs::sampled_from(vec!["main", "trunk"])));
    let default_name = default_branch.unwrap_or("main");
    let base = if clear { "default" } else { pick(&tc, &["default", "stacked", "stacked, no PR below", "gone"]) };
    let merge_ref = if clear { "fresh" } else { pick(&tc, &["none", "fresh", "stale"]) };

    // Required checks, some listed by two rulesets, each with zero to two reports on the head.
    let required: Vec<&str> =
        tc.draw(gs::vecs(gs::sampled_from(CHECK_NAMES.to_vec())).max_size(if clear { 0 } else { 4 }));
    let mut contexts = vec![json!({ "name": "unrelated", "status": "COMPLETED", "conclusion": "FAILURE" })];
    let mut failing_required = 0;
    let mut seen = Vec::new();
    for name in &required {
        if seen.contains(name) {
            continue;
        }
        seen.push(*name);
        let reports = tc.draw(gs::integers::<usize>().max_value(2));
        let mut newest_passing = None;
        for _ in 0..reports {
            let (report, passing) = draw_report(&tc, name);
            contexts.push(report);
            newest_passing = Some(passing);
        }
        if newest_passing != Some(true) {
            failing_required += 1;
        }
    }
    let half = required.len() / 2;
    let rule = |names: &[&str]| {
        let checks: Vec<Value> = names.iter().map(|name| json!({ "context": name })).collect();
        json!({ "type": "REQUIRED_STATUS_CHECKS", "parameters": { "requiredStatusChecks": checks } })
    };
    let rules = json!([
        { "type": "DELETION", "parameters": null },
        { "type": "PULL_REQUEST", "parameters": {} },
        rule(&required[..half]),
        rule(&required[half..]),
    ]);

    // CI runs: an older one first when drawn, then the newest, found by path or by name.
    let ci_states = ["QUEUED", "IN_PROGRESS", "SUCCESS", "FAILURE", "CANCELLED", "SKIPPED"];
    let ci_run = |state: &str, by_path: bool| {
        let (status, conclusion) = match state {
            "QUEUED" | "IN_PROGRESS" => (state, Value::Null),
            _ => ("COMPLETED", json!(state)),
        };
        let (name, path) = if by_path { ("Build", "/o/r/actions/workflows/ci.yml") } else { ("CI", "/o/r/x.yml") };
        let run = json!({ "url": "https://ci/run", "workflow": { "name": name, "resourcePath": path } });
        json!({ "status": status, "conclusion": conclusion, "workflowRun": run })
    };
    let other = json!({ "status": "COMPLETED", "conclusion": "SUCCESS",
        "workflowRun": { "url": "https://ci/other", "workflow": { "name": "Release", "resourcePath": "/o/r/release.yml" } } });
    let mut suites = vec![json!({ "status": "QUEUED", "conclusion": null, "workflowRun": null }), other];
    let older = tc.draw(gs::optional(gs::sampled_from(ci_states.to_vec())));
    let newer = if clear { Some("SUCCESS") } else { tc.draw(gs::optional(gs::sampled_from(ci_states.to_vec()))) };
    for state in [older, newer].into_iter().flatten() {
        suites.push(ci_run(state, tc.draw(gs::booleans())));
    }
    // The newest CI run is the one that counts.
    let ci = newer.or(older);
    if tc.draw(gs::booleans()) {
        suites.push(json!({ "status": "COMPLETED", "conclusion": "FAILURE", "workflowRun": null }));
    }
    let rollup = if contexts.len() > 1 || tc.draw(gs::booleans()) {
        json!({ "contexts": { "nodes": contexts } })
    } else {
        Value::Null
    };

    let base_name = if base == "default" { default_name } else { "feature-base" };
    let below = if base == "stacked" { json!([{ "number": 7 }]) } else { json!([]) };
    let base_ref = match base {
        "gone" => Value::Null,
        _ => {
            json!({ "target": { "oid": TIP }, "associatedPullRequests": { "nodes": below }, "rules": { "nodes": rules } })
        }
    };
    let built_on = if merge_ref == "stale" { OLD_TIP } else { TIP };
    let potential = match merge_ref {
        "none" => Value::Null,
        _ => {
            json!({ "oid": "5555555555555555555555555555555555555555", "parents": { "nodes": [{ "oid": built_on }] } })
        }
    };
    let reviews = match approval {
        "none" => json!([]),
        "head" => json!([{ "author": { "login": "bnb" }, "commit": { "oid": HEAD } }]),
        "old" => json!([{ "author": { "login": "bnb" }, "commit": { "oid": OLD_HEAD } }]),
        "old by a deleted account" => json!([{ "author": null, "commit": { "oid": OLD_HEAD } }]),
        _ => json!([{ "author": { "login": "bnb" }, "commit": null }]),
    };
    let locals = if clear { vec!["clean", "missing"] } else { vec!["clean", "conflicting", "missing"] };
    let local_state = tc.draw(gs::optional(gs::sampled_from(locals))).map(|state| match state {
        "clean" => LocalState::Clean,
        "conflicting" => LocalState::Conflicting,
        _ => LocalState::Missing,
    });
    let local = local_state.map(|state| Local {
        state,
        base_sha: TIP.to_owned(),
        head_sha: HEAD.to_owned(),
        files: if state == LocalState::Conflicting { vec!["a.rs".to_owned()] } else { Vec::new() },
        missing: if state == LocalState::Missing { vec![HEAD.to_owned()] } else { Vec::new() },
    });

    let repo = &mut answer["data"]["repository"];
    repo["defaultBranchRef"] = default_branch.map_or(Value::Null, |name| json!({ "name": name }));
    let pr = &mut repo["pullRequest"];
    pr["state"] = json!(state);
    pr["isDraft"] = json!(draft);
    pr["isMergeQueueEnabled"] = json!(queue_enabled);
    pr["mergeable"] = json!(mergeable);
    pr["mergeStateStatus"] = json!(status);
    pr["reviewDecision"] = json!(decision);
    pr["reviews"] = json!({ "nodes": reviews });
    pr["mergeQueueEntry"] = queue.map_or(Value::Null, |state| json!({ "state": state, "position": 2 }));
    pr["baseRefName"] = json!(base_name);
    pr["baseRef"] = base_ref;
    pr["headRefOid"] = json!(HEAD);
    pr["potentialMergeCommit"] = potential;
    pr["commits"] =
        json!({ "nodes": [{ "commit": { "checkSuites": { "nodes": suites }, "statusCheckRollup": rollup } }] });
    let response: Response = serde_json::from_value(answer).expect("the drawn answer parses");
    let report = verdict::report(&response.data.repository, local);
    if let Some(state) = local_state {
        assert_eq!(json!(state), state.as_str());
    }

    // The text: a verdict line naming the PR, each blocker under its label, then the local check
    // unless it's already there as a conflict.
    let text = render::report(&report);
    let lines: Vec<&str> = text.lines().collect();
    let shows_local = matches!(local_state, Some(LocalState::Clean | LocalState::Missing));
    assert_eq!(lines.len(), 1 + report.blockers.len() + usize::from(shows_local), "{text}");
    let says = match report.verdict {
        Verdict::Merged => "merged".to_owned(),
        Verdict::Closed => "closed without merging".to_owned(),
        Verdict::Queued => "queued at position 2 (".to_owned(),
        Verdict::Ready => format!("ready to {}", if queue_enabled { "queue" } else { "merge" }),
        Verdict::Blocked => "blocked, ".to_owned(),
    };
    assert!(lines[0].starts_with(&format!("{}#{} {says}", report.repo, report.number)), "{text}");
    for (blocker, line) in report.blockers.iter().zip(&lines[1..]) {
        let label = json!(blocker.kind).as_str().expect("a kind is a string").replace('-', " ");
        assert_eq!(*line, format!("  {label}: {}", blocker.detail));
    }

    let kinds: Vec<Kind> = report.blockers.iter().map(|blocker| blocker.kind).collect();
    if state != "OPEN" {
        assert!(kinds.is_empty(), "{kinds:?}");
        assert_eq!(report.verdict, if state == "MERGED" { Verdict::Merged } else { Verdict::Closed });
        return;
    }
    let mut expected = Vec::new();
    let waiting_on_github = (mergeable == "UNKNOWN" || status == "UNKNOWN") && queue.is_none();
    let merge_state = draft
        || status == "DRAFT"
        || mergeable == "CONFLICTING"
        || ["DIRTY", "BEHIND"].contains(&status)
        || waiting_on_github;
    if merge_state {
        expected.push(Kind::MergeState);
    }
    let approved_head = approval == "head" && decision.is_none_or(|decision| decision == "APPROVED");
    if !approved_head {
        expected.push(Kind::Approval);
    }
    if base != "gone" {
        expected.extend(std::iter::repeat_n(Kind::RequiredCheck, failing_required));
    }
    if ci != Some("SUCCESS") {
        expected.push(Kind::Ci);
    }
    if queue == Some("UNMERGEABLE") {
        expected.push(Kind::Queue);
    }
    if base != "default" {
        expected.push(Kind::Base);
    }
    if merge_ref == "stale" && base == "default" {
        expected.push(Kind::MergeRef);
    }
    if local_state == Some(LocalState::Conflicting) {
        expected.push(Kind::Conflict);
    }
    if status == "BLOCKED" && expected.is_empty() {
        expected.push(Kind::MergeState);
    }
    assert_eq!(kinds, expected);
    let verdict = match (queue, expected.is_empty()) {
        (Some(_), _) => Verdict::Queued,
        (None, true) => Verdict::Ready,
        (None, false) => Verdict::Blocked,
    };
    assert_eq!(report.verdict, verdict);

    let detail = |kind: Kind| report.blockers.iter().find(|blocker| blocker.kind == kind).map(|b| b.detail.clone());
    if approval.starts_with("old") {
        let approval = detail(Kind::Approval).expect("an approval blocker");
        assert!(approval.contains("2222222") && approval.contains("1111111"), "{approval}");
    }
    // An unfinished run is named by its status, a finished one by its conclusion.
    if let (Some(run), Some(said)) = (ci, detail(Kind::Ci)) {
        let unfinished = ["QUEUED", "IN_PROGRESS"].contains(&run);
        let expected = if unfinished { format!(" is {run} on ") } else { format!(" concluded {run} on ") };
        assert!(said.contains(&expected) && said.contains("https://ci/run"), "{said}");
    }
    if base == "stacked" {
        assert!(detail(Kind::Base).expect("a base blocker").contains("(#7)"));
    }
}

/// Owner and name come back out of every form of GitHub remote URL, and nothing else parses.
#[hegel::test(test_cases = 200)]
fn slug_comes_from_any_github_url(tc: TestCase) {
    let part = || gs::text().alphabet("abcXYZ019-_.").min_size(1).max_size(12).filter(|p| !p.ends_with(".git"));
    let (owner, name) = (tc.draw(part()), tc.draw(part()));
    let form = pick(&tc, &["https://github.com/{}/{}", "git@github.com:{}/{}", "ssh://git@github.com/{}/{}"]);
    let suffix = pick(&tc, &["", ".git", "/", ".git/"]);
    let url = form.replacen("{}", &owner, 1).replacen("{}", &name, 1) + suffix;
    assert_eq!(slug_from_url(&url), Some((owner.clone(), name.clone())), "{url}");
    assert_eq!(slug_from_url(&format!("https://gitlab.com/{owner}/{name}")), None);
    assert_eq!(slug_from_url(&format!("https://github.com/{owner}")), None);
    assert_eq!(slug_from_url(&format!("https://github.com/{owner}/{name}/extra")), None);
}

/// End to end with a fake gh: the PR's base tip and head are real commits in a temp clone (or
/// missing from it), so the JSON report is exactly the verdict on the recorded answer plus that
/// clone's merge-tree result, and the text says the same.
#[hegel::test(test_cases = 15)]
fn why_reports_the_clone_merge_tree(tc: TestCase) {
    let tmp = tempfile::tempdir().expect("tempdir");
    let clone = tmp.path().join("clone");
    init_repo(&clone);
    commit(&clone, "base", &[("f.txt", "base\n"), ("g.txt", "base\n")]);
    let main_edits = tc.draw(gs::booleans());
    let head_edits = tc.draw(gs::booleans());
    git(&clone, &["switch", "-q", "-c", "topic"]);
    commit(&clone, "head", &[("g.txt", "head\n")]);
    if head_edits {
        commit(&clone, "head edits f", &[("f.txt", "head\n")]);
    }
    git(&clone, &["switch", "-q", "main"]);
    if main_edits {
        commit(&clone, "main edits f", &[("f.txt", "main\n")]);
    }
    let (tip, head) = (git(&clone, &["rev-parse", "main"]), git(&clone, &["rev-parse", "topic"]));
    let missing = tc.draw(gs::booleans());

    let name = pick(&tc, &FIXTURES);
    let mut answer = fixture(name);
    let pr = &mut answer["data"]["repository"]["pullRequest"];
    let number = pr["number"].as_u64().expect("number");
    if !missing {
        pr["headRefOid"] = json!(head);
        pr["baseRef"]["target"]["oid"] = json!(tip);
    }
    let response: Response = serde_json::from_value(answer.clone()).expect("fixture parses");
    let repository = &response.data.repository;
    let pull = &repository.pull_request;
    let base_tip = pull.base_ref.as_ref().map(|base| base.target.oid.clone()).expect("fixtures have a base");
    let local = (pull.state == "OPEN").then(|| {
        let (state, files, gone) = match (missing, main_edits && head_edits) {
            (true, _) => (LocalState::Missing, vec![], vec![base_tip.clone(), pull.head_ref_oid.clone()]),
            (false, true) => (LocalState::Conflicting, vec!["f.txt".to_owned()], vec![]),
            (false, false) => (LocalState::Clean, vec![], vec![]),
        };
        Local { state, base_sha: base_tip.clone(), head_sha: pull.head_ref_oid.clone(), files, missing: gone }
    });
    let expected = serde_json::to_value(verdict::report(repository, local.clone())).expect("report JSON");

    let (owner, repo) = repository.name_with_owner.split_once('/').expect("owner/name");
    let how = pick(&tc, &["-R", "https origin", "ssh origin"]);
    match how {
        "https origin" => git(&clone, &["remote", "add", "origin", &format!("https://github.com/{owner}/{repo}.git")]),
        "ssh origin" => git(&clone, &["remote", "add", "origin", &format!("git@github.com:{owner}/{repo}")]),
        _ => String::new(),
    };
    let path = fake_gh(tmp.path(), &answer.to_string(), 0);
    let (clone_arg, number_arg, slug) = (clone.display().to_string(), number.to_string(), format!("{owner}/{repo}"));
    let mut cli = vec!["why", &number_arg, "--repo-dir", &clone_arg];
    if how == "-R" {
        cli.extend(["-R", &slug]);
    }
    let before = git(&clone, &["for-each-ref"]);
    let mut json_cli = cli.clone();
    json_cli.push("--json");
    let output = coord(&json_cli, &[("PATH", &path)]);
    assert!(output.status.success(), "{}", stderr(&output));
    let got: Value = serde_json::from_slice(&output.stdout).expect("JSON");
    assert_eq!(got, expected);
    assert_eq!(git(&clone, &["for-each-ref"]), before, "why wrote a ref");
    let gh_args = fs::read_to_string(tmp.path().join("gh-args")).expect("gh ran");
    let gh_args: Vec<&str> = gh_args.lines().collect();
    for arg in [format!("owner={owner}"), format!("name={repo}"), format!("number={number}")] {
        assert!(gh_args.contains(&arg.as_str()), "{arg} missing from {gh_args:?}");
    }
    assert!(gh_args.starts_with(&["api", "graphql"]), "{gh_args:?}");

    let output = coord(&cli, &[("PATH", &path)]);
    assert!(output.status.success(), "{}", stderr(&output));
    let text = stdout(&output);
    assert!(text.starts_with(&format!("{slug}#{number} ")), "{text}");
    let state = local.map(|local| local.state);
    assert_eq!(text.contains("  local: merges cleanly"), state == Some(LocalState::Clean), "{text}");
    assert_eq!(text.contains("  conflict: f.txt against"), state == Some(LocalState::Conflicting), "{text}");
    assert_eq!(text.contains("  local: skipped"), state == Some(LocalState::Missing), "{text}");
    let blockers = got["blockers"].as_array().expect("blockers").len();
    let local_line = usize::from(matches!(state, Some(LocalState::Clean | LocalState::Missing)));
    assert_eq!(text.lines().count(), 1 + blockers + local_line, "{text}");
}

/// How a line reaches `branch-main.jsonl`, each one a way `tail -F` has to keep up with.
const DELIVERIES: [&str; 6] =
    ["append", "after a repeat and junk", "in two writes", "truncated", "rotated", "recreated"];

fn deliver(log: &Path, line: &str, how: &str, checked: &str) {
    let append = |text: &str| {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().create(true).append(true).open(log).expect("open the log");
        file.write_all(text.as_bytes()).expect("append");
    };
    let size = fs::metadata(log).map_or(0, |meta| meta.len() as usize);
    match how {
        // Runs log several lines per push: the one already checked, and lines that aren't events.
        "after a repeat and junk" => {
            append(&format!("{{\"event\":\"workflow_run\",\"sha\":\"{checked}\"}}\nnot json\n{{\"event\":\"x\"}}\n"));
            // A poll goes by on these alone, so a check they set off would log a line of its own.
            std::thread::sleep(std::time::Duration::from_millis(1_200));
            append(line);
        }
        "in two writes" => {
            let (first, second) = line.split_at(line.len() / 2);
            append(first);
            std::thread::sleep(std::time::Duration::from_millis(1_200));
            append(second);
        }
        // Shorter than what was there, so the shrink shows even on the same inode.
        "truncated" if size > line.len() => fs::write(log, line).expect("truncate"),
        "rotated" => {
            let next = log.with_extension("next");
            fs::write(&next, line).expect("write the new file");
            fs::rename(&next, log).expect("rotate");
        }
        // Gone for at least one poll, then back as a new file.
        "recreated" => {
            let _ = fs::remove_file(log);
            std::thread::sleep(std::time::Duration::from_millis(1_200));
            fs::write(log, line).expect("recreate");
        }
        _ => append(line),
    }
}

/// Main moves several times, editing or restoring each PR's file. After each move the watcher
/// logs exactly one check, and each PR's file gains a `conflict` event exactly when its state
/// differs from the last one recorded, including one recorded before the watcher started.
/// Each case waits on a real watcher's one-second poll and real fetches, so drawing inputs is slow by
/// design rather than because a generator is.
#[hegel::test(test_cases = 6, suppress_health_check = [HealthCheck::TooSlow])]
fn watch_records_each_change_once(tc: TestCase) {
    let tmp = tempfile::tempdir().expect("tempdir");
    let count = tc.draw(gs::integers::<u64>().min_value(1).max_value(3));
    let files: Vec<String> = (1..=count).map(|n| format!("f{n}.txt")).collect();
    let base: Vec<(&str, &str)> = files.iter().map(|file| (file.as_str(), "base\n")).collect();
    let remote = Remote::new(tmp.path(), &base);
    for n in 1..=count {
        remote.open_pr(n, &[(&files[n as usize - 1], "pr\n")]);
    }
    let home = tmp.path().join("home");
    let events = home.join(".claude/coordinator/prwatch/events/demo");
    fs::create_dir_all(&events).expect("events dir");
    let mut recorded: Vec<Option<&'static str>> = Vec::new();
    for n in 1..=count {
        let prior = tc.draw(gs::optional(gs::sampled_from(vec!["clean", "conflicting"])));
        if let Some(state) = prior {
            let earlier = format!(
                "{{\"event\":\"pull_request\",\"action\":\"opened\"}}\n{{\"event\":\"conflict\",\"prs\":[{n}],\"state\":\"{state}\",\"files\":[]}}\nnot json\n"
            );
            fs::write(events.join(format!("pr-{n}.jsonl")), earlier).expect("earlier events");
        }
        recorded.push(prior);
    }
    let log = events.join("branch-main.jsonl");
    if tc.draw(gs::booleans()) {
        fs::write(&log, "{\"event\":\"workflow_run\",\"sha\":\"0000000\"}\n").expect("old main events");
    }

    let clone = remote.clone.display().to_string();
    let prs: Vec<String> = (1..=count).map(|n| n.to_string()).collect();
    let mut args = vec!["why", "--watch", &clone, "-R", "test/demo"];
    args.extend(prs.iter().map(String::as_str));
    let mut watching = Watching::spawn(&args, &[("HOME", &home)]);

    // Each PR's recorded states, oldest first.
    let mut expected: Vec<Vec<&'static str>> = recorded.iter().map(|prior| prior.iter().copied().collect()).collect();
    let mut check = |tip: &str, states: &[&'static str], expected: &mut Vec<Vec<&'static str>>| {
        let parts: Vec<String> = states
            .iter()
            .enumerate()
            .map(|(i, state)| {
                let changed = expected[i].last() != Some(state);
                if changed {
                    expected[i].push(state);
                }
                format!("#{} {state}{}", i + 1, if changed { " (recorded)" } else { "" })
            })
            .collect();
        assert_eq!(watching.next_line(), format!("main {}: {}", &tip[..7], parts.join(", ")));
    };
    let mut tip = git(&remote.work, &["rev-parse", "main"]);
    check(&tip, &vec!["clean"; count as usize], &mut expected);

    let moves = tc.draw(gs::integers::<usize>().min_value(1).max_value(3));
    for step in 0..moves {
        let edits: Vec<bool> = (0..count).map(|_| tc.draw(gs::booleans())).collect();
        let contents: Vec<String> =
            edits.iter().map(|edit| if *edit { format!("main {step}\n") } else { "base\n".to_owned() }).collect();
        let writes: Vec<(&str, &str)> = files.iter().zip(&contents).map(|(f, c)| (f.as_str(), c.as_str())).collect();
        let checked = tip.clone();
        tip = remote.move_main(&format!("move {step}"), &writes);
        let line = format!("{{\"event\":\"workflow_run\",\"action\":\"completed\",\"prs\":[],\"sha\":\"{tip}\"}}\n");
        deliver(&log, &line, pick(&tc, &DELIVERIES), &checked);
        let states: Vec<&'static str> = edits.iter().map(|edit| if *edit { "conflicting" } else { "clean" }).collect();
        check(&tip, &states, &mut expected);
    }

    let (code, rest) = watching.stop();
    assert_eq!(code, Some(0));
    assert!(rest.is_empty(), "checks nobody asked for: {rest:?}");
    for n in 1..=count {
        let events = conflict_events(&events.join(format!("pr-{n}.jsonl")));
        let states: Vec<&str> = events.iter().map(|(state, _)| state.as_str()).collect();
        assert_eq!(states, expected[n as usize - 1], "pr {n}");
        for (state, files_listed) in &events[usize::from(recorded[n as usize - 1].is_some())..] {
            let want: Vec<String> = if state == "conflicting" { vec![files[n as usize - 1].clone()] } else { vec![] };
            assert_eq!(*files_listed, want, "pr {n}");
        }
    }
    assert_eq!(git(&remote.clone, &["for-each-ref", "refs/coord/pr/"]).lines().count(), count as usize);
}

/// Bad PR lists, repos gh can't name, gh failing or answering junk, a watcher on a PR the remote
/// doesn't have, and events paths it can't read or write all exit 2 with a message naming the cause.
#[hegel::test(test_cases = 4)]
fn why_bad_input_exits_2(tc: TestCase) {
    let tmp = tempfile::tempdir().expect("tempdir");
    let plain = tmp.path().join("plain");
    init_repo(&plain);
    let elsewhere = tmp.path().join("elsewhere");
    init_repo(&elsewhere);
    git(&elsewhere, &["remote", "add", "origin", "https://gitlab.com/o/r.git"]);
    let remote = Remote::new(&tmp.path().join("remote"), &[("a.txt", "a\n")]);
    remote.open_pr(1, &[("b.txt", "b\n")]);
    // Events paths coord can't use: a PR file that's a directory, one it can't append to, and an
    // events dir it can't create.
    let (unreadable, read_only, locked) =
        (tmp.path().join("unreadable"), tmp.path().join("read-only"), tmp.path().join("locked"));
    fs::create_dir_all(unreadable.join("demo/pr-1.jsonl")).expect("a dir where a file belongs");
    fs::create_dir_all(read_only.join("demo")).expect("events dir");
    fs::write(read_only.join("demo/pr-1.jsonl"), "").expect("events file");
    fs::create_dir_all(&locked).expect("locked dir");
    let mode = |path: &Path, mode| {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("chmod");
    };
    mode(&read_only.join("demo/pr-1.jsonl"), 0o444);
    mode(&locked, 0o555);
    let failing = fake_gh(&tmp.path().join("failing"), "{\"errors\":[{\"message\":\"Could not resolve\"}]}", 1);
    let junk = fake_gh(&tmp.path().join("junk"), "not json", 0);
    let none = Path::new("");
    // PR 1 exists, so a watcher on it would run rather than fail.
    let pr = tc.draw(gs::integers::<u64>().min_value(2).max_value(99_999)).to_string();
    let (u, ro, l) = (unreadable.display().to_string(), read_only.display().to_string(), locked.display().to_string());
    let (p, e, c, h) = (
        plain.display().to_string(),
        elsewhere.display().to_string(),
        remote.clone.display().to_string(),
        tmp.path().join("home").display().to_string(),
    );
    let cases: [(&str, Vec<&str>, Option<&Path>, &str); 13] = [
        ("two PRs", vec!["why", "1", "2", "-R", "o/r"], None, "several with --watch"),
        ("bad -R", vec!["why", &pr, "-R", "nope"], None, "owner/repo"),
        ("no origin", vec!["why", &pr, "--repo-dir", &p], None, "no origin remote"),
        ("not GitHub", vec!["why", &pr, "--repo-dir", &e], None, "isn't a GitHub repo"),
        ("gh fails", vec!["why", &pr, "-R", "o/r"], Some(&failing), "Could not resolve"),
        ("gh junk", vec!["why", &pr, "-R", "o/r"], Some(&junk), "gh's answer"),
        ("no gh", vec!["why", &pr, "-R", "o/r"], Some(none), "couldn't run gh"),
        ("unknown PR", vec!["why", "--watch", &c, "-R", "o/demo", "--events-dir", &h, &pr], None, "refs/pull/"),
        ("events without watch", vec!["why", &pr, "--events-dir", &h], None, "--watch"),
        ("watch and json", vec!["why", "--watch", &c, "--json", &pr], None, "cannot be used with"),
        (
            "unreadable events",
            vec!["why", "--watch", &c, "-R", "o/demo", "--events-dir", &u, "1"],
            None,
            "couldn't read",
        ),
        (
            "read-only events",
            vec!["why", "--watch", &c, "-R", "o/demo", "--events-dir", &ro, "1"],
            None,
            "couldn't append",
        ),
        ("no events dir", vec!["why", "--watch", &c, "-R", "o/demo", "--events-dir", &l, "1"], None, "couldn't create"),
    ];
    for (name, args, path, needle) in cases {
        let envs: Vec<(&str, &Path)> = path.map(|path| ("PATH", path)).into_iter().collect();
        let output = coord(&args, &envs);
        assert_eq!(output.status.code(), Some(2), "{name}: {}", stderr(&output));
        assert!(stderr(&output).contains(needle), "{name}: {:?} lacks {needle:?}", stderr(&output));
    }
    mode(&locked, 0o755);
}
