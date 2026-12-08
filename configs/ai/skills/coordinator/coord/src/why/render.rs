//! The report as text: a verdict line, one line per blocker, then the local check.

use super::local::LocalState;
use super::verdict::{Kind, Report, Verdict};
use crate::text::{one_line, printable, short_sha};

const TITLE_WIDTH: usize = 72;

pub fn report(report: &Report) -> String {
    printable(&lines(report))
}

fn lines(report: &Report) -> String {
    let count = report.blockers.len();
    let blockers = match count {
        0 => String::new(),
        1 => ", 1 blocker".to_owned(),
        _ => format!(", {count} blockers"),
    };
    let verdict = match (report.verdict, &report.queue) {
        (Verdict::Merged, _) => "merged".to_owned(),
        (Verdict::Closed, _) => "closed without merging".to_owned(),
        (Verdict::Ready, _) if report.merge_queue_enabled => "ready to queue".to_owned(),
        (Verdict::Ready, _) => "ready to merge".to_owned(),
        (Verdict::Queued, Some(queue)) => format!("queued at position {} ({}){blockers}", queue.position, queue.state),
        _ => format!("blocked{blockers}"),
    };
    let title = one_line(&report.title, TITLE_WIDTH);
    let mut out = format!("{}#{} {verdict}: {title}\n", report.repo, report.number);
    for blocker in &report.blockers {
        out.push_str(&format!("  {}: {}\n", label(blocker.kind), blocker.detail));
    }
    let Some(local) = &report.local else {
        return out;
    };
    let base = short_sha(&local.base_sha);
    match local.state {
        LocalState::Clean => out.push_str(&format!("  local: merges cleanly into {} at {base}\n", report.base)),
        // Already a blocker above.
        LocalState::Conflicting => {}
        LocalState::Missing => {
            let missing: Vec<&str> = local.missing.iter().map(|sha| short_sha(sha)).collect();
            let fetch = format!("git fetch origin {} pull/{}/head", report.base, report.number);
            out.push_str(&format!("  local: skipped, the clone lacks {} ({fetch})\n", missing.join(" and ")));
        }
    }
    out
}

fn label(kind: Kind) -> &'static str {
    match kind {
        Kind::MergeState => "merge state",
        Kind::Approval => "approval",
        Kind::RequiredCheck => "required check",
        Kind::Ci => "ci",
        Kind::Queue => "queue",
        Kind::Base => "base",
        Kind::MergeRef => "merge ref",
        Kind::Conflict => "conflict",
    }
}
