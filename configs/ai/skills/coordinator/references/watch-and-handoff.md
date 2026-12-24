# waiting and handing off

shared by the coordinator's helper roles (merge-coordinator, ci-coordinator). each role's skill lists what it watches and what its HANDOFF carries on top of this.

## waiting

- never `gh run watch`: it alone used up the bot account's 5,000 REST calls an hour.
- wait on prwatch events (`~/.claude/coordinator/prwatch/README.md`): one Monitor on `tail -n0 -F` over the event files your role names, filtered to `pull_request`, `pull_request_review`, `merge_group`, completed `workflow_run` and `forwarder_restarted`. after an event, read live once and act. `coord why <n>` names a PR's blockers, a stuck or queued head run among them, in one call.
- `forwarder_restarted`, or the Mac waking, means read every watched PR once.
- mergeability has no event, so run `coord why --watch <clone> <pr>...` in the background: when main moves it rechecks each PR's conflicts locally and appends a `conflict` line to that PR's events file only when the state changes.
- `merge_commit_sha` has no event either, so a fallback GraphQL query every 15 minutes covers it and anything an event missed.
- the forwarders belong to the coordinator. never start `gh webhook forward` yourself.
- Monitors end at 30 minutes, so re-arm. never end a turn with nothing armed. if you're about to stop, tell the coordinator why.

## ledger and HANDOFF

- the ledger is `~/.claude/coordinator/<date>-<role>.md`. read it on every resume and write to it as you go.
- when context runs long, write a `## HANDOFF, <time>` section from a live read. besides your role's items, it carries standing decisions (waivers, exceptions, who granted them) and the waiters you ran, which you stop at handoff, with how to re-arm them.
- ask the coordinator for a successor, and tell it and the other helper roles the successor's id.
- the successor reads its skill, then the ledger from the last HANDOFF down.
