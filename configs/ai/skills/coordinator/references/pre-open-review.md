# pre-open review

mega-PRs ended on 2026-12-02 (PRs are about 1k changed lines in one area now), but stacks and PRs that close several issues still miss branches of the ask and repeat old failures. two rules guard against both: a lessons file every builder reads, and a grill review before anything opens.

## lessons

- one lessons file per repo. for Local Network: `~/marvin-personal/content/mega-grill/lessons.md`.
- every failure a PR hits (a CI job, a grill-review gap, a local check, a process slip) goes in the day it's diagnosed: what failed, a link to the run or line, the cause, and the check that catches it next time. ask the builder for the cause and its wording. don't wait for the PR to finish.
- a lesson a script or lint can enforce also becomes that check in the repo (or in `fix-now.sh`), and the lesson says so.
- every builder brief says: read the lessons file before starting and again before `fix-now.sh --check`, list in the report each lesson that applied and how it was checked, and send the coordinator any new failure's cause.
- lessons keep their numbers. add new ones at the end of their section with the next free number, so builders' references stay right.

## grill review before it opens

for a stack, or a PR closing more than one issue.

- run it after the builder stages `fix-now.sh` and before anything is pushed or opened.
- a fresh agent with none of the builder's conclusions: only my original words for the work (the grill decisions files), the issues it closes as filed, the lessons file and the diff. never the builder's status or PR body.
- it loads the grilling skill, builds the design tree of every ask, and answers each branch from the code.
- it writes `.claude/grill-review.md` in the worktree:

  ```
  # grill review: <branch> at <sha>
  ## Solved
  - [x] <issue or decision>: <branch of the ask> (file:line)
  ## Partly solved
  - [ ] <issue or decision>: <what's missing>
  ## Missing
  - [ ] <issue or decision>: <what's missing>
  ## Lessons checked
  - <n>: <how it was checked, or why it doesn't apply>
  ## Questions for Tierney
  1. <question> a. <recommended> b. ...
  ```

- `fix-now.sh --check` refuses while the file is missing or has any `- [ ]` line. a gap gets fixed, or moves into the PR body as out of scope with an issue, before it's ticked.
- outdated issue text found by the review goes to the coordinator, which rewrites the issue before the PR says "Fixes".
- repeat until nothing is missing. questions only I can settle come to me numbered.

## pushes

one push per round of fixes, after every known fix and the local CI checks. a push that waits on my approval gets reported to the coordinator at once. when I've approved a PR's push, the coordinator relays my words and doesn't hold it on me again.
