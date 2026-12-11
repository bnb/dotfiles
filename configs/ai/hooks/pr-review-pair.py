# PostToolUse hook for work sessions, and the CLI behind it. when a Bash
# command opens a pull request in an assistant-ui repo, it seeds two
# background Claude sessions that review the PR for size and efficiency: one
# reads the PR's description, threads and issues, the other sees only the
# code. both run in --restricted mode: no shell, file tools confined to their
# checkout, and the only write allowed is their REVIEW.md. this script puts the
# diff (and, for the context review, the PR's text) in the checkout first,
# since PR text is untrusted input. each review's Stop hook runs sweep, which
# moves finished reports to $PR_REVIEW_DIR/<repo>-<number>/, where the work
# MARVIN workspace reads them. once both are in, sweep starts a judge session
# on the PR's branch that picks the findings worth taking, applies them,
# verifies and commits locally, and writes judge.md beside the reviews.
# claude-work-settings.json registers the hook.
# PRs opened some other way get seeded by hand or from MARVIN's /start:
#
#   pr-review-pair.py                      hook mode, reads the event on stdin
#   pr-review-pair.py seed <repo> <number> seed one PR, e.g. seed riftri 830
#   pr-review-pair.py new <repo>           seed my PRs there opened in the last 10 minutes
#   pr-review-pair.py sweep                collect reports, start judges
#
# only my own PRs from branches in the org repo get seeded, each one once: an
# existing report folder means it's done. judge.started marks a judged PR.
import calendar
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

ORG = "assistant-ui"
HOME = Path.home()
CODE = HOME / "GitHub" / ORG
REPORTS = Path(os.environ.get("PR_REVIEW_DIR", HOME / "marvin-work" / "content" / "pr-reviews"))
# beside the other assistant-ui worktrees. Claude Code won't let a session
# write under ~/.claude/jobs, so the reviews can't live there
CHECKOUTS = CODE / ".wt"
PREFIX = "review-"
HERE = Path(__file__).resolve().parent
# vscode-claude.sh starts claude on the work profile wherever it runs
LAUNCHER = HERE.parent / "vscode-claude.sh"
MODES = {"context": "context-aware", "blind": "blind"}
# what seed writes into a review checkout, so sweep can take it out again
INPUTS = ("CHANGE.diff", "PR-CONTEXT.md")
PR_CREATE = re.compile(r"\bgh\s+pr\s+create\b")
REPO = r"([\w-]+(?:\.[\w-]+)*)"
REPO_FLAG = re.compile(r"(?:-R|--repo)[\s=]+(?:https://github\.com/)?%s/%s\b" % (ORG, REPO))
TRUSTED = {"OWNER", "MEMBER", "COLLABORATOR"}
# review bots whose comments are their own words. other apps (github-actions
# above all) can repeat what an outsider wrote
BOTS = {"rupic-app[bot]"}
# how far back a `gh pr create` looks for the PRs it opened
RECENT = 600
ORIGIN = re.compile(r"(?:https://github\.com/|git@github\.com:)%s/%s" % (ORG, REPO))
# no shell, and the only file a review may write is its own report
TOOLS = ["--restricted", "--strict-mcp-config", "--tools", "Read,Grep,Glob,Write",
         "--allowedTools", "Edit(./REVIEW.md)", "--permission-mode", "dontAsk",
         # --settings still applies under --restricted: collect the report the moment the review ends
         "--settings", json.dumps({"hooks": {"Stop": [{"hooks": [{"type": "command", "async": True,
             "command": "python3 %s sweep" % shlex.quote(str(Path(__file__).resolve()))}]}]}})]


def log(message):
    REPORTS.mkdir(parents=True, exist_ok=True)
    with open(REPORTS / "seed.log", "a") as file:
        file.write("%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%S"), message))


def pr_repo(event):
    """the assistant-ui repo a `gh pr create` in this event opened PRs in: its
    -R/--repo flag, or else the origin of the directory it ran in. which PRs it
    opened comes from GitHub (see new_prs), not the command's output, which
    loops, pipes and gh's own hints make unreliable"""
    if event.get("tool_name") != "Bash":
        return None
    command = event.get("tool_input", {}).get("command", "")
    if not PR_CREATE.search(command):
        return None
    flag = REPO_FLAG.search(command)
    if flag:
        return flag[1]
    try:
        origin = git(event.get("cwd") or ".", "remote", "get-url", "origin")
    except (subprocess.CalledProcessError, OSError):
        return None
    match = ORIGIN.fullmatch(origin.removesuffix(".git"))
    return match and match[1]


def new_prs(repo, now=None):
    """my open PRs in repo opened in the last RECENT seconds, newest last"""
    prs = json.loads(run("gh", "pr", "list", "-R", "%s/%s" % (ORG, repo), "--author", "@me",
                         "--state", "open", "--json", "number,createdAt", "--limit", "50"))
    now = now or time.time()
    opened = lambda pr: calendar.timegm(time.strptime(pr["createdAt"], "%Y-%m-%dT%H:%M:%SZ"))
    return sorted(pr["number"] for pr in prs if now - opened(pr) <= RECENT)


def run(*args, cwd=None):
    return subprocess.run(args, cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def git(checkout, *args):
    return run("git", "-C", str(checkout), *args)


def prompt(name):
    return (HERE / "pr-review" / name).read_text()


def render(mode, **fields):
    section = prompt(mode + ".md").format(**fields)
    return prompt("prompt.md").format(mode=section, label=MODES[mode], **fields)


def launch(name, args, text, where):
    claude = shutil.which("claude")
    if not claude:
        raise RuntimeError("no claude on PATH")
    # inside a work session, launch on its own config dir as the claude shell function does:
    # `clauth start work` puts --bg sessions on a shared runtime that can hold an expired token
    launcher = [] if "/.clauth/profiles/work/" in os.environ.get("CLAUDE_CONFIG_DIR", "") else [str(LAUNCHER)]
    run(*launcher, claude, "--bg", "--name", name, *args, text, cwd=where)


def checked_out_at(checkout, branch):
    """the worktree that has this branch checked out, if any"""
    for block in git(checkout, "worktree", "list", "--porcelain").split("\n\n"):
        lines = block.splitlines()
        if "branch refs/heads/" + branch in lines:
            return lines[0].removeprefix("worktree ")
    return None


def trusted(pages):
    """the comments in gh api --slurp pages written by org members, outside
    collaborators or a review bot in BOTS, as author and text"""
    return [{"author": item["user"]["login"], "path": item.get("path"), "body": item["body"]}
            for page in pages for item in page
            if item.get("body") and (item["author_association"] in TRUSTED or item["user"]["login"] in BOTS)]


def seed(repo, number):
    checkout = CODE / repo
    slug = "%s/%s" % (ORG, repo)
    reports = REPORTS / ("%s-%d" % (repo, number))
    origin = git(checkout, "remote", "get-url", "origin") if (checkout / ".git").exists() else ""
    if (ORIGIN.fullmatch(origin.removesuffix(".git")) or [None, None])[1] != repo:
        log("skip %s#%d: no checkout of %s at %s" % (repo, number, slug, checkout))
        return
    if reports.exists():
        log("skip %s#%d: already seeded" % (repo, number))
        return
    pr = json.loads(run("gh", "pr", "view", str(number), "-R", slug, "--json",
                        "author,isCrossRepository,baseRefName,headRefOid"))
    if pr["author"]["login"] != run("gh", "api", "user", "--jq", ".login") or pr["isCrossRepository"]:
        log("skip %s#%d: only my own PRs from %s branches get reviewed" % (repo, number, slug))
        return
    head = pr["headRefOid"]
    git(checkout, "fetch", "-q", "origin", pr["baseRefName"], "pull/%d/head" % number)
    base = git(checkout, "merge-base", "origin/" + pr["baseRefName"], head)
    change = git(checkout, "diff", base, head)
    # the judge acts on what the context review says, with a shell, so only
    # text from the org and its installed apps reaches it. the title and body
    # are mine (checked above), and linked issues come as links only
    context = run("gh", "pr", "view", str(number), "-R", slug, "--json", "title,body,commits,closingIssuesReferences",
                  "--jq", "{title, body, commits: [.commits[].messageHeadline], issues: [.closingIssuesReferences[].url]}")
    threads = {kind: trusted(json.loads(run("gh", "api", "--paginate", "--slurp", path % (slug, number))))
               for kind, path in (("comments", "repos/%s/issues/%d/comments"), ("reviews", "repos/%s/pulls/%d/reviews"),
                                  ("review comments", "repos/%s/pulls/%d/comments"))}
    reports.mkdir(parents=True)
    for mode in MODES:
        where = CHECKOUTS / ("%s%s-%d-%s" % (PREFIX, repo, number, mode))
        git(checkout, "worktree", "add", "-q", "--detach", str(where), head)
        (where / "CHANGE.diff").write_text(change + "\n")
        if mode == "context":
            (where / "PR-CONTEXT.md").write_text("# PR\n\n%s\n\n%s\n" % (context, "\n\n".join(
                "# %s\n\n%s" % (kind.capitalize(), json.dumps(items, indent=1)) for kind, items in threads.items())))
        name = "review-%s-%d-%s" % (repo, number, mode)
        launch(name, TOOLS, render(mode, org=ORG, repo=repo, number=number, base=base, head=head), where)
        log("seeded %s (%s..%s)" % (name, base[:9], head[:9]))


def judge(stem):
    """once both reviews of a PR are in, start the session that acts on them"""
    reports = REPORTS / stem
    if not all((reports / (mode + ".md")).exists() for mode in MODES):
        return
    try:
        # two reviews ending together both sweep; only the first claim starts a judge
        with open(reports / "judge.started", "x") as marker:
            marker.write(time.strftime("%Y-%m-%dT%H:%M:%S\n"))
    except FileExistsError:
        return
    repo, number = stem.rsplit("-", 1)
    checkout, slug = CODE / repo, "%s/%s" % (ORG, repo)
    pr = json.loads(run("gh", "pr", "view", number, "-R", slug, "--json", "state,baseRefName,headRefName,headRefOid"))
    if pr["state"] != "OPEN":
        log("skip judging %s#%s: the PR is %s" % (repo, number, pr["state"].lower()))
        return
    branch, head = pr["headRefName"], pr["headRefOid"]
    git(checkout, "fetch", "-q", "origin", pr["baseRefName"], branch)
    base = git(checkout, "merge-base", "origin/" + pr["baseRefName"], head)
    where = CHECKOUTS / ("judge-%s-%s" % (repo, number))
    owner = checked_out_at(checkout, branch)
    if owner:
        # never share a checkout: work on a branch from the PR's head, folded in by whoever owns the PR branch
        slim = branch + "-slim"
        git(checkout, "worktree", "add", "-q", "-b", slim, str(where), head)
        next_step = ("The PR branch is checked out at %s, so these commits are on %s, started from the PR head. "
                     "Give the command that folds them in (`git -C %s merge --ff-only %s`, or a merge if %s moved), "
                     "then the push." % (owner, slim, owner, slim, branch))
        branch = slim
    else:
        git(checkout, "worktree", "add", "-q", str(where), branch)
        next_step = "The push command: `git -C %s push origin %s`." % (where, branch)
    text = prompt("judge.md").format(
        org=ORG, repo=repo, number=number, base=base, head=head, where=where, branch=branch,
        start=git(where, "rev-parse", "HEAD"), next_step=next_step, judge_report=reports / "judge.md",
        **{mode + "_report": reports / (mode + ".md") for mode in MODES})
    launch("judge-%s-%s" % (repo, number), ["--permission-mode", "auto"], text, where)
    log("started judge-%s-%s on %s" % (repo, number, branch))


def sweep():
    """move finished reports into place, remove their checkouts, and start judges"""
    for where in sorted(CHECKOUTS.glob(PREFIX + "*-*-*")):
        stem, mode = where.name.removeprefix(PREFIX).rsplit("-", 1)
        report = where / "REVIEW.md"
        if not report.exists():
            continue
        shutil.move(report, REPORTS / stem / (mode + ".md"))
        for name in INPUTS:
            (where / name).unlink(missing_ok=True)
        # no --force: a checkout the review changed some other way stays for a look
        git(CODE / stem.rsplit("-", 1)[0], "worktree", "remove", str(where))
        log("collected %s" % where.name)
    for reports in sorted(REPORTS.glob("*-*")) if REPORTS.exists() else []:
        if reports.is_dir():
            judge(reports.name)


def main(argv):
    try:
        if argv[:1] == ["sweep"]:
            sweep()
        elif argv[:1] == ["seed"]:
            sweep()
            seed(argv[1], int(argv[2]))
        elif argv[:1] == ["new"]:
            sweep()
            for number in new_prs(argv[1]):
                seed(argv[1], number)
        else:
            repo = pr_repo(json.load(sys.stdin))
            if repo:
                # detached, so the session that opened the PR doesn't wait on it
                subprocess.Popen([sys.executable, __file__, "new", repo], start_new_session=True,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as error:
        log("%s failed: %r" % (" ".join(argv) or "hook", error))
        # a review isn't worth failing the command that opened the PR
        return 1 if argv else 0
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
