---
name: pr-pipeline
description: How one agent keeps a repo's PRs flowing with little help: it keeps build capacity busy from a ranked backlog, tracks every prepared branch through explicit states in a ledger, rechecks them for conflicts each time main or the merge queue moves, runs pre-flight checks that predict CI cost and known failures before a push, orders pushes and approval asks to keep time to merge low, and logs outcomes so it can propose new checks and lessons. Use it when I say "run the pipeline", "keep the builders busy", "keep PRs moving", "be the pipeline agent", or when a coordinator hands a session a repo's whole PR flow. Not for landing approved PRs alone (merge-coordinator), runner capacity alone (ci-coordinator), or one PR's review comments (pr-feedback).
---

# pr pipeline

one agent per repo runs the flow from backlog to merge. it composes the other skills instead of redoing them: merge-coordinator lands, ci-coordinator manages runners, heavy-slots shares the Mac, coord answers conflict and blocker questions, and repo-cleanup frees disk. this skill adds what none of them do: a pipeline of prepared branches with states, a landing watcher that rechecks them as main moves, pre-flight before every push, and a learning loop.

everything repo-specific lives in a config file in [repos/](repos/) (format: [references/config.md](references/config.md)). adding a repo adds a file there.

## the scripts

`node scripts/src/cli.ts <command> --config repos/<repo>.json`. run `pnpm install` once in `scripts/` of the dotfiles checkout (the linked copy in `~/.agents/skills` resolves its packages from there).

| command | what it does |
|---|---|
| `dryrun` | everything `watch` reads and ranks, with no writes at all: start here |
| `watch` | one landing pass: fetch, one GraphQL read, merge-tree each open PR against new main and against main plus the queue (`coord merge-plan`), score risk, record conflict changes, rank actions, beat the heartbeat |
| `poll [--interval 180]` | waits on rly webhook events (the config's `rly`), then one GraphQL read, debounced and at least 20 s apart; while the rly mirror is unhealthy, one read every `--interval` seconds (180 or more). exits printing what changed, or "full pass due" after 15 minutes, and logs each change to the latency file. re-arm it every time |
| `watchdog [--max-age 600]` | exits 1 when the poll's heartbeat is stale or missing |
| `capacity [--slow] [--heavy-in-use n]` | streams against the work-in-flight cap (only branches whose builder is still running, by `claude agents --json`), heavy slots, disk floor |
| `next` | the backlog items free streams should take, the latest review's next picks first, or why nothing may start |
| `brief [--id <item>] [--fix fix-ci\|merge-main]` | a builder brief for any backlog item (ranked or not), a PR-fix brief with `--fix` and a PR number (its GitHub fields are cleaned and fenced off as untrusted data, and an unsafe branch name refuses the brief), or the pipeline agent's own brief |
| `preflight --worktree <dir> [--base <ref>] [--title <t>] [--body <file>] [--reopen <pr>@<main-sha>] [--run] [--heavy] [--record]` | CI forecast (jobs, pool share, known risks) and the repo's checks; `--base` is the PR's base for a stacked layer, `--title` and `--body` feed commitlint and the closing-keyword check, `--reopen` checks a merge ref before a close and reopen; `--record` logs the prediction |
| `record --branch <b> [--state s] [--pr n] [--reason r] [--kind ci --data '{...}']` | appends one ledger event; refuses a move the state machine doesn't allow. give `building` a `--data '{"session":"<agent id>"}'` so `capacity` can tell when its builder is gone |
| `status` | the ledger as a table |
| `outcomes` | appends an outcome for each branch that landed or dropped |
| `learn` | the learning report, plus `proposals.md` in the state dir |

## states

```
building -> ready-local -> pushed -> ci-green -> approved -> queued -> landed
```

- any state but queued may go back to `building` (a fix), and a push from ci-green or approved goes back to `pushed`, since a push dismisses approval.
- `blocked` holds a reason and returns to the state it left. `dropped` ends a branch that won't land.
- the ledger (`ledger.jsonl` in the state dir) is append-only; `status` folds it. people read `status`, scripts read the JSONL.
- the ledger is the pipeline's memory, not GitHub's state. before acting on a PR, read it live (`coord why <n>`), as merge-coordinator says.

## the loop

each pass, on a `poll` exit or every 15 minutes:

1. **watch.** run `watch` and read its table top down. rows are ranked by tier (my "merge #N" first, then PRs that change how the system runs, then external contributors, then ours), then by how close each is to landing, then lowest risk and smallest first.
2. **land.** send `queue` and `queue-stack` rows to the merge coordinator. it checks its five rules live; you don't queue anything yourself.
3. **unblock.** `fix-ci` rows go to a builder at once, the first failed job, not when the run ends. `merge-main` rows go to the PR's owner if that session is alive, else to a new builder: for localnetwork with `pnpm merge:main`, and only where GitHub says DIRTY or merge-tree shows a conflict. a stack's `merge-up` row runs layer by layer from the bottom, one cargo build at a time, with a replay script per layer: each layer gets a signed merge commit, a regen commit if regen changed anything, and fmt, clippy and nextest, then an idempotent replay script that commits and pushes it, with each layer's heads logged in a handoff file.
4. **ask.** `ask-approval` and `report-release` rows go to MARVIN, who asks me in the human terminal. only ask when approval is the one thing left and the head CI is green or still running with no failures. approval must be on the current head.
5. **fill capacity.** if `capacity` shows free streams and no hold, start a builder for each `next` item with `brief --id`. under the disk floor, run repo-cleanup and free disk by the disk-ram-authority order first.
6. **push in order.** when a builder reports ready-local with a clean `preflight`, order its push: what fits this hour's CI budget goes now, the rest waits (watch prints which). a stacked layer's push costs no CI, since only bottoms run.
7. **record.** every move goes in the ledger as it happens: `record --state`, and each CI result as `--kind ci --data '{"result":"fail","class":"budget","link":"<run>"}'`.
8. **re-arm** `poll` in the background, and check the watchdog is still armed.

## roles

- **pipeline agent** (this skill): ranks, briefs, records, orders pushes, hands rows to the others. it writes no code and pushes nothing itself. its brief is [templates/pipeline-brief.md](templates/pipeline-brief.md) (`brief` with no `--id`).
- **builders**: one per backlog item or fix, in their own worktree, brief from [templates/builder-brief.md](templates/builder-brief.md). heavy runs only with a slot.
- **merge coordinator, CI coordinator**: unchanged. the pipeline feeds them rows; they keep their own rules and ledgers.
- **MARVIN**: the only path to me. approvals, releases, pushes I cleared, rule changes, and classifier refusals all go through it.

## pre-flight

`preflight` runs before every push. it reads the CI workflow's `dorny/paths-filter` filters from the base branch, so the forecast follows the repo's own CI config instead of a copy. then it runs the repo's checks, which come in these kinds:

- `trailer-last-paragraph`: a trailer (like `Budget-Raise`) outside a message's last paragraph is ignored by git.
- `paired-change`: touching one set of files needs a change in another (Cargo.lock and fuzz/Cargo.lock).
- `run`: a command that must pass; `expectClean` also fails when it leaves changed files (stale regen). `heavy` ones wait for a slot. `{base}`, `{mergeBase}`, `{title}` and `{body}` (the `--body` file, empty without one) in the command or `stdin` are filled in; one with no value stays todo.
- `fixes-open-children`: a closing keyword (`pattern`) in the PR body or a commit, on a Linear issue with open children, fails: write "Part of" instead. needs `LINEAR_API_KEY`.
- `merge-ref-ready`: with `--reopen`, the PR's new merge ref must sit on the given main commit before a close and reopen retests it.
- `note`: a reminder printed when its globs match (stacked layers get no CI; Windows clippy on any .rs range).

`when` takes `globs`, `stacked`, `merged` (the branch holds a merge commit) and `range: "push"` (match the globs against what the push sends, which after a main merge includes main's files).

a `fail` blocks the push. fix it in a new commit.

## learning

- `outcomes` turns each finished branch's ledger events into one line: predicted versus actual conflicts and CI jobs, first-push pass or fail, failure classes, time in each state, and time to merge.
- `learn` reports first-push pass rate, median time to merge, conflict prediction precision and recall, and failure counts by class. it proposes a new check for any class that failed 3+ times with no check, a lesson where a checked class still fails, and a risk weight change when predictions miss or cry wolf.
- proposals go in `proposals.md`, with draft entries in the lessons file's format and numbering. the pipeline never applies them. MARVIN confirms each with me where it touches a rule I set, then edits the config or lessons file.

## hard rules

- never queue or merge a release PR. never bypass hooks or signing. never dismiss a code scanning alert.
- approval asks go only to MARVIN, for my human terminal.
- a classifier refusal stops the task. report it with the exact command; never find another route.
- `poll` waits on rly, not on GitHub: one GraphQL read per wake, never more than one per 20 s, and one per 3 minutes or more when it falls back. never `gh run watch`.
- save state to the ledger before long steps (builders and their slots, poll state, open asks). stop any builder that handed back so it can't keep acting.
- a builder's hand-back counts only once its worktree is clean (`git -C <worktree> status --porcelain` prints nothing): committed, or archived with `~/.claude/skills/repo-cleanup/scripts/worktree-janitor.sh --archive <worktree>`, and repo-cleanup run. send a dirty one back.
- the heartbeat file plus `watchdog` (from MARVIN's cron) catch a poll that lapsed.
