# the worktree janitor

[scripts/worktree-janitor.sh](../scripts/worktree-janitor.sh) covers what this skill keeps: worktrees across every repo under `~/GitHub` and `~/tangled` that nobody came back to. work repos (`~/GitHub/assistant-ui`) are excluded by default (`JANITOR_EXCLUDE`), so it never acts on or reports them. it takes a worktree only when it's unlocked, no process is in it, nothing in it changed for 3 days, and no ledger or handoff in `~/.claude/coordinator` or `~/marvin-*/content` names its path. merged and clean ones go with their branch. the rest get archived to `~/.claude/coordinator/worktree-archive/<date>/` (patch, untracked files, a bundle of unpushed commits, verified), then removed, and their branch stays. the header comment has the details.

- `--dry-run` lists what it would do. the hourly open-PR census runs that first, then the real run. only `--dry-run`, `--clean-generated --dry-run` and `--disk` are on the allow list, so every run that archives or removes asks first.
- `--archive <worktree>` is for a session handing back work it won't finish: archive, verify, then reset and clean, whatever the worktree's age. it refuses locked worktrees, excluded or outside ones, and ones another process is in (the calling session's own shell doesn't count).
- `--clean-generated` only deletes ignored files (keeping `.claude` and `.env*`) in idle worktrees.
- `--disk` prints `page:` lines for the coordinator's heartbeat.

its tests: `zsh <this skill's dir>/scripts/test-worktree-janitor.sh`.
