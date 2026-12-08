//! Why a PR isn't landing, from one GraphQL answer and the local conflict check. Kept free of
//! I/O so it can be property-tested. The rules are the merge coordinator's: base is main, an
//! approval on the current head, mergeable, the CI workflow's run on the head passed, and every
//! required check on the head passed.

use indexmap::IndexSet;
use serde::Serialize;

use super::github::{BaseRef, Context, PullRequest, Repository};
use super::local::{Local, LocalState};
use crate::text::short_sha;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub url: String,
    pub verdict: Verdict,
    pub base: String,
    pub head_sha: String,
    pub merge_queue_enabled: bool,
    pub queue: Option<Queue>,
    /// In the order the coordinator works through them.
    pub blockers: Vec<Blocker>,
    pub local: Option<Local>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Merged,
    Closed,
    /// In the merge queue, whatever else it reports.
    Queued,
    /// Nothing blocks queueing or merging it.
    Ready,
    Blocked,
}

#[derive(Debug, Serialize)]
pub struct Queue {
    pub state: String,
    pub position: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Blocker {
    pub kind: Kind,
    pub detail: String,
}

/// What a blocker is about, in the order they're reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    MergeState,
    Approval,
    RequiredCheck,
    Ci,
    Queue,
    Base,
    MergeRef,
    Conflict,
}

/// The report on `repo`'s pull request, with `local` from the conflict check if it ran.
pub fn report(repo: &Repository, local: Option<Local>) -> Report {
    let pr = &repo.pull_request;
    let default_branch = repo.default_branch_ref.as_ref().map_or("main", |branch| branch.name.as_str());
    let blockers = if pr.state == "OPEN" { blockers(pr, default_branch, local.as_ref()) } else { Vec::new() };
    let verdict = match (pr.state.as_str(), &pr.merge_queue_entry) {
        ("MERGED", _) => Verdict::Merged,
        ("CLOSED", _) => Verdict::Closed,
        (_, Some(_)) => Verdict::Queued,
        _ if blockers.is_empty() => Verdict::Ready,
        _ => Verdict::Blocked,
    };
    Report {
        repo: repo.name_with_owner.clone(),
        number: pr.number,
        title: pr.title.clone(),
        url: pr.url.clone(),
        verdict,
        base: pr.base_ref_name.clone(),
        head_sha: pr.head_ref_oid.clone(),
        merge_queue_enabled: pr.is_merge_queue_enabled,
        queue: pr
            .merge_queue_entry
            .as_ref()
            .map(|entry| Queue { state: entry.state.clone(), position: entry.position }),
        blockers,
        local,
    }
}

fn blockers(pr: &PullRequest, default_branch: &str, local: Option<&Local>) -> Vec<Blocker> {
    let head = short_sha(&pr.head_ref_oid);
    let base = &pr.base_ref_name;
    let mut blockers = Vec::new();
    // Added in `Kind` order, which is the order they're reported in.
    let mut add = |kind, detail: String| blockers.push(Blocker { kind, detail });

    if let Some(detail) = merge_state(pr) {
        add(Kind::MergeState, detail);
    }
    if let Some(detail) = approval(pr) {
        add(Kind::Approval, detail);
    }
    for context in pr.base_ref.as_ref().map(required_checks).unwrap_or_default() {
        match check_state(pr, &context) {
            None => add(Kind::RequiredCheck, format!("{context:?} hasn't reported on {head}")),
            Some((state, false)) => add(Kind::RequiredCheck, format!("{context:?} is {state} on {head}")),
            Some((_, true)) => {}
        }
    }
    if let Some(detail) = ci(pr) {
        add(Kind::Ci, detail);
    }
    if let Some(entry) = pr.merge_queue_entry.as_ref().filter(|entry| entry.state == "UNMERGEABLE") {
        add(Kind::Queue, format!("the merge queue marked it {} at position {}", entry.state, entry.position));
    }
    match &pr.base_ref {
        None => add(Kind::Base, format!("base branch {base} is gone")),
        Some(_) if base == default_branch => {}
        Some(base_ref) => {
            let below = base_ref.associated_pull_requests.nodes.first();
            let detail = match below {
                Some(below) => format!("stacked on {base} (#{}), not {default_branch}", below.number),
                None => format!("base is {base}, not {default_branch}, and no open PR has it as its head"),
            };
            add(Kind::Base, detail);
        }
    }
    // Only on the default branch: a stacked PR's merge ref can sit on the merge ref of the PR below
    // it (localnetwork #875's did), and GitHub rebuilds it when the PR is retargeted anyway.
    if let Some(detail) = stale_merge_ref(pr).filter(|_| base == default_branch) {
        add(Kind::MergeRef, detail);
    }
    if let Some(local) = local.filter(|local| local.state == LocalState::Conflicting) {
        let files = local.files.join(", ");
        add(Kind::Conflict, format!("{files} against {base} at {} (local merge-tree)", short_sha(&local.base_sha)));
    }
    // BLOCKED with nothing above to show for it: a rule this report doesn't read.
    if pr.merge_state_status == "BLOCKED" && blockers.is_empty() {
        let detail = "BLOCKED by a rule coord doesn't read (code owners, conversation resolution, deployments)";
        blockers.push(Blocker { kind: Kind::MergeState, detail: detail.to_owned() });
    }
    blockers
}

fn merge_state(pr: &PullRequest) -> Option<String> {
    let (status, mergeable, base) = (pr.merge_state_status.as_str(), pr.mergeable.as_str(), &pr.base_ref_name);
    let why = if pr.is_draft || status == "DRAFT" {
        "a draft".to_owned()
    } else if mergeable == "CONFLICTING" || status == "DIRTY" {
        format!("the owner merges {base} in")
    } else if status == "BEHIND" {
        format!("behind {base}, which must be merged in first")
    } else if (mergeable == "UNKNOWN" || status == "UNKNOWN") && pr.merge_queue_entry.is_none() {
        // A queued PR reads UNKNOWN for as long as it's queued (localnetwork #842 did), so only
        // an unqueued one is waiting on GitHub here.
        "GitHub hasn't worked out mergeability yet; ask again in a minute".to_owned()
    } else {
        return None;
    };
    Some(format!("{status}, {mergeable}: {why}"))
}

fn approval(pr: &PullRequest) -> Option<String> {
    let decision = pr.review_decision.as_deref();
    let latest = pr.reviews.nodes.last();
    let Some(commit) = latest.and_then(|review| review.commit.as_ref()) else {
        return Some(format!("no approval ({})", decision.unwrap_or("no review required")));
    };
    let head = &pr.head_ref_oid;
    if commit.oid != *head {
        let by = latest.and_then(|review| review.author.as_ref()).map_or("a deleted account", |a| a.login.as_str());
        let (approved, head) = (short_sha(&commit.oid), short_sha(head));
        return Some(format!("approved on {approved} by {by}, but the head is {head}: needs re-approval"));
    }
    // An approval on the head with another review (changes requested, code owners) still pending.
    decision
        .filter(|decision| *decision != "APPROVED")
        .map(|decision| format!("{decision} despite an approval on the head"))
}

/// The status checks the base branch's rulesets require, each once.
fn required_checks(base: &BaseRef) -> IndexSet<String> {
    base.rules
        .nodes
        .iter()
        .filter(|rule| rule.kind == "REQUIRED_STATUS_CHECKS")
        .filter_map(|rule| rule.parameters.as_ref())
        .flat_map(|parameters| parameters.required_status_checks.iter().map(|check| check.context.clone()))
        .collect()
}

/// A check's state on the head and whether GitHub counts it as passing, from the newest report
/// under that name. GitHub lets SKIPPED and NEUTRAL through, which is why the CI run is read too.
fn check_state(pr: &PullRequest, name: &str) -> Option<(String, bool)> {
    let contexts = pr.commits.nodes.last()?.commit.status_check_rollup.as_ref()?;
    contexts.contexts.nodes.iter().rev().find_map(|context| match context {
        Context::CheckRun { name: run, status, conclusion } if run == name => {
            let state = conclusion.clone().unwrap_or_else(|| status.clone());
            let passing = matches!(state.as_str(), "SUCCESS" | "NEUTRAL" | "SKIPPED");
            Some((state, passing))
        }
        Context::Status { context, state } if context == name => Some((state.clone(), state == "SUCCESS")),
        _ => None,
    })
}

/// The CI workflow's newest run on the head must have completed with success. A stuck or queued
/// run blocks even when every check that reported is green.
fn ci(pr: &PullRequest) -> Option<String> {
    let head = short_sha(&pr.head_ref_oid);
    let suites = pr.commits.nodes.last().map(|node| node.commit.check_suites.nodes.as_slice()).unwrap_or_default();
    let run = suites.iter().rev().find_map(|suite| {
        let run = suite.workflow_run.as_ref()?;
        let is_ci = run.workflow.resource_path.ends_with("/ci.yml") || run.workflow.name == "CI";
        is_ci.then_some((suite, run))
    });
    let Some((suite, run)) = run else {
        return Some(format!("no CI workflow run on {head}"));
    };
    if suite.status != "COMPLETED" {
        return Some(format!("{} is {} on {head}: {}", run.workflow.name, suite.status, run.url));
    }
    let conclusion = suite.conclusion.as_deref().unwrap_or("nothing");
    (conclusion != "SUCCESS").then(|| format!("{} concluded {conclusion} on {head}: {}", run.workflow.name, run.url))
}

/// merge_commit_sha built on an older base tip than the branch has now. A merge queue can refuse
/// a PR over checks run on that old merge ref.
fn stale_merge_ref(pr: &PullRequest) -> Option<String> {
    let merge = pr.potential_merge_commit.as_ref()?;
    let built_on = &merge.parents.nodes.first()?.oid;
    let tip = &pr.base_ref.as_ref()?.target.oid;
    (built_on != tip).then(|| {
        format!(
            "merge ref {} is built on {}, but {} is at {}: closing and reopening rebuilds it",
            short_sha(&merge.oid),
            short_sha(built_on),
            pr.base_ref_name,
            short_sha(tip),
        )
    })
}
