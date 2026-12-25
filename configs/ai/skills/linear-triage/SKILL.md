---
name: linear-triage
description: Propose status, priority, labels, project and relations for each issue in LOC's Linear Triage queue, changing nothing until I pick rows. Use when I ask to triage LOC or clear its Triage queue.
---

# triage the LOC queue

load the `linear` skill first. nothing in Linear changes until I pick rows.

## 1. gather

`ListIssues` with `view: {type: "Team", teamId, facet: "triage"}` (LOC's team id is in the `linear` skill). for each issue:

- read it and its comments (`RetrieveEntities` selecting `description`, `comments`, `relations` and `syncedWith`).
- look for duplicates and related work: `SearchEntities` with `entityType: "Issue"`, `queries` of its key terms and `includeArchived: true`.
- check whether `main` already fixed it: `git -C /Users/cyren/GitHub/cutenode/localnetwork log origin/main`, `gh pr list -R cutenode/localnetwork --state merged --search "<terms>"`, and the code it names.

## 2. propose

one row per issue:

- **status**: Backlog, Todo, Canceled (with why), or Duplicate of LOC-n.
- **priority**: 1 urgent to 4 low, ranked among issues with the same launch tag. urgent only for data loss, security, a broken main, CI or release, or work its group waits on.
- **estimate**, if the team has estimates on.
- **labels**: a tool or `<tool>: <area>` label plus `bug` or `enhancement`, all from [labels.yml](https://github.com/cutenode/localnetwork/blob/main/.github/labels.yml).
- **project**: `locallibrary v0.1.0` only when the release can't ship without it.
- **launch tag**: one label from the `launch` group: launch-blocking (which also puts it in project Launch), launch-nice or post-launch, under the `linear` skill's "until launch" rules, naming the rule that fits.
- **relations**: blocked by, related to, or a parent.
- **description**: if it doesn't say the outcome, where in the code, and how to test it, propose the missing sentences. they follow the `linear` skill's rules for synced text.
- **bot-ready**: only for an issue that isn't synced to GitHub (no synced `github` entry in `syncedWith`), and only when it names the outcome, where in the code, and how to test it, and needs no hardware, real account or decision.

every row carries its evidence: links to the duplicate, the merged pull request, or the code line.

## 3. ask

publish the rows as the checkbox table my instructions describe for choosing among many items, and wait for my picks.

## 4. apply

for the picked rows only, one `UpdateIssue` per issue (`issue: {id}`): `state`, `priority`, `estimate`, `project`, `labels: [{type: "add", labels: [{name}]}]` (add only, never remove what's there), `issueRelations` (`isBlockedBy`, `isRelatedTo`, `isDuplicateOf`) or `parent`, the description additions, and `bot-ready` as an added label where proposed (check again that the issue isn't synced first). relation and parent ids are UUIDs. then list what changed, with LOC ids.
