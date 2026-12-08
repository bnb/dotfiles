# coord

a small cli for the coordinator skill. it answers three questions I keep asking when several Claude Code sessions run at once: who's running where, in what order can their branches land, and why isn't this PR landing.

```sh
cargo install --path .   # or: cargo run --release -- <command>
coord census
coord merge-plan --base origin/main '#12=origin/fix-ci' ../wt-feature feature-b
coord why 875 -R cutenode/localnetwork
```

## `coord census`

lists the Claude Code sessions on this machine: live ones, plus stopped ones active within `--since` (default `24h`; takes things like `90m` or `3d`).

it only reads, and from:

- `~/.claude/sessions/*.json`: one per running process (pid, cwd, kind, name, status). a session counts as alive when its pid answers signal 0.
- `~/.claude/jobs/*/state.json`: background jobs, which outlive their process. a job that died while `working` shows up as not alive with that state, which is how stalled ones surface.
- the transcript `<projects-dir>/*/<sessionId>.jsonl`, last 2 MiB only: the last prompt you typed (mid-turn messages included), the last assistant text, and the newest timestamp.
- git in the session's worktree or cwd: branch, dirty file count, commits not on any remote.

`--projects-dir` is repeatable for clauth profiles, which keep transcripts under `~/.clauth/profiles/*/runtime-*/projects`. `--exclude PATH` drops sessions working under a path. `--json` prints every field untruncated, including the transcript and messaging socket paths.

## `coord merge-plan`

plans a landing order for parallel branches without touching a ref, the index, or a worktree. each head is a ref or a worktree directory, optionally labelled as `label=ref` or `label=dir` (a worktree's uncommitted tracked changes get snapshotted with `git stash create`, which writes a commit but no ref). the base defaults to `origin/HEAD`, else `origin/main`.

everything runs through `git merge-tree --write-tree`, so it needs git 2.38 or newer. it reports:

- whether each head merges into the base cleanly, and which files conflict
- every pair of heads that conflicts, and on what
- hot files: paths that conflict in the most pairs, the ones a refactor should take away first
- a simulated chain: each head that merges cleanly onto the tip so far becomes the new tip (as a dangling, unsigned commit nobody references), and each one that doesn't is listed as needing main merged in after the last one that landed

`--order auto` (the default) lands, at each step, the clean head that conflicts with the fewest remaining heads, with ties going to the order you gave. `--order given` keeps your order. conflicts are results, so it exits 0; usage errors and git failures exit 2 with git's message.

## `coord why`

says why a PR isn't landing, by the merge coordinator's rules (`~/.claude/coordinator/prompts/merge-coordinator-2026-11-29.md`). one GraphQL query through `gh api graphql`, so gh keeps the auth. `-R owner/repo` names the repo, else it comes from `--repo-dir`'s origin.

it prints a verdict (merged, closed, queued with its position, ready, or blocked), then each blocker in this order:

- merge state: DIRTY, BEHIND, a draft, mergeability GitHub hasn't worked out yet, or BLOCKED with nothing below to explain it
- approval: none, or the latest one is on an older head than the current one
- required check: each one the base branch's rulesets require that hasn't reported or didn't pass on the head. GitHub counts SKIPPED as passing
- ci: the CI workflow's newest run on the head (`ci.yml`, or a workflow named CI) has to have completed with success, since a skipped gate check passes GitHub. a queued or stuck run blocks even when every check that reported is green
- queue: the merge queue marked it UNMERGEABLE
- base: not the default branch, naming the open PR below it when it's stacked
- merge ref: on the default branch, `merge_commit_sha` was built on an older tip than the branch has now
- conflict: the local check below found conflicting files

then it runs `git merge-tree --write-tree <base tip> <head>` in the local clone (`--repo-dir`, default `.`) and lists the files that conflict. that part is offline: no checkout, no ref written, and when the clone lacks either commit it says so and how to fetch them. `--json` prints all of it for agents.

`coord why --watch <clone> <pr>...` covers the one change GitHub sends no event for. it follows prwatch's `~/.claude/coordinator/prwatch/events/<repo>/branch-main.jsonl` like `tail -F` (`--events-dir` moves it). on start and whenever a line names a main commit it hasn't checked, it fetches main and each PR's `refs/pull/<n>/head` (into `refs/coord/pr/<n>`, without touching FETCH_HEAD), reruns the conflict check, and appends `{"event":"conflict","prs":[n],"state":"conflicting|clean","files":[...]}` to that PR's `pr-<n>.jsonl` only when its state changed since the last one recorded there. it logs one line per check and exits 0 on SIGTERM or SIGINT. nothing in it calls GitHub's API.

## development

```sh
cargo nextest run
cargo clippy --all-targets --locked -- -D warnings
cargo coverage         # every test, with the thresholds in .cargo/config.toml
cargo coverage-hegel   # the hegel properties in tests/props.rs alone, same thresholds
```

the tests build throwaway repos with your global and system git config switched off, so nothing signs or prompts.
