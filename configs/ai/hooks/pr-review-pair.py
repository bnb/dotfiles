# PostToolUse hook for work sessions, and the CLI behind it. when a Bash
# command opens a pull request in an assistant-ui repo, it seeds two
# background Claude sessions that review the PR for size and efficiency: one
# reads the PR's description, threads and issues, the other sees only the
# code. each writes a report to $PR_REVIEW_DIR/<repo>-<number>/, which the
# work MARVIN workspace reads. claude-work-settings.json registers the hook.
# PRs opened some other way get seeded by hand or from MARVIN's /start:
#
#   pr-review-pair.py                      hook mode, reads the event on stdin
#   pr-review-pair.py seed <repo> <number> seed one PR, e.g. seed riftri 830
#   pr-review-pair.py sweep                remove finished review checkouts
#
# each PR is seeded once: an existing report folder means it's done.
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ORG = "assistant-ui"
HOME = Path.home()
CODE = HOME / "GitHub" / ORG
REPORTS = Path(os.environ.get("PR_REVIEW_DIR", HOME / "marvin-work" / "content" / "pr-reviews"))
# under ~/.claude/jobs, where throwaway checkouts may be force-removed
CHECKOUTS = HOME / ".claude" / "jobs" / "pr-review"
HERE = Path(__file__).resolve().parent
# vscode-claude.sh starts claude on the work profile wherever it runs
LAUNCHER = HERE.parent / "vscode-claude.sh"
MODES = {"context": "context-aware", "blind": "blind"}
PR_CREATE = re.compile(r"\bgh\s+pr\s+create\b")
PR_URL = re.compile(r"https://github\.com/%s/([\w.-]+)/pull/(\d+)" % ORG)


def log(message):
    REPORTS.mkdir(parents=True, exist_ok=True)
    with open(REPORTS / "seed.log", "a") as file:
        file.write("%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%S"), message))


def opened_prs(event):
    """(repo, number) for each PR a `gh pr create` in this event opened."""
    if event.get("tool_name") != "Bash":
        return []
    if not PR_CREATE.search(event.get("tool_input", {}).get("command", "")):
        return []
    output = json.dumps(event.get("tool_response", ""))
    return sorted({(repo, int(number)) for repo, number in PR_URL.findall(output)})


def git(checkout, *args):
    return subprocess.run(
        ["git", "-C", str(checkout), *args], check=True, capture_output=True, text=True
    ).stdout.strip()


def render(mode, **fields):
    text = lambda name: (HERE / "pr-review" / name).read_text()
    section = text(mode + ".md").format(**fields)
    return text("prompt.md").format(mode=section, label=MODES[mode], **fields)


def seed(repo, number):
    checkout = CODE / repo
    reports = REPORTS / ("%s-%d" % (repo, number))
    if not (checkout / ".git").exists() or "%s/%s" % (ORG, repo) not in git(checkout, "remote", "get-url", "origin"):
        log("skip %s#%d: no checkout at %s" % (repo, number, checkout))
        return
    if reports.exists():
        log("skip %s#%d: already seeded" % (repo, number))
        return
    pr = json.loads(subprocess.run(
        ["gh", "pr", "view", str(number), "-R", "%s/%s" % (ORG, repo), "--json", "baseRefName,headRefOid"],
        check=True, capture_output=True, text=True,
    ).stdout)
    head = pr["headRefOid"]
    git(checkout, "fetch", "-q", "origin", pr["baseRefName"], "pull/%d/head" % number)
    base = git(checkout, "merge-base", "origin/" + pr["baseRefName"], head)
    reports.mkdir(parents=True)
    claude = shutil.which("claude")
    if not claude:
        raise RuntimeError("no claude on PATH")
    # inside a work session, launch on its own config dir as the claude shell function does:
    # `clauth start work` puts --bg sessions on a shared runtime that can hold an expired token
    launcher = [] if "/.clauth/profiles/work/" in os.environ.get("CLAUDE_CONFIG_DIR", "") else [str(LAUNCHER)]
    for mode in MODES:
        where = CHECKOUTS / ("%s-%d-%s" % (repo, number, mode))
        git(checkout, "worktree", "add", "-q", "--detach", str(where), head)
        prompt = render(mode, org=ORG, repo=repo, number=number, base=base, head=head,
                        report=reports / (mode + ".md"), reports=reports)
        name = "review-%s-%d-%s" % (repo, number, mode)
        subprocess.run([*launcher, claude, "--bg", "--name", name, "--permission-mode", "auto", prompt],
                       cwd=where, check=True, capture_output=True, timeout=120)
        log("seeded %s (%s..%s)" % (name, base[:9], head[:9]))


def sweep():
    """remove review checkouts whose report is written"""
    for where in sorted(CHECKOUTS.glob("*-*-*")) if CHECKOUTS.exists() else []:
        stem, mode = where.name.rsplit("-", 1)
        if (REPORTS / stem / (mode + ".md")).exists():
            git(CODE / stem.rsplit("-", 1)[0], "worktree", "remove", "--force", str(where))
            log("removed %s" % where)


def main(argv):
    try:
        if argv[:1] == ["sweep"]:
            sweep()
        elif argv[:1] == ["seed"]:
            sweep()
            seed(argv[1], int(argv[2]))
        else:
            for repo, number in opened_prs(json.load(sys.stdin)):
                # detached, so the session that opened the PR doesn't wait on it
                subprocess.Popen([sys.executable, __file__, "seed", repo, str(number)], start_new_session=True,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as error:
        log("%s failed: %r" % (" ".join(argv) or "hook", error))
        # a review isn't worth failing the command that opened the PR
        return 1 if argv else 0
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
