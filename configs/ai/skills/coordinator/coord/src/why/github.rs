//! The answer to `query.graphql`, as GitHub sends it. GitHub's enums stay strings: it adds
//! values, and the report prints them as they are.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Response {
    pub data: Data,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Data {
    pub repository: Repository,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub name_with_owner: String,
    pub default_branch_ref: Option<Named>,
    pub pull_request: PullRequest,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Named {
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// OPEN, CLOSED or MERGED.
    pub state: String,
    pub is_draft: bool,
    pub is_merge_queue_enabled: bool,
    pub base_ref_name: String,
    pub head_ref_oid: String,
    /// MERGEABLE, CONFLICTING or UNKNOWN.
    pub mergeable: String,
    /// CLEAN, BLOCKED, BEHIND, DIRTY, DRAFT, HAS_HOOKS, UNKNOWN or UNSTABLE.
    pub merge_state_status: String,
    /// APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or none when the repo requires no review.
    pub review_decision: Option<String>,
    pub potential_merge_commit: Option<MergeCommit>,
    /// Gone once the base branch is deleted.
    pub base_ref: Option<BaseRef>,
    pub reviews: Nodes<Review>,
    pub merge_queue_entry: Option<QueueEntry>,
    pub commits: Nodes<CommitNode>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Nodes<T> {
    pub nodes: Vec<T>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Oid {
    pub oid: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Number {
    pub number: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MergeCommit {
    pub oid: String,
    pub parents: Nodes<Oid>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaseRef {
    pub target: Oid,
    pub associated_pull_requests: Nodes<Number>,
    pub rules: Nodes<Rule>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Rule {
    #[serde(rename = "type")]
    pub kind: String,
    /// `{}` or null for rules without the parameters the query asks for.
    pub parameters: Option<RuleParameters>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleParameters {
    #[serde(default)]
    pub required_status_checks: Vec<RequiredCheck>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RequiredCheck {
    pub context: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Review {
    /// None for a deleted account.
    pub author: Option<Login>,
    pub commit: Option<Oid>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Login {
    pub login: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct QueueEntry {
    /// QUEUED, AWAITING_CHECKS, MERGEABLE, UNMERGEABLE or LOCKED.
    pub state: String,
    pub position: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CommitNode {
    pub commit: Commit,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub check_suites: Nodes<CheckSuite>,
    /// None before anything reports on the commit.
    pub status_check_rollup: Option<Rollup>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckSuite {
    pub status: String,
    pub conclusion: Option<String>,
    /// None for apps other than GitHub Actions.
    pub workflow_run: Option<WorkflowRun>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct WorkflowRun {
    pub url: String,
    pub workflow: Workflow,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub name: String,
    pub resource_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Rollup {
    pub contexts: Nodes<Context>,
}

/// A check run or a commit status, whichever the rollup holds.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Context {
    CheckRun { name: String, status: String, conclusion: Option<String> },
    Status { context: String, state: String },
}
