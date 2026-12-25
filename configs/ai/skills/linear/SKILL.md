---
name: linear
description: How cutenode/localnetwork's work runs through Linear team LOC and what you may write there. Use when starting localnetwork work or a LOC backlog sweep, reading, filing or commenting on a LOC issue, reaching a finding or decision worth an issue, or opening a localnetwork PR. Triage queue: linear-triage.
---

# linear

localnetwork's issues live in the Localnetwork team (`LOC`) of the `localnetwork` Linear workspace. some of them sync both ways with issues in [cutenode/localnetwork](https://github.com/cutenode/localnetwork), which is public. the repo's [CONTRIBUTING.md](https://github.com/cutenode/localnetwork/blob/main/.github/CONTRIBUTING.md#issues-and-planning) has the workflow people follow. this adds what you do. use the Linear MCP tools: `SearchEntities` and `RetrieveEntities` to find and read, `ListIssues` for a team view, and `CreateIssue`, `UpdateIssue`, `PostComment`, `CreateDocument` and `CreateProjectUpdate` to write. most inputs take UUIDs, so look the id up first. LOC is `team: {key: "LOC"}` where a tool takes a key, and team id `26c9ea6e-192d-4d76-95e1-e89e5ddb3a8f` where it needs one.

## issues first

every piece of localnetwork work runs from a LOC issue, so other people can see it and work alongside us.

- file the issue when the discovery is made or the conclusion is reached (an audit finding, a bug you hit, a decision I made, a plan), before the branch exists. check `SearchEntities` (`entityType: "Issue"`) for one that already covers it first.
- an issue says the outcome, where in the code, and how to test it, so someone else could do it from the issue alone.
- branch as `bnb/loc-<n>-<feature>`, and every pull request says `Fixes LOC-<n>` (or `Part of LOC-<n>` when it's one of several).
- never use the `no-issue` label to get past the PR issue check. if work has no issue yet, file one and link it.
- when a coordinator or another session hands you work with no issue, file it yourself before starting.

## until launch

these hold from 2026-12-10 until launch's first week is over (W8 in the launch plan, `~/marvin-personal/content/localnetwork/launch-plan.md`, section 4).

every new LOC issue gets one launch tag (a label from the LOC `launch` label group) and a priority, and its description says which tag and why:

- **launch-blocking** only when one of these is true:
  1. it `blocks` an issue in the Launch project (a Linear relation, not prose), or it fixes a failing or flaky check that stops a launch-blocking PR from merging.
  2. it's a data-loss, security or sign-in bug on something live at launch: the website, the v0.1.0 CLI's drive writers, the sidecar.
  3. it's a launch step only I can do. it goes on LOC-820 and my launch checklist.

  file it in the Launch project.
- **launch-nice**: a flaky test or CI fix that keeps merges moving but doesn't block a launch PR. otherwise only issues already tagged launch-nice (the plan's old waves 1 and 2) are launch-nice.
- **post-launch**: everything else, in Backlog. findings from audits and reviews are post-launch unless they'd stop a launch watermark's test from passing. so are review follow-ups, coverage steps, CI cost findings that don't block a merge, and anything only a plugin author or CLI power user would notice. terminal player polish is the exception: it stays launch-nice (Q-launch-3 b). an audit that's already running files its post-launch findings as one batch issue.

priority is separate from the tag: the tag sets the broad order, and priority (Urgent to Low) ranks an issue among the others with the same tag. urgent is for data loss, security, a broken main, CI or release, or work its group waits on.

v10101a's issues get a tag like any other. the tag only sets our order, and v10101a picks their own work.

where the tags live: the LOC label group `launch` (launch-blocking, launch-nice, post-launch), one label per issue. the label is the truth. Linear's [Launch project](https://linear.app/localnetwork/project/launch-de5c710c85e8) holds every launch-blocking issue and nothing else, each in one of its milestones. post-launch issues may sit in a stream project instead. like other labels, these sync to the GitHub issue.

work in progress:

- six streams at most. until launch-blocking build work hits zero (W5), at least four work launch-blocking issues, in this order: in-flight launch PRs (review fixes, rebases, CI), LOC-1274 and the lexicon prerequisites (LOC-764, LOC-1007), release and deploy ops, then the prepare checklist and the CLI contract. the other two take launch-nice High work or flake fixes.
- one Rust stream at a time, two heavy ones at most. a new builder starts only while the merge queue is under 2 hours.
- a stream blocked on one of my steps for more than a day stops. the step goes on my sitting list.
- no new audit, review pass or research agent starts unless a launch-blocking issue needs its output.

## what syncs to GitHub is public

a LOC issue is synced when its `syncedWith` has a `github` entry with `synced: true` (`RetrieveEntities` selecting `syncedWith`). its attachments don't show the link. a synced issue's title, description and labels, and the comment thread whose first comment is from "GitHub", show up on the public GitHub issue. labels sync too: LOC-109's `bug, locallibrary` are #279's.

- never write agent wording (agents, AI, Claude, sessions, skills) in synced issue text or in a GitHub-synced comment thread. no machine paths, account names or secrets there either. write it the way a person working on the project would.
- never apply `bot-ready` to a synced issue. it's for Linear-only issues.

## status moves itself

don't set In Progress, In Review or Done by hand: the linked pull request or `bnb/loc-<n>-…` branch moves the issue.

## what you write without asking

- **findings on an issue you worked on**: a new top-level comment (`PostComment` with `target: {type: "Issue", id}`; a `Comment` target replies in that thread instead). it stays in Linear. never reply in the thread whose first comment is from "GitHub" ("This comment thread is synced to a corresponding GitHub issue"): replies there are posted on the GitHub issue. I copy over what should be public.
- **an issue for work you're starting**, as in issues first above: a new issue with labels from [labels.yml](https://github.com/cutenode/localnetwork/blob/main/.github/labels.yml) plus its launch label.
- **a problem you found that isn't your task**: a new issue in Triage (`CreateIssue` with `team: {key: "LOC"}` and `state: {type: "triage"}`; with no state the team files it in Backlog) with labels from [labels.yml](https://github.com/cutenode/localnetwork/blob/main/.github/labels.yml), its launch label and `relationships: [{isRelatedTo: <uuid>}]` pointing at the issue you were on. most issues filed in Linear don't sync to GitHub, so check `syncedWith` on each one, and write every issue as if it's public anyway, since sync can change.
- **a sweep batch's report**: a document on the project its issues are in (`CreateDocument` with `parent: {type: "Project", id}`), titled with the branch name. the coordinator posts one project update (`CreateProjectUpdate`) when the sweep ends.

the MARVIN session (a `~/marvin-*` workspace) follows its own CLAUDE.md instead, so it may close, cancel, prioritize and assign LOC issues on its own judgment and report after. every other agent follows this section.

anything else waits for me: priority, estimate, project, assignee, labels on an existing issue, closing, cancelling, marking duplicates, and deleting. put those in your report as proposals.

## comment on a fixed issue

```markdown
Fixed on `bnb/<branch>`.

Cause: <one or two sentences> ([path.rs:123](https://github.com/cutenode/localnetwork/blob/<sha>/path.rs#L123)).
Fix: <what changed>.
Test: `<test name>` fails without the fix and passes with it.
```

say "partly fixed" or "not fixable here" plainly, with why (needs hardware, a real account, or a decision).

## picking up work

work comes from the "Free to take" team view: the `bot-ready` label in Backlog or Todo, which `ListIssues` also finds with `view: {type: "Team", teamId, facet: "all"}` and `filter: {labels: {$any: "bot-ready"}, status: {$is: ["Backlog", "Todo"]}}`. the label means the issue names the outcome, where in the code, and how to test it, and needs no hardware, real account or decision. skip an issue whose "blocked by" relations aren't Done (`RetrieveEntities` selecting `relations`). when several sessions work LOC at once, give each one area label (`locallibrary: player`, `web: epk`) so their branches don't touch the same files, and start blocked work only after what blocks it merges.

## who's on it

- assign an issue you pick up or work to the botandbang Linear user (`accountsbotandbang`), never to me, and unassign it when you stop without finishing. an issue assigned to me means I'm on it myself.
- an outside contributor's issue keeps its assignee, even when you push to their PR to help it land.
- outside contributors build their own ideas, not the issues I file, so never offer or assign them ours. a follow-up on their PR is ours to do: a sub-issue of their issue, assigned to botandbang when an agent picks it up.
- when one of their issues is "blocked by" ours, or says so in a comment, that work goes to the front.
- before starting, check the "In flight" view and the "Working alongside" team document's "Stacks open now". keep that table current when a stack you own lands or changes.

## labels

if a label you need is missing in LOC, create it (`CreateIssueLabel` with `team: {key: "LOC"}`) with the same name, colour and description as [labels.yml](https://github.com/cutenode/localnetwork/blob/main/.github/labels.yml).

## writing

cite code as `path:line` with a GitHub link.
