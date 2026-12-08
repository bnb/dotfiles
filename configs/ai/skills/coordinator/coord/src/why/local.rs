//! Whether a PR's head merges into its base, from a local clone with `git merge-tree`: no
//! checkout, no index, no ref written, no network.

use serde::{Deserialize, Serialize};

use anyhow::Result;

use crate::git::Git;
use crate::merge_plan::simulate::Simulator;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Local {
    pub state: LocalState,
    pub base_sha: String,
    pub head_sha: String,
    /// Paths that conflict, when conflicting.
    pub files: Vec<String>,
    /// Commits the clone doesn't have, when missing.
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalState {
    Clean,
    Conflicting,
    /// The clone lacks the base or the head, so nothing was merged.
    Missing,
}

impl LocalState {
    /// The name serde gives it.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::Conflicting => "conflicting",
            Self::Missing => "missing",
        }
    }
}

/// Merges `head` into `base` in memory. Commits the clone hasn't fetched come back as missing
/// rather than as an error, as does a directory that isn't a clone at all.
pub fn check(git: &Git, base: &str, head: &str) -> Result<Local> {
    let mut missing = Vec::new();
    for sha in [base, head] {
        if git.try_run(&["cat-file", "-e", &format!("{sha}^{{commit}}")])?.is_none() {
            missing.push(sha.to_owned());
        }
    }
    let (base_sha, head_sha) = (base.to_owned(), head.to_owned());
    if !missing.is_empty() {
        return Ok(Local { state: LocalState::Missing, base_sha, head_sha, files: Vec::new(), missing });
    }
    let merge = Simulator::new(git).merge(base, head)?;
    let state = if merge.clean { LocalState::Clean } else { LocalState::Conflicting };
    Ok(Local { state, base_sha, head_sha, files: merge.conflicts, missing })
}
