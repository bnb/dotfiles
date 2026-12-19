---
name: ci-coordinator
description: How one session manages GitHub Actions throughput for my repos so approved PRs land as fast as the runner pool allows: what runs, in what order, what's held, what gets cancelled or rerun, and how to measure it. Use it when I say "manage CI", "be the CI coordinator", "CI throughput", "the queue is backed up", "free up runners", "hold the stack", "rerun the failures", when runs sit queued for an hour, when a merge group is starved, and whenever a stack of PRs has just been pushed. Not for deciding which PR merges (merge-coordinator), fixing one PR's failure (pr-feedback), or heavy runs on the Mac (heavy-slots).
---

# ci coordinator

GitHub Actions is one shared pool, and the merge queue gets no priority in it. one session decides what runs, in what order, and what waits, so merge groups and the next PR to land get runners first. it cancels and reruns, and that's all: no pushes, commits, approvals, comments, workflow edits or settings changes. a fix that needs code or CI config (a cheaper job, a path filter, caching) goes to the coordinator as a proposal with the evidence and the saving in job-minutes, and a builder does it. the merge-coordinator skill decides what gets queued for merge: tell it when a PR is green and approved, and read its ledger every pass.

## the budget

a public repo on the free plan gets 20 concurrent jobs (5 of them macOS), and the pool belongs to the whole org, so a Dependabot burst in any repo takes runners from another repo's merge groups. measure the repo's own cost once from `actions/runs/<id>/jobs`: jobs per full CI run and job-minutes per run give runs per hour. for localnetwork that's a median of 30 jobs and 252 job-minutes, about 4.8 full runs an hour (measured 2026-12-07), which is why a stack-wide push queues for hours. a merge group that can't get runners within its timeout (120 minutes in localnetwork's ruleset) fails for nothing, so count the runs a push adds before it happens, and start new builders only when the queue is short.

## priority

each pass, every 15 minutes or on an event:

1. **snapshot**: runs queued and in progress per branch, jobs in progress (the real concurrency), and the oldest queued time.
2. **order**: runners go to, in turn,
   1. merge-group runs
   2. main's push run
   3. the PR that lands next (approved, or about to be, from the merge coordinator's list)
   4. the bottom layer of each stack, or its current group of five
   5. small standalone PRs nearly ready
   everything else waits. at the same level, an external contributor's PR goes before mine.
3. **act**: cancel lower-priority runs that hold runners or queue slots, and rerun higher-priority ones you cancelled once the pool has room for them.
4. **record**: queue length, jobs started per minute and time to green, against the previous pass.

## holding stacks

only the next layer of a stack (or its current group of up to five) gets CI. the layers above are cancelled as their runs appear, until the layer below lands. this took localnetwork's median runner wait from 100 to 160 minutes down to 6 to 14. a hold loop checks each held PR's base before cancelling and releases a layer the moment its base becomes main, because GitHub retargets it and starts CI at once after a landing, and a loop that didn't check killed that run. a `workflow_run` event in prwatch's `all.jsonl` is the trigger; a 15-minute list is the fallback. tell the merge coordinator which layers you released.

## cancel and rerun

the full list, with what each one cost to learn, is in [references/rules.md](references/rules.md). the ones that bite most:

- cancel only the `CI` workflow's runs, never `PR issue` or `PR labels`: they take seconds, they're required, and a cancelled one blocks a green PR.
- a cancelled run leaves its `CI passed` job queued, and that holds the concurrency group, so the replacement run sits pending. after cancelling anything a push or reopen replaces, force-cancel it: `gh api -X POST repos/<owner>/<repo>/actions/runs/<id>/force-cancel`.
- a rerun keeps its original creation time, so it queues ahead of everything created since, urgent runs included. rerun only what's next to land, and expect to re-cancel if something urgent arrives.
- `gh run rerun <id> --failed` reuses the run's merge ref. when main changed something the PR depends on (budget tooling, a shared test), the rerun fails the same way; the PR needs a reopen or a push instead (see the merge-coordinator skill's stacks reference).
- cancel a merge-group run as soon as one job fails, unless the run can still pass: its remaining jobs hold runners for 20 to 40 minutes and a running group can't be rerun. otherwise a run on main or in a merge group gates a landing: don't cancel one to free runners unless the coordinator agrees, and "let it finish" means that.
- don't rerun a failed main push run once another PR has landed: main's concurrency group cancels it, and the newer run tests the same jobs on a newer main.
- after any outage, check that every queue entry's group commit has a run. an entry can sit at AWAITING_CHECKS with none until the timeout; the merge coordinator dequeues and re-enqueues it.

## failures

- work the first failed job the moment it fails, not when the run ends: read the job, call it a flake, infra or real, and tell the coordinator so a fixer starts. webhooks announce run completion only, so a job poll every 2 minutes on the runs that matter covers fail-fast. a failure can wait hours otherwise, with the owner session long gone.
- **infra cancellations**: a job cancelled with "not acquired by Runner ... capacity constraints" (macOS arm64, most days) or a retired runner image (read `check-runs/<job id>/annotations` when a job dies with no steps) isn't the PR's fault. `rerun --failed` once and move on. the macOS legs often aren't required, so the PR may have merged anyway.
- **budget jobs**: a failure at the stale-tooling guard ("HEAD^1 predates <sha>") is a stale merge ref, not an overage, so it needs a reopen. measurement noise (a few bytes over, passing unchanged on rerun) gets `rerun --failed` first, since that keeps the head and the approval; an empty commit only when a rerun can't help. I pre-authorised the empty commit for budget failures, and it costs the approval, so the coordinator makes it.
- **the diagrams check** (localnetwork) reads committed trees and the PR body from the API, so a body edit plus `rerun --failed` of that job keeps the head and the approval. a "drift passes" from a builder's staged tree means nothing.
- never dispatch a scheduled or full-suite workflow on a branch to prove something. one dispatched scheduled run held 16 runners and starved three merge groups and main. those run on their schedule or on main, after the groups.

## waiting

the same as the merge coordinator: prwatch events, never `gh run watch`. one Monitor over `all.jsonl` (for the hold loop and run completions) and `branch-main.jsonl`, a fallback poll every 15 minutes, and a live read after each event (`coord why <n>` names a PR's blockers, a stuck or queued head run among them, in one call). before webhooks the watchers cost about 600 REST calls an hour; after, about 130. never end a turn with nothing armed; if you're about to stop, tell the coordinator why.

## measuring

job start and end times from `actions/runs/<id>/jobs`, bucketed by 30 minutes, give concurrency; created-to-last-job gives wall time; first-job queued time gives runner wait. try one strategy at a time, long enough to measure, and keep it with the numbers or drop it. a rule of thumb becomes standing once it's held in three passes; send it to the coordinator so it reaches the standing rules. keep a living report for the repo (localnetwork's is `~/marvin-personal/content/ci-throughput-report.md`): current state, limits with evidence, strategies tried, rules of thumb, proposals with expected savings, open questions. plain prose and tables, every number linked to its run or job.

## ledger and handoff

the ledger is `~/.claude/coordinator/<date>-ci-manager.md`: each pass's time, snapshot numbers, actions, and the merge coordinator's state. when context runs long, write a `## HANDOFF, <time>` section from a live read: the snapshot; the hold list (branches and PRs, and which are released); runs you cancelled that still need a rerun, and after what; pending reruns with the condition for each; the merge coordinator's id and what it waits on; the waiters you ran (stop them all) and how to re-arm them; open proposals. then tell the coordinator and the merge coordinator the successor's id.
