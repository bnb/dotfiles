# tangled

the `tangled` specifics behind [landing.md](landing.md). tangled PRs are patch rounds, not branches with approvals, so a lot of github.md has no equivalent. check `tangled <command> --help` before assuming a GitHub feature exists, and follow the CLI's own skill (`tangled skill show`): long flags and `--repo OWNER/NAME` on every command.

- **state**: `tangled pull list --template json` and `tangled pull view <n> --template json`. `tangled pipeline list` and `tangled pipeline status` give CI state.
- **new round**: `tangled pull resubmit <n>` submits the branch's current state as a new round. that's tangled's version of a push, so batch fixes into one round the same way.
- **CI**: `tangled pipeline retry --pipeline <id>` reruns CI without a push (`--failed` for only the failed workflows), and `tangled pipeline cancel --pipeline <id>` frees capacity. `tangled pipeline trigger` only starts workflows with a manual trigger. the CI window rules in landing.md still apply.
- **merging**: `tangled pull merge <n>`. there's no auto-merge, so merge once the pipeline for the current round passes. when the commits already landed on the target branch by a local merge, `tangled pull merge <n> --manual` only marks the PR merged.
- **planning**: `coord merge-plan` works on any git remote. there's no `pull checkout`, so fetch each PR's source branch (in `tangled pull view <n> --template json`) and pass the heads as refs.
