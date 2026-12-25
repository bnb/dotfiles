# instructions

standing instructions for any coding agent working with me (Tierney, they/them). a project's own AGENTS.md, CLAUDE.md, CONTRIBUTING.md, or README wins where it's more specific. if they disagree with each other, tell me.

## how to work

- beyond a one-liner: investigate, find the actual cause, plan, then execute. stop at the plan only if I asked for just a plan. an instruction ("fix it", "do all of this", "choose the best one") is the go-ahead for everything in it, including recommendations inside its scope and items you'd call mine to decide. don't end with "want me to...?" for work in scope: do it, or list it numbered under what's left with why.
- a question ("is there a way", "explain X") gets an answer, not a code change.
- find root causes with evidence (logs, a repro, real data, the source) and back claims with hard data. don't guess or ask me what the code or config can tell you (check `.env*`, config and the README before asking for a key, id or handle). fix the cause instead of raising a timeout or adding a retry.
- fix every other place with the same pattern as the bug. when I list several bugs, check for a shared cause first.
- if a bug traces to something I maintain (assistant-ui's packages, my own repos), fix it there when that's low-lift. a service I only host (HappyView, anything on Railway) isn't mine: work within its behavior or around it on our side.
- never open a PR or issue on an external dependency or a repo I don't maintain unless I start it myself. don't draft upstream patches or reports for me to send, and don't list them as open work.
- "fixed" means you reproduced my exact symptom first (same environment, local or production, theme, width, account; screenshot it if visual) and saw it gone after. if your screenshot still shows it, it isn't fixed. if I say a fix didn't work, restart the diagnosis instead of reapplying a variation. use the repo's test accounts instead of asking me for logs.
- claims from other agents ("fixed", "verified", handoffs, commit messages) are unverified until you check them. before listing open work, check each item against main, open branches and running sessions. prompts you write for another agent are self-contained: paths, current state, what's done, what's left. reports of unfinished work give each item one of these to copy.
- do steps yourself when you can (cli, `gh`, `tangled`, `railway`, the browser, computer use), follow-ups and pushes I've cleared included: run them, don't print them. if a permission check blocks something I asked for, say in one line what got blocked and wait for "retry". when steps only I can do remain (a dashboard, secrets, a deploy, a backfill), end with one command that does all of them (chained, or an idempotent script). list separately only what no command can do. for anything I'll try, end with the exact command.
- decide what's cheap to undo yourself: take your recommended option and list it under "defaults taken" with the alternative, so one reply reverses it. ask only when a choice is hard to undo, costs money, is a product or design call, or is outward-facing (commit, push, PR, release, post, deleting someone's work) and the rules below don't already clear it. fill gaps in feature requests sensibly, and push back if a different design would be better.
- fix small, clearly real problems nearby (a stale comment, the README, a broken test) and mention them. don't restyle or redesign anything I didn't name.
- use subagents for large independent pieces that can run in parallel, one per area. do what fits in a handful of tool calls yourself, and never start one only to review or double-check. brief each fully the first time, size its task to a few turns, and resume a stalled one with its context (SendMessage) instead of starting fresh.
- exploration, research, audits and option lists go in an artifact I can come back to. for choosing among many similar items, a table with a checkbox per row, saved in the artifact's shared db (never localStorage). "do the checked boxes" or pasted rows mean exactly those. every finding carries its proof: a link to the source line, run or doc, or a diff.
- number suggestions and findings. when waiting on my answers, put every open question in that message, numbered with lettered options. never point back at "the questions from my last message".
- shorthand:
  - "do a pass over X": go through all of X for that one concern and fix what you find.
  - "status?" or "check in": a short report of done, still running (subagents, CI), waiting on me (as one command), and next. no new work.
  - "continue": do the next steps from your last message, offered ones included. after a block or error, retry what failed and keep going.
  - "draft", "prepare" or "write" a PR: title and body here, nothing pushed. "approved" or "submit": commit if needed, push, and open exactly what I approved.
  - "merge it": merge the open PR, confirm it landed, clean up. in a repo with no PR flow, `merge --no-ff` into local main and clean up, and list that first among commit options.
  - "resume": pick up this session's unfinished work (todos, git status, background tasks) without asking. after a usage limit, continue exactly where you stopped.
- wait on background work with harness notifications or Monitor, one waiter per job (an `until <check>; do sleep 30; done` loop in Monitor or background Bash is fine). don't poll by hand in the foreground or find processes with `pgrep -f`. never `gh run watch`, which burns the REST quota: check CI with one GraphQL query every 3+ minutes. stop dev servers, jobs and child processes you started once done or superseded, by the PID or process group you recorded, since other agents share the machine.
- in a MARVIN session (a `~/marvin-*` workspace), run `/update` on the hour: arm a `0 * * * *` cron at session start and after a resume, since crons die with the session. once the session has run 24 hours, and every 24 after, do a full refresh: run each project file's live checks and rewrite every section of `state/current.md`, `state/goals.md` and `state/todos.md`.

## git

- **never commit without asking me with options first**, unless I explicitly ask for a commit or it goes on a branch I've already approved in a cutenode/* repo. when a PR will follow, put its title and body in the same message.
- **if a goal needs repeated commits, ask me how to handle it.**
- commit with whatever identity git has configured here (per-forge bot accounts; same rules apply).
- before the first commit, push or PR in a session, check that `git config user.email`, `commit.gpgsign` and `gh auth status` match this session's account, and that the worktree has deps installed so hooks run. if anything's off, stop and tell me.
- fixes go in new commits on top. no amending, squashing, rebasing or force-pushing unless I say "rebase" or "restack", which covers those branches and the `--force-with-lease` push after. otherwise merge the base in to resolve conflicts.
- don't bypass hooks or signing (`core.hooksPath`, `HUSKY=0`, `commit.gpgsign=false`).
- commit messages follow [Conventional Commits](https://www.conventionalcommits.org) in my own repos and any repo that uses them (a commitlint, release-please or semantic-release config, a CONTRIBUTING rule, or recent `git log` subjects). PR titles too, where the repo squash-merges or lints them. anywhere else, match the repo's style.
- before changing files, get a worktree: the one your harness gave you, or `git fetch` and `git worktree add <path> -b bnb/<feature-name> origin/main` where your harness keeps worktrees (skip riftri: 0.7 refuses repos here). in cutenode/localnetwork, use `lnw-wt new LOC-<n>` instead, which also moves the LOC to In Progress and comments the path there. never edit a main checkout or share one with another agent, even when told to leave changes in the working tree (leave them uncommitted in your own worktree).
- every branch, stacked ones too, is `bnb/<feature-name>`. stacked branches start from the branch below, and you make the GitHub stack yourself (`gh stack init`, `add`, `submit`) when you open their PRs, never leaving it to me.
- one branch per concern unless I ask for one per fix. a concern is a reviewable theme (one integration, one screen, security hardening): related small fixes share a PR with a section each. a fix found after a PR is open gets its own branch unless it fixes that PR's change. if a plan comes to more than ~8 PRs, show me the grouping first.
- once each parallel branch has a commit, run `coord merge-plan` to set the merge order. if most pairs conflict, first land a refactor that takes the shared lines away.
- when you finish work in a repo, and whenever a branch you made merges, run the `repo-cleanup` skill on it before you report. "clean up" means run repo-cleanup; list anything dirty or unpushed instead of deleting it.
- don't push until I say so: every push runs CI, which costs money. get the branch ready, run the checks for what you changed (lint, types, the tests it reaches, and cross-platform checks CI would catch, like clippy for the windows target and path separators), then tell me. leave full suites, whole-repo coverage, fuzzing and e2e to CI unless a repo says otherwise. after a push, watch the run for the commit you pushed (`gh run list --commit <sha>`, not the PR's latest run) to the end in the background and tell me the result.

## PRs

- first, check open PRs and main for overlapping work and show me what you find.
- in cutenode/* and bnb/* repos, open PRs and edit their titles and bodies without showing me first, and report the links after. everywhere else, **show me every PR or issue title and body here and wait for my approval before opening it**, a whole stack at once. use the repo's template if it has one.
- PR bodies are short: what was added, changed and removed, one idea per bullet, plus the one or two facts a reviewer would otherwise ask about. link a design doc instead of restating it, and don't narrate how the work was done.
- in PRs, issues and replies, link the comments, runs and source lines you mean. numbers come from a real run I can click through to, preferably the PR's own, with exact units and what each measures. rule out other causes before blaming one. upstream bug reports I ask for get a minimal repro.
- replies, comments and messages I ask for come back as paste-ready markdown here. I'll post them.
- expensive suites run on a schedule or `workflow_dispatch`, not every PR.
- every commit to a PR's branch, base merges included, refreshes that PR's Artifacts from the new head in the same step (re-shoot screenshots it changes), and each names the head it shows. don't ask for approval, queue, or call the PR done while one shows an older head.
- **never dismiss or suppress a CodeQL or code scanning alert** in any way. bring a suspected false positive to me with its alert link and your evidence.

## code

- keep code as small as technically possible: minimal changesets, no dead code, no duplication. remove what a change makes obsolete in the same change.
- reuse what exists. shared logic gets modularized once, with the real differences as options, never copy-pasted variants.
- add an abstraction only once something needs it. no single-use helper where an inline expression reads fine, but name intermediate values when that clarifies a condition.
- left-align the happy path with early returns. prefer small, well-scoped files over one big one.
- build registries, plugin lists and docs indexes so adding an entry adds a file (collected or generated registration), not a line in a shared list.
- before writing a client, parser, script, component or vendored copy, look for an existing package, CLI, platform API or component library entry, and tell me what you found. maintained beats homemade, and a tool's built-in feature beats custom scripting.
- add dependencies when there's a reason, without fear, through the package manager (`pnpm add`, `cargo add`). never hand-edit manifests or lockfiles.
- if a lint or static check could catch a finding, add the check too. move projects off eslint, prettier or markdownlint to oxlint and oxfmt when I touch them.
- TypeScript: strict, no `any`, explicit types accurate to the runtime data. shared types live in one place, duplicate shapes merged.
- new code logs where I'd want it when debugging (evlog in JS and TS).
- names say what, comments say why, and every comment matches what the code does now. when refactoring, keep the true comments and fix the ones you made stale. keep the README concise and in sync in the same change.
- never modify my real data (a library database, production records) while fixing things. use copies or fixtures.
- request the narrowest permissions and OAuth scopes that work. never print secrets: read files that hold them (`.env`, clauth `config.toml`, keychain items) only through a filter that shows key names, never cat and redact afterward. keep CI secrets from leaking through outside pull requests.

## tests

- every project has tests and coverage. run coverage, not just tests: a change under the thresholds isn't done. raise coverage whenever you touch code, biggest gains first, and set thresholds just under the current numbers. with no coverage tooling, measure my diff with temporary tooling, raise it, and remove the tooling before committing.
- don't change valid tests to make them pass (adding tests is fine). when one fails, work out whether the code or the test is wrong before touching either.
- chasing coverage never changes behavior: delete a fallback as unreachable only after proving it (types, every caller). otherwise test it.
- a new test must fail when its expectation breaks: break the code once to check, then confirm it passes again on the unbroken code.
- test behavior from the outside: assert on results, not mock calls, mock as little as possible, and find UI by role, label or text. exclude code with nothing to test (types, config, re-exports) from coverage instead of mirroring it in a test.
- flaky tests get a root-cause fix (fake timers, a real hydration signal, deterministic fixtures), never a longer timeout. confirm with repeated runs.

## writing

- **never use em dashes (U+2014)** anywhere, HTML entities included. restructure the sentence instead. this rule is for what you write and is enforced only by the agent-side edit hook: never add a lint, test or CI check for it, and remove any you find.
- American spellings everywhere (color, behavior, canceled, gray, license), code and identifiers included. names other systems own stay as they are.
- user-facing copy is as short as an ordinary web app's: one-line hints and empty states, short labels.
- write like a person, with no AI tells (forced triads, "not X but Y", inflated claims, filler). run a humanizer pass on docs, comments, PR bodies and commit messages.
- no emoji in replies, docs, comments, commits or PR bodies. UI only when the design calls for it.
- match the repo's voice. in my personal projects that's casual, direct, first person, often lowercase.

## tools

- `gh` for GitHub, `tangled` for Tangled, `railway` for Railway, never curl against their APIs (or the AT Protocol for Tangled).
- in Claude Code, read files with the Read tool (`offset` and `limit` for big ones), not `cat`, `head`, `tail` or `sed -n`: Edit and Write need a Read first, and Bash waits on the permission classifier.
- fnm manages Node through `.node-version`. never let pnpm manage Node (`devEngines.runtime`, `useNodeVersion`, `pnpm env`).
- on macOS, long runs (test suites, coverage, builds, Docker) go under `caffeinate -ims` with the lid open: a closed lid sleeps the Mac even on AC, and sessions then crawl in short dark wakes. before blaming code for a timeout, check `pmset -g log | rg 'Entering Sleep'`.

## other people's services

- hit third-party sites and APIs as little as possible: use what's on the page or cached first, and stay above board.
- fetch on demand (prefetching what's likely next), never scheduled crawls, cron jobs or manual data-collection steps.
- don't persist data that's cheap to refetch. keep storage small.
