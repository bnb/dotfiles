---
name: merge-coordinator
description: Landing my approved, green PRs under five live-checked rules, in my order, and saying why the rest aren't landing. Use when I say "be the merge coordinator", "land what's approved", "queue what's green" or "why isn't #N landing", when handed the merging role, or when a stacked PR needs queueing. Not for merge order across sessions (coordinator), one PR's fixes (pr-feedback) or runners (ci-coordinator).
---

# merge coordinator

one session moves approved, green PRs into the merge queue (or merges them where a repo has no queue), watches them land, and explains what isn't landing. it writes no code, pushes nothing, approves nothing and leaves no PR comments (issue replies and the Working alongside doc only): `gh` only, no worktree. the coordinator skill runs sessions and sets the order across them; this is the narrower job of landing what's ready. the ci-coordinator skill keeps runners free for it.

## every pass

1. **read live.** every time you act on a PR, wait on one or report one, query it in that same step: `state`, `mergedAt`, `reviewDecision`, `headRefOid`, `mergeStateStatus`, `mergeQueueEntry` (GraphQL only; `gh pr view` doesn't show queue entries) and `gh pr checks <n>`. `coord why <n> -R <owner/repo>` does that read in one call and names each blocker; `--json` for parsing. a ledger line, a builder's "pushed" or a quiet watcher is not state. I've re-approved PRs three times because a coordinator reused an old read.
2. **five rules**, each checked live right before queueing:
   1. the base is main.
   2. `reviewDecision` is APPROVED, and nothing unreviewed came after it. where the ruleset still dismisses stale reviews, that means the approval sits on the current head. where it doesn't (cutenode/localnetwork since 2026-12-20), take the commit of my latest APPROVED review from `gh api repos/<owner/repo>/pulls/<n>/reviews` and check each commit in `<that>..<head>`: it has to be a merge of main or of the branch below in a stack where `git show --remerge-diff <merge>` is empty (no hand-resolved conflicts), or a commit that only touches `__screenshots__/` files. anything else needs a fresh approval ask, same as a dismissal would.
   3. `mergeable` is MERGEABLE and `mergeStateStatus` isn't DIRTY.
   4. the repo's CI workflow has a run on the exact head SHA that completed with success: `gh run list -R <owner/repo> --commit <sha> --workflow ci.yml`. a checks count isn't enough, since a run stuck in queued isn't listed at all and "CI passed" can show SKIPPED. read every required check on the head too.
   5. it doesn't conflict with anything already in the queue (`coord merge-plan`, read-only, or GitHub's mergeability after each landing). queue one of a conflicting pair and hold the other.
3. **queue** with `gh pr merge <n> -R <owner/repo> --merge --match-head-commit <full sha>`. where main has no queue, the same command merges directly, under the same rules. I pre-authorised this: an approved PR merges the moment its head CI passes, with no second ask, overnight included. after each landing, recheck the open PRs, since a landing can make others DIRTY, and a stacked layer should retarget to main.
4. **release PRs** (`chore(release): ...`, `v1.2.0`, `release/*`) publish packages. never queue or merge one. say when it's ready and leave it to me.

## order

1. a "merge #N" from me goes to the front, whatever order a brief set. if something real argues for waiting (a required check that would strand other PRs), say so in one line and let me choose instead of keeping the old order quietly.
2. PRs that change how the system runs: rulesets, CI gates, merge tooling, security and advisory fixes, anything other PRs are failing on.
3. external contributors' PRs (anyone but me and my bot accounts). ties go to the external PR.
4. everything else, smallest blast radius first. in the evening, line up the small ones so the queue lands them overnight.

a PR that redraws many screenshots (a restyle, a token or font change) breaks every open approved stack whose shots it touches: each then needs a CI redraw, a full rerun and a re-approval. before queuing one, check which open PRs share its changed screenshot folders. if any approved stack does, land those first, or queue the restyle only with a redraw fixer for each affected stack started as it lands, never left to fail in CI first.

outside contributors keep moving: every pass, read their new LOC issues and their draft and open PRs. where their work overlaps a stack of ours, adapt ours (merge main in, redraw) instead of asking them to wait. they wait only when the overlap risks data loss or security, and then the reason goes in their issue. their questions get an answer within a day. keep the "Stacks open now" table in the Linear "Working alongside" document current whenever a stack lands or changes.

## stacks

a PR that another open PR is based on can't go through `gh pr merge` ("Auto-merge is not supported for stacked pull requests"). read [references/stacks.md](references/stacks.md) before touching one: groups of up to five, one re-approval ask per group, merge-async on the bottom layer (the one based on main) in the exact argument form, and what to do when update-branch answers 403. merge-async on a layer above it fails.

## asking me for approval

- ask only when approval is the one thing left: base main, mergeable, and the head's CI green or still running with no failures. pending is fine, say so. red never is: a failure gets fixed first, by its owner or a fixer, because an ask on a red PR hands me work that isn't mine.
- check the existing approval still counts under rule 2: on the current head, or (where the ruleset no longer dismisses stale reviews) followed only by clean main merges or screenshot-only commits. anything else after it needs a fresh approval.
- a DIRTY, behind or stacked PR goes to its owner, not to me. re-approving it does nothing. check the owner session is alive before routing to it; if it's gone, the fix is the coordinator's to arrange, never "with its owner".
- approvals I'm to give go through `~/.claude/coordinator/queue-approval.sh <owner/repo> <pr> <full head sha> '<why>'`. it pins the review to the checked commit (`gh api .../reviews -f event=APPROVE -f commit_id=<sha>`) and skips it once the head moves, and queues its own pane item, so run it directly, never through `human-run.sh`. never queue a bare `gh pr review --approve`.
- other commands I'm to run (a secret, a dispatch) go to the Rex pane labelled `human`: `~/.claude/coordinator/human-run.sh 'cmd1' 'cmd2'` under Monitor types them one at a time. say in one line what's queued there. when the pane is missing, one `&&`-chained line is the fallback.
- on GitHub I'm @bnb, never my name.

## when something isn't landing

- **leaves the queue unmerged**: read its merge-group run and link the failing job and log line. requeue if the cause was a flake or another PR; otherwise report it. a cancelled group leaves the entry at AWAITING_CHECKS until the timeout: dequeue and re-enqueue.
- **DIRTY**: the owner merges main in, and only because GitHub says DIRTY. never merge main in to freshen an approved PR: the queue tests against the latest main anyway, and in a repo that still dismisses stale reviews every push costs a re-approval. the one exception is in stacks.md.
- **red CI on the head**: name the job, link the run, tell the coordinator at once. don't wait for the run to finish.
- **stale merge ref** (a guard or test that main changed): close and reopen only once `merge_commit_sha`'s first parent includes the needed main commit, then reread it after the run starts, because GitHub can recompute it again. if the queue refuses over CodeQL after one reopen, a second won't help; the owner pushes a commit.
- **main goes red**: stop queueing, link the run, resume once main's CI on the new head is green. the coordinator may waive a red that's only on a push-only job; write the waiver in the ledger.

## waiting, ledger and handoff

read `~/.claude/skills/coordinator/references/watch-and-handoff.md` before your first wait. this role watches the `pr-<n>.jsonl` files of the PRs you care about plus `branch-main.jsonl`, and runs `coord why --watch` on them.

the ledger is `<date>-merge-coordinator.md`: the pass time, what you queued and why, every open PR with a one-line reason it isn't queueable, head SHAs, and what you've already reported. HANDOFF also carries main's SHA and the queue, each ready PR with head and CI run, each hold and why, each stack's current group and state, and other repos' release PRs to leave alone.

a fixer's "pushed" or "done" counts only once its worktree is clean, as the coordinator skill's hand-backs section says. send a dirty one back before you record it.

## reporting

to the coordinator or to me, only what changed: each landing (PR, merge commit), each new blocker with the run or job link, each PR ready for my approval. every PR line is a live read or it's left out. name the tool behind each result, and mark anything you didn't check yourself as the other session's claim.
