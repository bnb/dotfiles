"""pr-review-pair.py's PR detection, prompts and sweep. run: python3 -m unittest discover <this dir>"""

import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).parent.parent / "pr-review-pair.py"
spec = importlib.util.spec_from_file_location("pr_review_pair", HOOK)
pair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pair)


def bash(command, stdout):
    return {"tool_name": "Bash", "tool_input": {"command": command}, "tool_response": {"stdout": stdout}}


class OpenedPrs(unittest.TestCase):
    def test_pr_create_output(self):
        event = bash("cd x && gh pr create --fill", "https://github.com/assistant-ui/riftri/pull/830\n")
        self.assertEqual(pair.opened_prs(event), [("riftri", 830)])

    def test_each_pr_once(self):
        url = "https://github.com/assistant-ui/harness-sdk/pull/12"
        self.assertEqual(pair.opened_prs(bash("gh pr create", url + " " + url)), [("harness-sdk", 12)])

    def test_other_commands_and_orgs(self):
        self.assertEqual(pair.opened_prs(bash("gh pr view 830", "https://github.com/assistant-ui/riftri/pull/830")), [])
        self.assertEqual(pair.opened_prs(bash("gh pr create", "https://github.com/bnb/dotfiles/pull/3")), [])
        self.assertEqual(pair.opened_prs({"tool_name": "Edit", "tool_input": {}}), [])


class Render(unittest.TestCase):
    fields = dict(org="assistant-ui", repo="riftri", number=830, base="b" * 40, head="h" * 40,
                  report="/r/riftri-830/blind.md", reports="/r/riftri-830")

    def test_blind_has_no_pr_context(self):
        prompt = pair.render("blind", **self.fields)
        self.assertIn("Review it blind", prompt)
        self.assertNotIn("gh pr view", prompt)
        self.assertNotIn("{", prompt)

    def test_context_reads_the_pr(self):
        prompt = pair.render("context", **self.fields)
        self.assertIn("gh pr view 830 -R assistant-ui/riftri --comments", prompt)
        self.assertIn("# riftri#830: context-aware review", prompt)


class Sweep(unittest.TestCase):
    def test_removes_only_finished_checkouts(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            pair.CODE, pair.REPORTS, pair.CHECKOUTS = root / "code", root / "reports", root / "checkouts"
            repo = pair.CODE / "demo"
            repo.mkdir(parents=True)
            run = lambda *args: subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)
            run("init", "-q")
            run("-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false",
                "commit", "-q", "--allow-empty", "-m", "init")
            for mode in ("blind", "context"):
                run("worktree", "add", "-q", "--detach", str(pair.CHECKOUTS / ("demo-1-" + mode)))
            (pair.REPORTS / "demo-1").mkdir(parents=True)
            (pair.REPORTS / "demo-1" / "blind.md").write_text("done")
            pair.sweep()
            self.assertFalse((pair.CHECKOUTS / "demo-1-blind").exists())
            self.assertTrue((pair.CHECKOUTS / "demo-1-context").exists())


if __name__ == "__main__":
    unittest.main()
