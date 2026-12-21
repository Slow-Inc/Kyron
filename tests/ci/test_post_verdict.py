"""verdict_line in .github/opencode/post.py: which [blocker]/[major] tags count (#88).

A tag counts only when it opens a finding line (optionally after a list marker, a
quote marker or bold). A tag quoted inside the text of another finding, such as a
[minor] finding that talks about "[blocker]/[major] threads", is not a finding.

Run: python3 -m unittest discover -s tests/ci -p "test_*.py"
"""

import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("oc_post", ROOT / ".github" / "opencode" / "post.py")
post = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(post)


class VerdictLineTest(unittest.TestCase):
    def test_leading_tags_count(self):
        summary = "- [major] a\n* [Blocker] b\n**[major]** c\n> [major] d\n  [major] e"
        self.assertEqual(post.verdict_line(summary), "Verdict: 1 blocker, 4 major")

    def test_drifted_finding_formats_still_count(self):
        # Formats a model may drift to; undercounting one would let a major merge.
        for line in ("1. [major] x", "2) [major] x", "- **Standards**: [major] x",
                     "- correctness: [major] x", "- `[major]` x", "Security: [blocker] x",
                     "### [major] x", "- **Correctness:** [major] x", "- [**major**] x", "- [_blocker_] x", "| [major] | x |", "| 3 | [blocker] x |"):
            with self.subTest(line=line):
                self.assertNotEqual(post.verdict_line(line), "Verdict: 0 blocker, 0 major")

    def test_pathological_lines_do_not_backtrack(self):
        # The previous pattern took 10 s on 27 "|" and 120 s on 31 "#" (#88).
        import time
        for line in ("|" * 200 + "x", "#" * 200 + "x", "- " * 200 + "x", "| a " * 100 + "x"):
            with self.subTest(line=line[:8]):
                start = time.monotonic()
                post.verdict_line(line)
                self.assertLess(time.monotonic() - start, 0.5)

    def test_tag_quoted_inside_a_minor_finding_does_not_count(self):
        summary = "- [minor] an outsider can resolve a `[blocker]`/`[major]` thread on their own PR"
        self.assertEqual(post.verdict_line(summary), "Verdict: 0 blocker, 0 major")

    def test_tag_mentioned_mid_sentence_does_not_count(self):
        self.assertEqual(post.verdict_line("Only [major] threads gate now."), "Verdict: 0 blocker, 0 major")

    def test_inline_bodies_count_by_their_leading_tag(self):
        self.assertEqual(post.verdict_line("", ["[major] x", "[nit] mentions [blocker]"]),
                         "Verdict: 0 blocker, 1 major")

    def test_failed_gate_rows_still_count(self):
        table = "| 3 | Tests exercise behaviour | fail | x |\n| 10 | Never-list | fail | y |"
        self.assertEqual(post.verdict_line(table), "Verdict: 1 blocker, 1 major")

    def test_raw_inline_blocks_count_every_tag(self):
        # An earlier or unparsable inline JSON block is raw text: "body": "[major] ..." counts.
        raw = '[{"path": "a.py", "line": 3, "body": "[major] x"}, {"body": "[blocker] y"}]'
        self.assertEqual(post.verdict_line("", [], [raw]), "Verdict: 1 blocker, 1 major")

    def _posted_verdict(self, answer):
        """Run review() itself on `answer`; return the Verdict line of the body it posts."""
        import subprocess
        import tempfile
        posted = []

        def fake_gh_api(endpoint, payload):
            posted.append(payload)
            return subprocess.CompletedProcess([], 0, "", "")

        with tempfile.TemporaryDirectory() as d:
            ans, diff = Path(d, "answer.md"), Path(d, "diff.txt")
            ans.write_text(answer, encoding="utf-8")
            diff.write_text("", encoding="utf-8")
            saved, post.gh_api = post.gh_api, fake_gh_api
            try:
                rc = post.review(str(ans), str(diff), "o/r", "1", "abc")
            finally:
                post.gh_api = saved
        self.assertEqual(rc, 0)
        return posted[-1]["body"].rstrip().splitlines()[-1]

    def test_review_counts_an_earlier_inline_block(self):
        # The earlier block is not posted, but review() must pass it on so its major counts.
        answer = ('- [minor] fine\n```json opencode-inline\n[{"path": "a.py", "line": 1, "body": "x [major] early"}]\n```\n'
                  '```json opencode-inline\n[]\n```\n')
        self.assertEqual(self._posted_verdict(answer), "Verdict: 0 blocker, 1 major")

    def test_review_counts_an_invalid_json_block(self):
        answer = '- [minor] fine\n```json opencode-inline\n[{"body": "note [blocker] x",]\n```\n'
        self.assertEqual(self._posted_verdict(answer), "Verdict: 1 blocker, 0 major")

    def test_review_counts_a_non_array_block(self):
        answer = '- [minor] fine\n```json opencode-inline\n{"body": "see [major] y"}\n```\n'
        self.assertEqual(self._posted_verdict(answer), "Verdict: 0 blocker, 1 major")

if __name__ == "__main__":
    unittest.main()
