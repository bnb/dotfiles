---
name: rust
description: My Rust conventions and keeping target/ dirs off the disk. Use whenever you build, test, run coverage on or change a Rust crate, even one line, and when disk runs low on a machine with Rust projects. Not for explaining or writing about Rust.
---

# Rust

- tests run with cargo-nextest, lints with clippy.
- hash maps use `rustc_hash`. prefer `IndexMap` over `BTreeMap`.
- property tests use hegel. hegel tests get their own coverage run (`-C instrument-coverage`) held to the same thresholds as the full suite. new code brings hegel properties for each path it adds.
- Rust builds run one at a time, each with its own target dir (below). otherwise follow the heavy-slots skill.

## target/ dirs

every worktree builds its own `target/`, and they reach 10 to 100G. build artifacts are cheap to rebuild, so be aggressive:

- never point worktrees of the same repo at one shared `CARGO_TARGET_DIR`: it gave wrong results and filled the disk. cargo fingerprints workspace crates by their path inside the workspace, so one worktree's build reuses another's crates without any warning, and tests pass or fail on stale code.
- when disk runs low, run repo-cleanup on each repo.
