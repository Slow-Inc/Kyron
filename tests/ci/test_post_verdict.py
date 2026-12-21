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
                     "### [major] x", "- **Correctness:** [major] x", "| [major] | x |", "| 3 | [blocker] x |"):
            with self.subTest(line=line):
                self.assertNotEqual(post.verdict_line(line), "Verdict: 0 blocker, 0 major")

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

    def test_review_counts_an_earlier_inline_block(self):
        # End to end through review()'s block handling: the earlier block is not posted
        # but its major still counts.
        answer = ('```json opencode-inline\n[{"path": "a.py", "line": 1, "body": "[major] early"}]\n```\n'
                  '- [minor] fine\n```json opencode-inline\n[]\n```\n')
        blocks = list(post.INLINE_RE.finditer(answer))
        self.assertEqual(len(blocks), 2)
        raw = [b.group(1) for b in blocks[:-1]]
        self.assertEqual(post.verdict_line("- [minor] fine", [], raw), "Verdict: 0 blocker, 1 major")


if __name__ == "__main__":
    unittest.main()
