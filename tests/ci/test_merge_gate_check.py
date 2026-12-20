"""Tests for .github/opencode/merge-gate-check.sh (issue #75).

The script runs the local merge gate (.claude/hooks/t4-opencode-gate) in CI and turns
its decision into an exit code. Here the hook is replaced by a stub (T4OC_HOOK), so the
tests cover the translation only; the gate's own rules are tested in xeno-skills #441.

Run: python3 -m unittest discover -s tests/ci -p "test_*.py"
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github" / "opencode" / "merge-gate-check.sh"
BASH = shutil.which("bash") or "bash"
HEAD = "c" * 40
DENY = (
    '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny",'
    '"permissionDecisionReason":"OpenCode merge gate (t4-opencode-gate): PR #7 cannot merge yet:\\n'
    '- the latest OpenCode review reports 0 blocker and 3 major finding(s)."}}'
)


class MergeGateCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def stub(self, body: str) -> Path:
        hook = self.tmp / "hook"
        # The stub records its stdin, so the test can check the synthetic tool call.
        hook.write_text(f'#!/bin/bash\ncat > "{self.tmp.as_posix()}/stdin"\n{body}\n', encoding="utf-8", newline="\n")
        return hook

    def run_check(self, hook: Path, *args: str):
        env = dict(os.environ, T4OC_HOOK=hook.as_posix())
        return subprocess.run(
            [BASH, SCRIPT.as_posix(), *(args or ("7", HEAD, "Slow-Inc/Kyron"))],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )

    def test_empty_output_is_green(self):
        result = self.run_check(self.stub("exit 0"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("merge gate passed", result.stdout)

    def test_deny_is_red_and_prints_the_reason_as_lines(self):
        result = self.run_check(self.stub(f"printf '%s\\n' '{DENY}'"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("::error::", result.stdout)
        self.assertIn("0 blocker and 3 major", result.stdout)
        self.assertIn("\n- the latest OpenCode review", result.stdout)

    def test_deny_with_undecodable_json_is_red_and_says_so(self):
        broken = DENY[: DENY.index('"permissionDecisionReason":"') + 28] + 'bad \\x escape"}}'
        result = self.run_check(self.stub(f"printf '%s\\n' '{broken}'"))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("::error::", result.stdout)
        self.assertIn("the deny reason could not be decoded", result.stdout)

    def test_missing_hook_is_red(self):
        result = self.run_check(self.tmp / "no-such-hook")
        self.assertEqual(result.returncode, 1)
        self.assertIn("::error::", result.stdout)
        self.assertIn("exited with 127", result.stdout)

    def test_hook_that_crashes_is_red(self):
        result = self.run_check(self.stub("exit 3"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("exited with 3", result.stdout)

    def assert_line_is_inert(self, stdout, line):
        """`line` appears only between ::stop-commands::<token> and ::<token>::."""
        lines = stdout.splitlines()
        stop = next(i for i, l in enumerate(lines) if l.startswith("::stop-commands::"))
        token = lines[stop].split("::")[2]
        self.assertLess(stop, lines.index(line))
        self.assertLess(lines.index(line), lines.index(f"::{token}::"))

    def test_unexpected_output_is_red_and_cannot_run_workflow_commands(self):
        result = self.run_check(self.stub("printf 'hello\\n::add-mask::secret\\n'"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("not a decision", result.stdout)
        self.assert_line_is_inert(result.stdout, "::add-mask::secret")

    def test_hook_receives_a_merge_of_this_pr_at_this_head(self):
        self.run_check(self.stub("exit 0"))
        sent = (self.tmp / "stdin").read_text(encoding="utf-8")
        self.assertIn('"tool_name":"Bash"', sent)
        self.assertIn(f"gh pr merge 7 --repo Slow-Inc/Kyron --squash --match-head-commit {HEAD}", sent)

    def test_deny_reason_cannot_run_workflow_commands(self):
        evil = DENY.replace("finding(s).", "finding(s).\\n::add-mask::secret")
        result = self.run_check(self.stub(f"printf '%s\\n' '{evil}'"))
        self.assertEqual(result.returncode, 1)
        self.assert_line_is_inert(result.stdout, "::add-mask::secret")

    def test_real_hook_accepts_the_synthetic_merge_command(self):
        # The real hook with a gh that always fails: it must get past its command parser
        # and fail closed at the first API call. A parser change that refused the
        # synthetic command would deny with a different reason, and this test would see it.
        fake = self.tmp / "bin"
        fake.mkdir()
        gh = fake / "gh"
        gh.write_text('#!/bin/bash\necho "fake gh: offline" >&2\nexit 1\n', encoding="utf-8", newline="\n")
        gh.chmod(0o755)
        env = dict(os.environ, CLAUDE_PROJECT_DIR=ROOT.as_posix(), PATH=f"{fake.as_posix()}{os.pathsep}{os.environ['PATH']}")
        env.pop("T4OC_HOOK", None)
        result = subprocess.run(
            [BASH, SCRIPT.as_posix(), "7", HEAD, "Slow-Inc/Kyron"],
            capture_output=True, text=True, env=env, check=False,
        )
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("so the review state is unknown", result.stdout)
        # A decoded deny, not the not-a-decision fallback (which also prints the raw text).
        self.assertIn("the OpenCode merge gate says no", result.stdout)
        self.assertNotIn("not a decision", result.stdout)

    def test_bad_arguments_are_red_without_calling_the_hook(self):
        cases = (
            ("7x", HEAD, "Slow-Inc/Kyron"),
            ("", HEAD, "Slow-Inc/Kyron"),
            ("7", "nothex", "Slow-Inc/Kyron"),
            ("7", HEAD[:39], "Slow-Inc/Kyron"),
            ("7", HEAD + "0", "Slow-Inc/Kyron"),
            ("7", "", "Slow-Inc/Kyron"),
            ("7", HEAD, "bad repo"),
            ("7", HEAD, "Slow-Inc/Kyron/extra"),
            ("7", HEAD, "/Kyron"),
            ("7", HEAD, "Slow-Inc/"),
            ("7", HEAD, ""),
        )
        for args in cases:
            with self.subTest(args=args):
                result = self.run_check(self.stub("exit 0"), *args)
                self.assertEqual(result.returncode, 1)
                self.assertFalse((self.tmp / "stdin").exists())


if __name__ == "__main__":
    unittest.main()
