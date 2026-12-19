# repo config

one JSON file per repo in `repos/`. `scripts/src/types.ts` (`RepoConfig`) is the source of truth for the shape; this file says what each key is for. paths may start with `~/`, and relative paths resolve from the config file's folder.

| key | what it is |
|---|---|
| `name`, `repo`, `clone`, `base` | a short name, `owner/repo`, a local clone the pipeline fetches into (it never edits the checkout), and the branch PRs land on |
| `ciWorkflow` | the required CI workflow's file name (merge-coordinator rule 4) |
| `stateDir` | where the ledger, `seen.json`, heartbeat, outcomes and proposals live |
| `ownLogins` | logins that count as ours. any other non-bot author is an external contributor and goes ahead of ours |
| `releasePattern` | a regex over PR title and head branch. matches are never queued |
| `systemPattern` | a regex over PR titles for PRs that change how the system runs (CI gates, advisories, rulesets). they go ahead of everything but my "merge #N" |
| `capacity` | `wipCap` and `wipCapSlow` streams, `heavySlots`, `diskFloorGiB` and the `diskPath` to measure |
| `actions` | the Actions pool: `concurrentJobs`, `jobsPerFullRun`, `fullRunsPerHour`, measured as ci-coordinator says |
| `backlog` | the ranked source. `kind` is `jsonl`; `where` filters (each key must equal one listed value), `rankBy` sorts (a `order` list ranks string values; missing values go last), `briefFields` go into the builder brief, and `picks` (`dir`, `heading`) names a folder of reviews: the newest one's numbered list under `## <heading>` ranks first |
| `ci.workflowPath` | the workflow whose `dorny/paths-filter` steps define what a change runs |
| `ci.jobCost` | jobs each filter starts. measure from `actions/runs/<id>/jobs`; unlisted filters cost `defaultCost` |
| `ci.classOf` | the failure class a filter's jobs usually fail as, for the forecast's "known risks" |
| `risk` | weights: per conflicting file, per file with hunks within 3 lines of main's, per file both touched, per hot file, and per changed line; `hotFiles` globs |
| `preflight` | checks, each with an `id`, a `class`, an optional `when` (`globs`, `stacked`, `merged`, `range`) and a `source`. kinds: `trailer-last-paragraph` (`trailers`), `paired-change` (`require`), `run` (`command`, `stdin`, `expectClean`, `heavy`), `fixes-open-children` (`pattern`, one capture group for the issue id), `merge-ref-ready`, `note` (`text`) |
| `briefs` | the builder, pipeline and PR-fix (`fix`) brief templates. `{{field}}` takes any config key, `skillDir`, `configPath`, and for a builder `id`, `title` and the `briefFields` |
| `lessonsPath` | the lessons file `learn` numbers its draft lessons after |
| `setup` | optional extra setup a fresh worktree needs after installing deps, printed in builder and fix briefs |
| `rly` | optional. `wait` is rly-wait.sh, which `poll` calls to wake on webhook events (it falls back to interval reads while the mirror is unhealthy); `latency` is the JSONL file that gets a line per change `poll` sees. without it, `poll` reads every `--interval` seconds |
| `skipLocal` | optional map of local branch to why (its plan row state and a one-line reason); the pass never lists or pushes these |

## adding a repo

1. copy `repos/localnetwork.json`, change the identity keys, and point `backlog` at the repo's plan.
2. set `ci.jobCost` from one full run's job list, and `ci.classOf` from what has failed there.
3. start with the checks its lessons name; `learn` proposes the rest as failures repeat.
4. run `dryrun` and read every row before letting an agent act on it.

a repo with another backlog source (Linear, GitHub issues) gets a new `kind` in `scripts/src/backlog.ts`.
