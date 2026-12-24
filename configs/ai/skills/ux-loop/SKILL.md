---
name: ux-loop
description: Running persona UX rounds on a CLI or TUI with the ux-round workflow, and the launch gate they feed. Use when a UX rescore or gate round is due (a merged PR fixes a UX gate issue, the weekly full round), when I ask how UX scoring is going or where the gate stands, when setting up a UX loop for a new project, or when changing a project's personas, clusters, sandbox or gate rules.
---

# ux loop

a round has testers act as personas and do a project's real tasks on a real build, in a sandbox, on every surface (CLI and TUI). each tester rates each surface out of 100. a verifier re-runs every finding, and a synthesis groups what's real into PR-sized fix concerns. the fixes go through the project's tracker, and the next round measures them. the method lives here and in the [ux-round workflow](../../workflows/ux-round.js). what's specific to a project lives in its config.

## a project's config

one `config.json` per project, in MARVIN's content folder next to its task list and rounds (locallibrary's is `~/marvin-personal/content/research/locallibrary-ux/config.json`). paths in it are absolute or relative to its folder. in prompts, `{round}`, `{bin}`, `{repo}`, `{sandbox}` and `{out}` get filled in.

| key | what it holds |
|---|---|
| `product`, `user_docs` | one line testers read about the product, and the docs a user would find (relative to the repo) |
| `tasks_file`, `task_goal_column` | the task list, and the one column testers may read |
| `task_map` | the file mapping each task to its tracker issues, used to pick tasks for a targeted round |
| `surfaces` | each surface and how a tester drives it |
| `personas`, `clusters` | who tests, and which tasks each cluster gets (`key`, `persona`, `tasks`) |
| `mistakes` | the deliberate mistakes testers make, to judge recovery |
| `build`, `health` | how to build the binary under test, and when not to run (for the caller; the workflow does neither) |
| `sandbox` | `root`, the `build` steps for the golden sandbox, an optional `fresh` one for first-run tasks, and the `safety` rules every tester gets |
| `gate` | `threshold`, `rounds_in_a_row`, the finding severities that fail a round (`block_on`), and per surface the tasks that are `na` or whose hand-off counts as a route (`handoff_counts`) |
| `synthesis` | how to match concerns to issues, the issue index, and the PR size |
| `output`, `tracker`, `after` | where rounds go, where results get filed, and the project's follow-ups |

## tasks and clusters

the task list is a table with one row per thing a user wants to do: an id, a goal in the user's words, then routes per surface, status and issues. testers read only the goal column, since the routes would tell them the answer. a cluster is a few related tasks with one persona, sized so one tester finishes in one sitting. keep a task's persona the same from round to round, or ratings stop comparing. only tasks for features that are live at launch go in clusters: a feature behind an off flag joins its cluster from the next full round after the flag turns on.

## running a round

1. **check health** against the config's `health` line. skip the round if one is already running, and start it once that one finishes.
2. **build** the commit to test with the config's `build` steps.
3. **pick the round key.** a full round takes the next number after the last one. a targeted round is `t<YYYYMMDD>-<issue>`, like `t20261225-loc1750`.
4. **run the workflow.** `at` is the current time in ISO form.
   - full (the gate check): `Workflow({name: "ux-round", args: {config: "<config.json>", round: 4, bin: "<binary>", repo: "<checkout of that commit>", at: "<iso>"}})`
   - targeted: the same, with `round: "t20261225-loc1750"` and `issues: ["LOC-1750"]` (or `tasks: [...]` to name tasks directly). it runs only the tasks those issues cover, each with its cluster's persona.
   - `previous` defaults to every earlier round's synthesis. pass it to compare against fewer.
   - if `ux-round` isn't found by name (a session started before `~/.claude/workflows` existed), pass `scriptPath` with the script's path instead of `name`.
5. **wait for the notification.** a full round runs one tester and one verifier per cluster and takes hours. don't poll it.

a full round runs every cluster in the config, whatever any tracker page or picks list says.

## scoring

testers rate each surface out of 100, as the persona, over their tasks: 90+ means they did every task without help or a dead end and would trust it for real, 50 means they got there with real struggle, and under 30 means they gave up. the rules below keep rounds comparable, so change them only in the config, and only when I've decided:

- a task with no route on a surface is a fail there, and so is a hand-off (the surface shows a command to run somewhere else), unless the config's `handoff_counts` lists it.
- a task the config lists as `na` on a surface is left out of that surface's rating.
- a surface passes at `threshold` or more with no failed or no-route task. the workflow checks this itself, so a high rating over a missing route still fails.
- the gate passes when every cluster passes on every surface for `rounds_in_a_row` full rounds in a row. a cluster with no result fails the round, and so does any finding the verifier reproduced at a `block_on` severity (blocker or major for localnetwork), however high the ratings are. results.json lists those under `gate.open`. targeted rounds never count toward it.

## where results go

each round writes to its own folder, `round-<key>/` under the config's `output.root`:

- `<cluster>.md` and `<cluster>-shots/`: each tester's report and screenshots
- `synthesis.md`: the gate (full rounds), ratings, a per-task table, concerns in rank order, and dropped findings
- `results.json`: the ratings, per-task results and gate state, for checks and charts. `/start` reads the newest full round's.

## after a round

1. **file the concerns** with the tracker skill the config names (`linear` for localnetwork), following its rules on what's public: one issue per new concern, or a comment with this round's evidence on the issue a concern extends. add each new issue to the task map.
2. **record it**: the per-task results into the tracker db the config names, the task list's statuses from the per-task table, and for a targeted round, `last_targeted` in the state file.
3. **do the config's `after` steps.**
4. **report.** a full round reports the gate: clusters at the threshold, the three lowest on each surface, and whether this round and the one before both passed. a targeted round reports only changes: tasks that reached the threshold, regressions and new concerns.

## what starts a round

- **targeted:** a merged PR that fixes an issue in the project's task map. for localnetwork the hourly PR census reports "UX rescore due: #N (LOC-x)", and MARVIN starts the round. the census itself stays read-only.
- **full:** the weekly cron, plus any time I ask for a gate check.

## a new project

write its task list first (the table above), then a config with personas, clusters, a sandbox recipe that never touches real data, and the gate rules I've picked. run one full round and read every tester's report before trusting the numbers: round 1 usually turns up harness problems (a wrapper leaking past the sandbox, fixtures missing what tasks need) that belong in the sandbox steps, not in the product's concerns.
