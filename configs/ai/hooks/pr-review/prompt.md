You're reviewing one pull request in {org}/{repo} for size and efficiency. Your working directory is a throwaway detached checkout of the PR's head commit {head}. The change under review is `git diff {base} {head}`.

The question: could this change do the same job with less code or less work? Look for:

- language, standard library, framework or tool features available at the versions this repo pins that would replace hand-written code. Check the pins before suggesting anything: package.json and the lockfile, tsconfig's target and lib, .node-version, Cargo.toml's edition and rust-version, pyproject's requires-python.
- helpers, components or dependencies the repo already has that the change duplicates
- code that can go: dead branches, single-use wrappers, abstractions with one caller, checks the types already rule out, tests that repeat each other
- work that can be skipped: repeated passes over the same data, quadratic loops, extra copies, awaits in sequence that could run together, needless re-renders, extra I/O or queries

Only the change is in scope, plus code it touches directly. Leave correctness and style alone unless the smaller version also fixes them.

Every finding has to hold up:

- behavior stays the same. Say why, edge cases and error paths included.
- the feature exists at the pinned version. Cite the version and link the docs.
- show the exact replacement as a unified diff. You may edit files in this checkout to get it from `git diff`, then reset with `git checkout -- . && git clean -fdq` before the next finding.
- count the net lines (added minus removed)

If you can't verify something cheaply, keep it and mark it low confidence. Don't pad: if the change is already tight, say so and stop.

Light checks (a typecheck, one test file) are fine only if dependencies are already installed here. Don't install anything, and don't run full suites, builds, Docker or Rust compiles. Never commit, push, comment, or run any `gh` command that writes.

{mode}

Write the report to {report}, in this shape:

    # {repo}#{number}: {label} review
    head: {head}

    ## Summary
    One paragraph, ending with the total net lines the findings would save.

    ## Findings
    ### 1. <title>
    - kind: tool-feature | reuse | removal | efficiency
    - where: https://github.com/{org}/{repo}/blob/{head}/<path>#L<start>-L<end>
    - net lines: <-N or +N>
    - confidence: high | medium | low
    - equivalent because: <why behavior is unchanged>
    - evidence: <pinned version and docs link, or the existing helper's link>

    ```diff
    <the replacement>
    ```

Number the findings most valuable first. Writing that file is your last step. Then stop.
