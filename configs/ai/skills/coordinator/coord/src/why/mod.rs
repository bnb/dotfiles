//! `coord why`: why a PR isn't landing, from one GraphQL query and a local merge-tree, and
//! `--watch` to record when main moving makes PRs conflict or stop conflicting.

pub mod github;
pub mod local;
pub mod render;
pub mod verdict;
mod watch;

use std::io::Write;
use std::process::Command;

use anyhow::{Context, Result, bail};

use crate::cli::WhyArgs;
use crate::git::Git;
use github::Response;

const QUERY: &str = include_str!("query.graphql");

pub fn run(args: WhyArgs, out: &mut dyn Write) -> Result<()> {
    if let Some(dir) = &args.watch {
        return watch::run(&args, dir, out);
    }
    let [number] = args.prs[..] else {
        bail!("give one PR, or several with --watch");
    };
    let git = Git::new(&args.repo_dir);
    let (owner, name) = repo_slug(args.repo.as_deref(), &git)?;
    let response = fetch(&owner, &name, number)?;
    let repository = &response.data.repository;
    let pr = &repository.pull_request;
    let local = match &pr.base_ref {
        Some(base) if pr.state == "OPEN" => Some(local::check(&git, &base.target.oid, &pr.head_ref_oid)?),
        _ => None,
    };
    let report = verdict::report(repository, local);
    if args.json {
        serde_json::to_writer_pretty(&mut *out, &report)?;
        writeln!(out)?;
        return Ok(());
    }
    out.write_all(render::report(&report).as_bytes())?;
    Ok(())
}

/// `owner/name` from `-R`, else from the clone's origin.
pub fn repo_slug(repo: Option<&str>, git: &Git) -> Result<(String, String)> {
    if let Some(repo) = repo {
        return match repo.split_once('/') {
            Some((owner, name)) if !owner.is_empty() && !name.is_empty() && !name.contains('/') => {
                Ok((owner.to_owned(), name.to_owned()))
            }
            _ => bail!("-R takes owner/repo, not {repo:?}"),
        };
    }
    let url = git.try_run(&["remote", "get-url", "origin"])?.context("no origin remote here; pass -R owner/repo")?;
    slug_from_url(&url).with_context(|| format!("origin isn't a GitHub repo ({url}); pass -R owner/repo"))
}

/// The owner and name in a GitHub remote URL, in its https, ssh or scp-like form.
pub fn slug_from_url(url: &str) -> Option<(String, String)> {
    let (_, path) = url.split_once("github.com")?;
    let path = path.trim_start_matches([':', '/']).trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = path.split_once('/')?;
    let valid = !owner.is_empty() && !name.is_empty() && !name.contains('/');
    valid.then(|| (owner.to_owned(), name.to_owned()))
}

/// Runs the query through `gh`, which keeps the auth.
fn fetch(owner: &str, name: &str, number: u64) -> Result<Response> {
    // -f sends owner and name as strings even when they look like numbers; -F types the number.
    let args = [
        "api".to_owned(),
        "graphql".to_owned(),
        "-f".to_owned(),
        format!("query={QUERY}"),
        "-f".to_owned(),
        format!("owner={owner}"),
        "-f".to_owned(),
        format!("name={name}"),
        "-F".to_owned(),
        format!("number={number}"),
    ];
    let output = Command::new("gh").args(&args).output().context("couldn't run gh")?;
    if !output.status.success() {
        // GraphQL errors come back on stdout, gh's own on stderr.
        let said = [&output.stderr, &output.stdout].map(|bytes| String::from_utf8_lossy(bytes).trim().to_owned());
        bail!("gh api graphql for {owner}/{name}#{number} failed ({}): {}", output.status, said.join(" ").trim());
    }
    serde_json::from_slice(&output.stdout).with_context(|| format!("gh's answer for {owner}/{name}#{number}"))
}
