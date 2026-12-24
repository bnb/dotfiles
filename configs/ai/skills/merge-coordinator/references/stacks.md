# stacked PRs

a stack is PRs each based on the one below. only a PR whose base is main can be queued, so stacks land bottom-up, and after each landing GitHub retargets the next layer to main. the merge-queue settings (localnetwork's: two entries built at a time, a 120-minute group timeout) make one layer per CI cycle, so a 28-layer stack takes days on its own, which is what groups are for.

## groups of up to five

1. the ci-coordinator runs CI for the group's layers only and holds the rest.
2. each layer's run has to check out its current merge ref and give code scanning a result for it. in localnetwork, ci.yml runs CodeQL on stacked PRs for this reason (specific to that repo; elsewhere check the `scope` step).
3. once the group's runs are going with no failures, one pre-emptive re-approval ask for its heads, marked pending.
4. once the bottom layer (the one based on main) is approved on its head and green, queue it:

       gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge-async -f merge_action=merge_queue -f sha=<full head sha>

   that argument order and nothing else (no `-i`): the allow rule matches this form, and `bypass_rules` and `direct_merge` are denied. only the bottom layer can go in this way. on a layer above it the call fails with "Cannot perform a merge queue merge for a branch with no merge queue" (#1155 and #1149 on 2026-12-16, `~/.claude/coordinator/2026-12-06-merge-coordinator.md`). each upper layer queues the same way once it retargets to main, and its approval may be dismissed then ("The merge-base changed after approval"), so check rule 2 again first. `GET .../merge-async/<uuid>` reports the result. if the permission classifier blocks the call, tell the coordinator; don't work around it. landing a whole stack in one entry with `gh stack merge` is on trial in `~/marvin-personal/content/research/stack-merge/log.md`.
5. the call fails with "Code scanning is still expecting a result from CodeQL" when a layer's `merge_commit_sha` differs from what its run checked out (the job log's "HEAD is now at" line). a reopen rarely fixes that, since GitHub may recompute the ref again after the run starts; a push to the head does, and costs the approval.

## merge refs nest

a stacked layer's merge ref is a merge into the layer below's merge ref, down to main as it was when the run was created. a `--failed` rerun keeps that old main. when main changes something the stack depends on (budget tooling, a shared test), every layer needs a fresh ref, so a rerun can't help and a reopen or push is needed.

## bringing main in

`PUT .../pulls/<n>/update-branch` refuses a PR that has children: 403, "Updating a stacked PR's branch via this endpoint is not supported". so when a group needs main (the one exception I granted to the DIRTY-only rule, for stacked chains whose merge refs predate a CodeQL or tooling change on main): a fixer merges main into the group's bottom layer, propagates it up through the group, pushes once (signed), and sends you the new heads. then CI for those layers, the re-approval ask, then merge-async. a conflict (422) on a layer means stop there and report the files; don't resolve it.

## after each landing

- check the next layer retargeted to main. sometimes GitHub also rebases it and starts CI (then push only if no run appears or the checkout differs from the merge sha). sometimes it retargets without rebasing, and the layer's merge ref still sits on the old chain, so a fixer push is needed.
- release the next group to the ci-coordinator by PR number, and tell the coordinator which layer moved.
