#!/usr/bin/env bash
# Server-side OpenCode merge gate (issue #75): the `opencode-gate` required check.
#
# Usage: merge-gate-check.sh <pr-number> <head-sha> <owner/repo>
#
# Runs the LOCAL merge gate, .claude/hooks/t4-opencode-gate (xeno-skills #441), on a
# synthetic `gh pr merge` of this PR at this head, so CI applies exactly the rules the
# hook applies to Claude: a clean `Verdict: 0 blocker, 0 major` review by the bot at the
# head SHA, every bot thread resolved and answered or outdated, the independent-review
# record on risk paths, the fallback markers when OpenCode is down, and the round cap.
# One rule set, two enforcement points; this script only turns the decision into an
# exit code: empty hook output = 0 (green), a deny or anything else = 1 (red).
#
# T4OC_HOOK overrides the hook path (tests); CLAUDE_PROJECT_DIR is where the hook reads
# .claude/t4.json. GH_TOKEN must be set for the hook's gh calls.
set -uo pipefail

pr="${1:-}" head="${2:-}" repo="${3:-}"
if ! [[ "$pr" =~ ^[0-9]+$ && "$head" =~ ^[0-9a-fA-F]{40}$ && "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "::error::usage: merge-gate-check.sh <pr-number> <40-hex head sha> <owner/repo>"
  exit 1
fi
hook="${T4OC_HOOK:-${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/t4-opencode-gate}"

input=$(printf '{"tool_name":"Bash","tool_input":{"command":"gh pr merge %s --repo %s --squash --match-head-commit %s"}}' \
  "$pr" "$repo" "$head")
out=$(printf '%s' "$input" | bash "$hook")
rc=$?
if [ "$rc" != 0 ]; then
  echo "::error::the merge gate hook exited with $rc. Blocking (fail closed)."
  exit 1
fi
prefix='{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"'
case "$out" in
  "")
    echo "OpenCode merge gate passed for PR #$pr at $head."
    exit 0 ;;
  "$prefix"*'"}}')
    reason=$(printf '%s' "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["hookSpecificOutput"]["permissionDecisionReason"])' 2>/dev/null) \
      || reason="(the deny reason could not be decoded) $out"
    echo "::error::PR #$pr cannot merge yet: the OpenCode merge gate says no."
    # The reason quotes PR-controlled text (file paths, gh stderr): a line in it that
    # starts with `::` must not run as a workflow command.
    token="t4oc-$RANDOM$RANDOM$RANDOM"
    echo "::stop-commands::$token"
    printf '%s\n' "$reason"
    echo "::$token::"
    echo
    echo "Fix the findings and push: the new head gets a new OpenCode review and this check reruns."
    echo "After resolving or answering threads, or posting a marker comment, re-run only this job:"
    echo "  gh run rerun --job <job-id>   (job id: gh run view <run-id> --json jobs)"
    exit 1 ;;
esac
echo "::error::the merge gate hook printed something that is not a decision. Blocking (fail closed)."
token="t4oc-$RANDOM$RANDOM$RANDOM"
echo "::stop-commands::$token"
printf '%s\n' "$out" | head -c 2000
echo
echo "::$token::"
exit 1
