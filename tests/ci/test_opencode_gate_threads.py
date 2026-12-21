"""The real merge gate hook against a fake `gh`: review threads over more than one page (#85).

`.claude/hooks/t4-opencode-gate` reads the PR's review threads through GraphQL, 100 per
page. These tests run it through `.github/opencode/merge-gate-check.sh` (as CI does)
with a fake `gh` on PATH that serves fixtures, so they check the hook's real decision.

Run: python3 -m unittest discover -s tests/ci -p "test_*.py"
"""

import base64
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github" / "opencode" / "merge-gate-check.sh"
HOOK = ROOT / ".claude" / "hooks" / "t4-opencode-gate"
BASH = shutil.which("bash") or "bash"
HEAD = "1" * 40
BOT_REVIEW_ID = 101

# Fake gh: log each call, answer from $FIX. A graphql call that passes an `after=`
# variable gets page 2; the first call gets page 1.
FAKE_GH = r"""#!/bin/bash
printf '%s\n' "$*" >> "$FIX/calls.log"
case "$1 $2" in
  "pr view") cat "$FIX/view.json"; exit 0 ;;
  "api graphql")
    for a in "$@"; do case "$a" in after=*) cat "$FIX/threads2.json"; exit 0 ;; esac; done
    cat "$FIX/threads1.json"; exit 0 ;;
esac
case "$*" in
  */contents/.claude/t4.json) cat "$FIX/contents.json" ;;
  */reviews*) cat "$FIX/reviews.json" ;;
  */files*) cat "$FIX/files.json" ;;
  */comments*) echo '[]' ;;
  */check-runs*) echo '{"total_count":1,"check_runs":[{"name":"review","status":"completed"}]}' ;;
  *) echo "fake gh: unexpected call: $*" >&2; exit 99 ;;
esac
"""


def thread(resolved=True, outdated=False, reply=True):
    comments = [{
        "authorAssociation": "NONE",
        "author": {"login": "opencode-agent", "__typename": "Bot"},
        "pullRequestReview": {"databaseId": BOT_REVIEW_ID},
    }]
    if reply:
        comments.append({
            "authorAssociation": "MEMBER",
            "author": {"login": "dev", "__typename": "User"},
            "pullRequestReview": {"databaseId": 555},
        })
    return {"isResolved": resolved, "isOutdated": outdated, "path": "a.py", "line": 3,
            "comments": {"nodes": comments}}


def page(nodes, has_next, cursor="CURSOR1"):
    return {"data": {"repository": {"pullRequest": {"reviewThreads": {
        "pageInfo": {"hasNextPage": has_next, "endCursor": cursor if has_next else None},
        "nodes": nodes}}}}}


class GateThreadPagingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.fix = self.tmp / "fix"
        self.fix.mkdir()
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        gh = bin_dir / "gh"
        gh.write_text(FAKE_GH, encoding="utf-8", newline="\n")
        gh.chmod(0o755)
        self.path = f"{bin_dir.as_posix()}{os.pathsep}{os.environ['PATH']}"

        proj = self.tmp / "proj" / ".claude"
        proj.mkdir(parents=True)
        cfg = (ROOT / ".claude" / "t4.json").read_bytes()
        (proj / "t4.json").write_bytes(cfg)
        self.proj = proj.parent

        self.write("contents.json", {"type": "file", "encoding": "base64",
                                     "content": base64.b64encode(cfg).decode()})
        self.write("view.json", {"number": 7, "headRefOid": HEAD, "changedFiles": 1,
                                 "url": "https://github.com/Slow-Inc/Kyron/pull/7"})
        self.write("files.json", [{"filename": "docs/x.md"}])
        self.write("reviews.json", [{
            "id": BOT_REVIEW_ID, "user": {"login": "opencode-agent[bot]", "type": "Bot"},
            "commit_id": HEAD, "state": "COMMENTED",
            "body": "OpenCode review\n\nVerdict: 0 blocker, 0 major"}])

    def write(self, name, value):
        (self.fix / name).write_text(json.dumps(value), encoding="utf-8")

    def run_gate(self):
        env = dict(os.environ, FIX=self.fix.as_posix(), PATH=self.path,
                   CLAUDE_PROJECT_DIR=self.proj.as_posix(), T4OC_HOOK=HOOK.as_posix())
        return subprocess.run([BASH, SCRIPT.as_posix(), "7", HEAD, "Slow-Inc/Kyron"],
                              capture_output=True, text=True, env=env, check=False)

    def calls(self):
        log = self.fix / "calls.log"
        return log.read_text(encoding="utf-8") if log.exists() else ""

    def test_one_page_all_handled_passes(self):
        # Positive control: the fixtures make a passing PR when nothing is paged.
        self.write("threads1.json", page([thread() for _ in range(3)], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("merge gate passed", result.stdout)

    def test_unresolved_thread_on_page_two_blocks(self):
        self.write("threads1.json", page([thread() for _ in range(100)], has_next=True))
        self.write("threads2.json", page([thread(resolved=False, reply=False)], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("1 OpenCode review thread(s) are not resolved", result.stdout)
        self.assertNotIn("more than 100", result.stdout)
        self.assertIn("after=CURSOR1", self.calls())

    def test_silent_thread_on_page_two_blocks(self):
        self.write("threads1.json", page([thread() for _ in range(100)], has_next=True))
        self.write("threads2.json", page([thread(reply=False)], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("1 OpenCode thread(s) were resolved with no fix and no reply", result.stdout)
        self.assertIn("after=CURSOR1", self.calls())

    def test_all_threads_handled_on_two_pages_passes(self):
        self.write("threads1.json", page([thread() for _ in range(100)], has_next=True))
        self.write("threads2.json", page([thread(outdated=True, reply=False)] + [thread()] * 12, has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("merge gate passed", result.stdout)
        self.assertEqual(self.calls().count("api graphql"), 2, self.calls())

    def test_next_page_without_a_cursor_blocks(self):
        # GitHub says there is more but gives no cursor: the gate cannot read on, so it blocks.
        broken = page([thread() for _ in range(100)], has_next=True)
        broken["data"]["repository"]["pullRequest"]["reviewThreads"]["pageInfo"]["endCursor"] = None
        self.write("threads1.json", broken)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("no cursor", result.stdout)

    def test_repeated_cursor_blocks(self):
        # Page 2 says there is more and hands back the same cursor: reading on would loop.
        self.write("threads1.json", page([thread() for _ in range(100)], has_next=True))
        self.write("threads2.json", page([thread()], has_next=True, cursor="CURSOR1"))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("no cursor", result.stdout)

    def test_reply_without_page_info_blocks(self):
        # No pageInfo at all: the gate cannot tell whether this was the last page.
        reply = page([thread()], has_next=False)
        del reply["data"]["repository"]["pullRequest"]["reviewThreads"]["pageInfo"]
        self.write("threads1.json", reply)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("no reviewThreads.pageInfo.hasNextPage", result.stdout)

    def test_empty_cursor_blocks(self):
        broken = page([thread() for _ in range(100)], has_next=True, cursor="")
        self.write("threads1.json", broken)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("no cursor", result.stdout)

    def test_string_has_next_page_blocks(self):
        # "false" as a string is not a JSON boolean: blocked, not read as true or false.
        reply = page([thread()], has_next=False)
        reply["data"]["repository"]["pullRequest"]["reviewThreads"]["pageInfo"]["hasNextPage"] = "false"
        self.write("threads1.json", reply)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("no reviewThreads.pageInfo.hasNextPage", result.stdout)


if __name__ == "__main__":
    unittest.main()
