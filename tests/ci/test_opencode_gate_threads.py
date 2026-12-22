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
case "$*" in *baseRefName*) echo main; exit 0 ;; esac  # merge-gate-check.sh's base lookup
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
  */collaborators/*/permission)
    a="$*"; u="${a##*/collaborators/}"; u="${u%%/permission*}"
    if [ -f "$FIX/perm-$u.json" ]; then cat "$FIX/perm-$u.json"; else echo "HTTP 404: Not Found" >&2; exit 1; fi ;;
  */comments*) cat "$FIX/comments.json" 2>/dev/null || echo '[]' ;;
  */check-runs*) echo '{"total_count":1,"check_runs":[{"name":"review","status":"completed"}]}' ;;
  *) echo "fake gh: unexpected call: $*" >&2; exit 99 ;;
esac
"""


def thread(resolved=True, outdated=False, reply=True, assoc="MEMBER", login="dev", body="[major] finding"):
    comments = [{
        "body": body,
        "authorAssociation": "NONE",
        "author": {"login": "opencode-agent", "__typename": "Bot"},
        "pullRequestReview": {"databaseId": BOT_REVIEW_ID},
    }]
    if reply:
        comments.append({
            "authorAssociation": assoc,
            "author": {"login": login, "__typename": "User"},
            "pullRequestReview": {"databaseId": 555},
        })
    return {"isResolved": resolved, "isOutdated": outdated, "path": "a.py", "line": 3,
            "comments": {"nodes": comments}}


def page(nodes, has_next, cursor="CURSOR1"):
    return {"data": {"repository": {"pullRequest": {"reviewThreads": {
        "pageInfo": {"hasNextPage": has_next, "endCursor": cursor if has_next else None},
        "nodes": nodes}}}}}


class GateBase(unittest.TestCase):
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
                                 "author": {"login": "Outsider"},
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
        return subprocess.run([BASH, SCRIPT.as_posix(), "7", HEAD, "Slow-Inc/Kyron", "main", "main"],
                              capture_output=True, text=True, env=env, check=False)

    def calls(self):
        log = self.fix / "calls.log"
        return log.read_text(encoding="utf-8") if log.exists() else ""


class GateThreadPagingTest(GateBase):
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


class GateCollaboratorTrustTest(GateBase):
    """A reply whose association hides org membership (a private org member, as seen
    by CI's GITHUB_TOKEN) is trusted when the account has write access to the repo."""

    def perm(self, login, role):
        # GitHub's shape: permission is the base level, role_name the role (maintain -> write).
        self.write(f"perm-{login}.json", {"permission": {"admin": "admin", "read": "read"}.get(role, "write"),
                                          "role_name": role, "user": {"login": login}})

    def test_private_member_with_write_access_is_trusted(self):
        self.perm("cable", "admin")
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="cable")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("collaborators/cable/permission", self.calls())

    def test_maintain_and_write_roles_are_trusted(self):
        self.perm("m1", "maintain")
        self.perm("w1", "write")
        self.write("threads1.json", page([thread(assoc="NONE", login="m1"),
                                          thread(assoc="CONTRIBUTOR", login="w1")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_read_access_is_not_trusted(self):
        self.perm("reader", "read")
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="reader")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("resolved with no fix and no reply", result.stdout)

    def test_permission_lookup_failure_is_not_trusted(self):
        # No perm file: the fake gh answers 404, so the reply stays untrusted (fail closed).
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="ghost")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("resolved with no fix and no reply", result.stdout)

    def test_odd_login_is_not_looked_up(self):
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="../../x")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertNotIn("collaborators/", self.calls())

    def test_marker_from_private_member_with_write_access_counts(self):
        self.perm("cable", "admin")
        self.write("files.json", [{"filename": "config/.env.example"}])
        self.write("threads1.json", page([thread()], has_next=False))
        self.write("comments.json", [{"user": {"login": "cable", "type": "User"},
                                      "author_association": "CONTRIBUTOR",
                                      "body": f"<!-- t4:independent-review head={HEAD} -->\nReviewed by a subagent."}])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_marker_from_read_only_account_does_not_count(self):
        self.perm("reader", "read")
        self.write("files.json", [{"filename": "config/.env.example"}])
        self.write("threads1.json", page([thread()], has_next=False))
        self.write("comments.json", [{"user": {"login": "reader", "type": "User"},
                                      "author_association": "CONTRIBUTOR",
                                      "body": f"<!-- t4:independent-review head={HEAD} -->\nReviewed."}])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("independent-review", result.stdout)


class GatePrAuthorTest(GateBase):
    """An outside contributor (no repo access) may answer threads on their own PR,
    but cannot post a marker that clears the risk-path check."""

    def test_pr_author_reply_counts_without_repo_access(self):
        # Different case from the PR author "Outsider": the login match is case-insensitive.
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="OUTSIDER")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_reply_from_another_outsider_does_not_count(self):
        self.write("threads1.json", page([thread(assoc="NONE", login="drive-by")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("resolved with no fix and no reply", result.stdout)

    def test_pr_author_reply_does_not_clear_a_major(self):
        self.write("reviews.json", [{
            "id": BOT_REVIEW_ID, "user": {"login": "opencode-agent[bot]", "type": "Bot"},
            "commit_id": HEAD, "state": "COMMENTED",
            "body": "OpenCode review\n\nVerdict: 0 blocker, 1 major"}])
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="outsider")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("1 major", result.stdout)

    def test_pr_author_marker_does_not_count(self):
        self.write("files.json", [{"filename": "config/.env.example"}])
        self.write("threads1.json", page([thread()], has_next=False))
        self.write("comments.json", [{"user": {"login": "Outsider", "type": "User"},
                                      "author_association": "CONTRIBUTOR",
                                      "body": f"<!-- t4:independent-review head={HEAD} -->\nLooks fine."}])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("independent-review", result.stdout)


class GateSeverityTest(GateBase):
    """Only threads tagged [blocker] or [major] must be handled; all others are advisory (#88)."""

    def test_unresolved_minor_and_nit_threads_pass(self):
        self.write("threads1.json", page([thread(resolved=False, reply=False, body="[minor] x"),
                                          thread(resolved=False, reply=False, body="  [NIT] y")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_unresolved_major_thread_blocks(self):
        self.write("threads1.json", page([thread(resolved=False, reply=False, body="[major] x"),
                                          thread(resolved=False, reply=False, body="[minor] y")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("1 OpenCode review thread(s) are not resolved", result.stdout)

    def test_silent_blocker_thread_blocks(self):
        self.write("threads1.json", page([thread(reply=False, body="[blocker] x")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("resolved with no fix and no reply", result.stdout)

    def test_untagged_thread_is_advisory(self):
        self.write("threads1.json", page([thread(resolved=False, reply=False, body="a style remark"),
                                          thread(resolved=False, reply=False, body=None)], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_bold_or_bulleted_major_tag_is_checked(self):
        # post.py counts a tag that opens the line after a list marker or bold.
        self.write("threads1.json", page([thread(reply=False, body="**[Major]** x"),
                                          thread(reply=False, body="- [blocker] y"),
                                          thread(reply=False, body="1. correctness: `[major]` z"),
                                          thread(reply=False, body="Intro line\n- [major] on line two"),
                                          thread(reply=False, body="- [**major**] bold inside")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("5 OpenCode thread(s) were resolved with no fix and no reply", result.stdout)

    def test_pathological_thread_body_does_not_hang_the_gate(self):
        import time
        self.write("threads1.json", page([thread(resolved=False, reply=False, body="#" * 200 + "\n" + "|" * 200)],
                                         has_next=False))
        start = time.monotonic()
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertLess(time.monotonic() - start, 20)

    def test_tag_quoted_inside_a_minor_thread_is_advisory(self):
        self.write("threads1.json", page([thread(resolved=False, reply=False,
                                                 body="[minor] an author can resolve a `[blocker]`/`[major]` thread")],
                                         has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_login_with_trailing_newline_is_not_looked_up(self):
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="cable\n")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertNotIn("collaborators/", self.calls())

    def test_custom_role_with_write_base_is_trusted(self):
        self.write("perm-cust.json", {"permission": "write", "role_name": "release-manager"})
        self.write("threads1.json", page([thread(assoc="CONTRIBUTOR", login="cust", body="[major] x")], has_next=False))
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_plain_comments_cost_no_permission_lookup(self):
        self.write("files.json", [{"filename": "config/.env.example"}])
        self.write("threads1.json", page([thread()], has_next=False))
        self.write("comments.json", [{"user": {"login": f"spam{i}", "type": "User"},
                                      "author_association": "NONE", "body": "hello"} for i in range(5)])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("/comments", self.calls())
        self.assertNotIn("collaborators/", self.calls())



class GateOwnerTest(GateBase):
    """#91: a PR that changes the gate itself needs a gate owner (t4.json "gateOwners")."""

    def setUp(self):
        super().setUp()
        self.write("files.json", [{"filename": ".claude/hooks/t4-opencode-gate"}])
        self.write("threads1.json", page([], has_next=False))

    def comment(self, login, first_line, typ="User", assoc="COLLABORATOR", edited=False):
        return {"user": {"login": login, "type": typ}, "author_association": assoc,
                "created_at": "2026-12-21T10:00:00Z",
                "updated_at": "2026-12-21T11:00:00Z" if edited else "2026-12-21T10:00:00Z",
                "body": first_line + "\nreviewed"}

    def approve(self, **kw):
        return self.comment("xenodeve", f"<!-- t4:gate-owner-approval head={HEAD} -->", **kw)

    def ind(self):
        return self.comment("xenodeve", f"<!-- t4:independent-review head={HEAD} -->")

    def test_non_owner_pr_touching_gate_files_blocks(self):
        self.write("comments.json", [self.ind()])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)
        self.assertIn(".claude/hooks/t4-opencode-gate", result.stdout)

    def test_owner_approval_for_this_head_passes(self):
        self.write("comments.json", [self.ind(), self.comment("XenoDeve", f"<!-- t4:gate-owner-approval head={HEAD} -->")])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_owner_approval_for_an_old_head_does_not_count(self):
        self.write("comments.json", [self.ind(), self.comment("xenodeve", f"<!-- t4:gate-owner-approval head={'2' * 40} -->")])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)

    def test_approval_from_a_non_owner_admin_does_not_count(self):
        self.write("comments.json", [self.ind(), self.comment("CableMoMo2027", f"<!-- t4:gate-owner-approval head={HEAD} -->", assoc="OWNER")])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)

    def test_approval_from_a_bot_named_like_the_owner_does_not_count(self):
        self.write("comments.json", [self.ind(), self.comment("xenodeve", f"<!-- t4:gate-owner-approval head={HEAD} -->", typ="Bot")])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)

    def test_owner_authored_pr_still_needs_approval(self):
        # Anyone with write access can push to the owner's branch; the head-bound marker
        # is what proves the owner saw this exact head.
        self.write("view.json", {"number": 7, "headRefOid": HEAD, "changedFiles": 1,
                                 "author": {"login": "xenodeve"},
                                 "url": "https://github.com/Slow-Inc/Kyron/pull/7"})
        self.write("comments.json", [self.ind()])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)

    def test_edited_approval_does_not_count(self):
        # A writer can edit someone else's comment; REST still shows the original author.
        self.write("comments.json", [self.ind(), self.approve(edited=True)])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)

    def test_deleted_gate_file_counts(self):
        self.write("files.json", [{"filename": ".claude/t4.json", "status": "removed"}])
        self.write("comments.json", [self.ind()])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(".claude/t4.json", result.stdout)

    def test_only_one_key_blocks(self):
        for key in ("gateOwners", "gateOwnerPaths"):
            with self.subTest(missing=key):
                cfg = json.loads((ROOT / ".claude" / "t4.json").read_text(encoding="utf-8"))
                cfg.pop(key)
                raw = json.dumps(cfg).encode()
                (self.proj / ".claude" / "t4.json").write_bytes(raw)
                self.write("contents.json", {"type": "file", "encoding": "base64", "content": base64.b64encode(raw).decode()})
                self.write("files.json", [{"filename": "docs/x.md"}])
                result = self.run_gate()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("gateOwner", result.stdout)

    def test_rename_out_of_a_gate_path_counts(self):
        self.write("files.json", [{"filename": "docs/moved.sh", "previous_filename": ".githooks/pre-push"}])
        self.write("comments.json", [self.ind()])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(".githooks/pre-push", result.stdout)

    def test_pr_outside_gate_paths_is_unaffected(self):
        self.write("files.json", [{"filename": "docs/x.md"}])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def _set_cfg(self, **changes):
        cfg = json.loads((ROOT / ".claude" / "t4.json").read_text(encoding="utf-8"))
        cfg.update(changes)
        raw = json.dumps(cfg).encode()
        (self.proj / ".claude" / "t4.json").write_bytes(raw)
        self.write("contents.json", {"type": "file", "encoding": "base64", "content": base64.b64encode(raw).decode()})

    def test_malformed_gate_owners_blocks(self):
        for bad in ([], "xenodeve", [""], ["has space"]):
            with self.subTest(bad=bad):
                self._set_cfg(gateOwners=bad)
                self.write("files.json", [{"filename": "docs/x.md"}])
                result = self.run_gate()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("gateOwners", result.stdout)

    def test_null_gate_keys_block(self):
        # An explicit null must not read as "absent" and switch the rule off.
        for key in ("gateOwners", "gateOwnerPaths"):
            with self.subTest(key=key):
                self._set_cfg(**{key: None})
                self.write("files.json", [{"filename": "docs/x.md"}])
                result = self.run_gate()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(key, result.stdout)

    def test_both_gate_keys_null_still_blocks(self):
        # With both null, "defined" would read the rule as off and let gate files through.
        self._set_cfg(gateOwners=None, gateOwnerPaths=None)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gateOwners", result.stdout)

    def test_approval_marker_must_be_the_first_line(self):
        self.write("comments.json", [self.ind(), self.comment("xenodeve", f"LGTM\n<!-- t4:gate-owner-approval head={HEAD} -->")])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gate owner", result.stdout)

    def test_codeowners_is_a_gate_file(self):
        self.write("files.json", [{"filename": ".github/CODEOWNERS"}])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(".github/CODEOWNERS", result.stdout)

    def test_malformed_gate_owner_paths_blocks(self):
        for bad in ([], "x", [""], ["   "]):
            with self.subTest(bad=bad):
                self._set_cfg(gateOwnerPaths=bad)
                self.write("files.json", [{"filename": "docs/x.md"}])
                result = self.run_gate()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("gateOwnerPaths", result.stdout)

    def test_rule_off_when_both_keys_absent(self):
        cfg = json.loads((ROOT / ".claude" / "t4.json").read_text(encoding="utf-8"))
        cfg.pop("gateOwners"); cfg.pop("gateOwnerPaths")
        raw = json.dumps(cfg).encode()
        (self.proj / ".claude" / "t4.json").write_bytes(raw)
        self.write("contents.json", {"type": "file", "encoding": "base64", "content": base64.b64encode(raw).decode()})
        self.write("comments.json", [self.ind()])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

if __name__ == "__main__":
    unittest.main()
