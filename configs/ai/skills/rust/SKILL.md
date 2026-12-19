---
name: rust
description: My conventions for Rust code (cargo-nextest, clippy, rustc_hash, IndexMap, hegel property tests and a hegel-only coverage run) and how to keep target/ dirs from filling the disk. Use whenever you build, test, run coverage on, or change code in a Rust crate or workspace, even a one-line change, and whenever disk space runs low on a machine with Rust projects. Not for explaining Rust concepts or writing about Rust.
---

# Rust

- tests run with cargo-nextest, lints with clippy.
- hash maps use `rustc_hash`. prefer `IndexMap` over `BTreeMap`.
- property tests use hegel. hegel tests get their own coverage run (`-C instrument-coverage`) held to the same thresholds as the full suite. new code brings hegel properties for each path it adds.
- Rust builds run one at a time, each with its own target dir: sharing a cargo target gave wrong results and filled the disk. otherwise follow the heavy-slots skill.

## target/ dirs

every worktree builds its own `target/`, and they reach 10 to 100G. build artifacts are cheap to rebuild, so be aggressive:

- never point worktrees of the same repo at one shared `CARGO_TARGET_DIR`. cargo fingerprints workspace crates by their path inside the workspace, so one worktree's build reuses another's crates without any warning, and tests pass or fail on stale code.
- when disk runs low, run repo-cleanup on each repo.
