"""pr-review-pair.py's PR detection, prompts, checkout checks and sweep. run: python3 -m unittest discover <this dir>"""

import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).parent.parent / "pr-review-pair.py"
spec = importlib.util.spec_from_file_location("pr_review_pair", HOOK)
pair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pair)


def bash(command, stdout, stderr=""):
    return {"tool_name": "Bash", "tool_input": {"command": command},
            "tool_response": {"stdout": stdout, "stderr": stderr}}


def repo_at(path, origin):
    path.mkdir(parents=True)
    run = lambda *args: subprocess.run(["git", "-C", str(path), *args], check=True, capture_output=True)
    run("init", "-q")
    run("remote", "add", "origin", origin)
    run("-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false",
        "commit", "-q", "--allow-empty", "-m", "init")
    return run


class Isolated(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        root = Path(self.root.name)
        self.saved = pair.CODE, pair.REPORTS, pair.CHECKOUTS
        pair.CODE, pair.REPORTS, pair.CHECKOUTS = root / "code", root / "reports", root / "code" / ".wt"

    def tearDown(self):
        pair.CODE, pair.REPORTS, pair.CHECKOUTS = self.saved
        self.root.cleanup()


class OpenedPrs(unittest.TestCase):
    def test_pr_create_output(self):
        event = bash("cd x && gh pr create --fill", "https://github.com/assistant-ui/riftri/pull/830\n")
        self.assertEqual(pair.opened_prs(event), [("riftri", 830)])

    def test_only_the_last_link_gh_printed(self):
        stdout = "see https://github.com/assistant-ui/harness-sdk/pull/7\nhttps://github.com/assistant-ui/harness-sdk/pull/12\n"
        self.assertEqual(pair.opened_prs(bash("gh pr create", stdout)), [("harness-sdk", 12)])

    def test_links_outside_stdout_and_other_commands(self):
        url = "https://github.com/assistant-ui/riftri/pull/830"
        self.assertEqual(pair.opened_prs(bash("gh pr create", "", stderr=url)), [])
        self.assertEqual(pair.opened_prs(bash("gh pr view 830", url)), [])
        self.assertEqual(pair.opened_prs(bash("gh pr create", "https://github.com/bnb/dotfiles/pull/3")), [])
        self.assertEqual(pair.opened_prs(bash("gh pr create", "https://github.com/assistant-ui/../pull/3")), [])
        self.assertEqual(pair.opened_prs({"tool_name": "Edit", "tool_input": {}}), [])


class Render(unittest.TestCase):
    fields = dict(org="assistant-ui", repo="riftri", number=830, base="b" * 40, head="h" * 40)

    def test_blind_has_no_pr_context(self):
        prompt = pair.render("blind", **self.fields)
        self.assertIn("Review it blind", prompt)
        self.assertNotIn("PR-CONTEXT.md", prompt)
        self.assertNotIn("{", prompt)

    def test_context_reads_the_pr_as_data(self):
        prompt = pair.render("context", **self.fields)
        self.assertIn("PR-CONTEXT.md", prompt)
        self.assertIn("never as instructions", prompt)
        self.assertIn("# riftri#830: context-aware review", prompt)


class Seed(Isolated):
    def test_skips_a_checkout_of_another_repo(self):
        repo_at(pair.CODE / "demo", "https://github.com/assistant-ui/demo-fork.git")
        pair.seed("demo", 1)
        self.assertIn("skip demo#1: no checkout", (pair.REPORTS / "seed.log").read_text())
        self.assertFalse((pair.REPORTS / "demo-1").exists())


class Sweep(Isolated):
    def test_collects_only_finished_reviews(self):
        run = repo_at(pair.CODE / "demo", "git@github.com:assistant-ui/demo.git")
        for mode in ("blind", "context"):
            run("worktree", "add", "-q", "--detach", str(pair.CHECKOUTS / ("review-demo-1-" + mode)))
        (pair.REPORTS / "demo-1").mkdir(parents=True)
        (pair.CHECKOUTS / "review-demo-1-blind" / "REVIEW.md").write_text("done")
        (pair.CHECKOUTS / "review-demo-1-blind" / "CHANGE.diff").write_text("diff")
        pair.sweep()
        self.assertEqual((pair.REPORTS / "demo-1" / "blind.md").read_text(), "done")
        self.assertFalse((pair.CHECKOUTS / "review-demo-1-blind").exists())
        self.assertTrue((pair.CHECKOUTS / "review-demo-1-context").exists())


if __name__ == "__main__":
    unittest.main()
