# cancel, rerun and reopen rules

learned on cutenode/localnetwork in December 2026. the ones marked (localnetwork) depend on that repo's workflows; the rest are GitHub Actions behaviour.

1. **cancel only `CI` runs, never `PR issue` or `PR labels`.** they're a couple of short jobs and required. a cancelled one fails the required check, and a green PR sits blocked on it.
2. **force-cancel after cancelling a run a push or reopen replaces.** a cancelled run's `CI passed` job still waits for a runner and holds the concurrency group, so the new run sits pending. one PR lost 13 minutes that way; `POST actions/runs/<id>/force-cancel` ended it at once.
3. **a rerun keeps its run's creation time.** it queues ahead of every run created since, so rerunning six old runs once held all 20 runners while two merge groups and three urgent PRs waited 30 minutes with their first job queued. rerun low-priority work only when nothing urgent can still arrive, or accept re-cancelling.
4. **a `--failed` rerun reuses the run's merge ref.** a stacked layer's ref nests through every layer below down to main as of the run's creation. after main changes something the PR depends on, reopen instead, and only once `merge_commit_sha` sits on the new main.
5. **(localnetwork) a `tools/budgets/` change on main fails every open PR's budget jobs at a guard** ("HEAD^1 predates <sha>") until each is reopened. the cost is a full run per PR, so land budget-tooling PRs when few PRs are in flight.
6. **read `merge_commit_sha` before a reopen, not after.** the reopen's run tests the merge sha from its event payload. reopen before GitHub has recomputed the ref and the run tests the old one; four PRs each wasted a full run that way in one morning. and after the run starts, read it again: a second recompute leaves CodeQL a sha behind, and the queue refuses the PR. then a push to the head is the fix, not another reopen.
7. **compare the run's checkout with the PR's current merge sha before queueing.** the job log's "HEAD is now at" line names what was tested. a mismatch gets "Code scanning is still expecting a result" from the queue.
8. **cancel a merge-group run as soon as one job fails**, unless it can still pass. its remaining jobs hold runners for 20 to 40 minutes and a running group can't be rerun.
9. **after an outage, check every queue entry's group commit has a run.** GitHub can lose the `merge_group` event and leave the entry at AWAITING_CHECKS until the 120-minute timeout. a dequeue and re-enqueue fixes it.
10. **the 20-job pool is the org's**, not the repo's. runs in four repos together held 17 to 19 jobs with 7 to 23 queued, which no per-repo limit explains.
11. **don't rerun a failed main push run once another PR has landed.** main's concurrency group cancels it within a minute, and the newer run covers the same jobs.
12. **a hold loop releases a layer the moment its base becomes main.** after a landing GitHub retargets the next layer and may start its CI at once; a loop that only checked the branch list cancelled that run.
13. **a run cancelled before its jobs existed can't be rerun** ("cannot be retried"). look for a sibling run on the same head.
14. **a job cancelled without steps or a log usually names its reason in the check-run annotations** (`gh api repos/<owner>/<repo>/check-runs/<job id>/annotations`): a retired runner image, or "not acquired by Runner" for macOS capacity. read that before blaming the code.
15. **a dispatched scheduled or full-suite run starves everything.** one held 16 runners (fuzz, property tests, release builds, mutants) while two merge groups and main waited. never dispatch one on a branch; on main, only after the groups have runners.
16. **a deploy job that logs a secret as empty isn't fixed by a rerun.** a fresh main run failed the same way after the secret was set three times; the cause was where the secret lived (the job's environment) and whether the reusable workflow was passed it. check those before rerunning again.
