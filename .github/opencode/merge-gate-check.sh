#!/usr/bin/env bash
# Server-side OpenCode merge gate (issue #75): the `opencode-gate` required check.
#
# Usage: merge-gate-check.sh <pr-number> <head-sha> <owner/repo> <event-base> <default-branch>
#
# Runs the LOCAL merge gate, .claude/hooks/t4-opencode-gate (xeno-skills #441), on a
# synthetic merge command for this PR at this head, so CI applies exactly the hook's
# rules (listed in the hook and in docs/agents/workflow.md). This script only turns
# the decision into an exit code: empty hook output = 0 (green), anything else = 1 (red).
#
# A check result belongs to the head commit, not to the base, and a base change starts no
# run. So only a run started for the default branch may be green, and the PR must still
# target it before and after the hook reads the diff.
#
# T4OC_HOOK overrides the hook path (tests); CLAUDE_PROJECT_DIR is where the hook reads
# .claude/t4.json. GH_TOKEN must be set for the hook's gh calls.
set -uo pipefail

pr="${1:-}" head="${2:-}" repo="${3:-}" event_base="${4:-}" default_branch="${5:-}"
if ! [[ "$pr" =~ ^[0-9]+$ && "$head" =~ ^[0-9a-fA-F]{40}$ && "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ \
  && -n "$event_base" && -n "$default_branch" ]]; then
  echo "::error::usage: merge-gate-check.sh <pr-number> <40-hex head sha> <owner/repo> <event-base> <default-branch>"
  exit 1
fi
hook="${T4OC_HOOK:-${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/t4-opencode-gate}"

if [ "$event_base" != "$default_branch" ]; then
  echo "::error::this run was started while PR #$pr targeted another branch, so its review does not cover the diff against $default_branch. Retarget the PR to $default_branch, then push, or close and reopen it. A re-run stays red."
  exit 1
fi
require_default_base() {
  local base
  if ! base=$(gh pr view "$pr" --repo "$repo" --json baseRefName --jq .baseRefName); then
    echo "::error::the base branch of PR #$pr could not be read. Blocking (fail closed)."
    exit 1
  fi
  if [ "$base" != "$default_branch" ]; then
    echo "::error::PR #$pr does not target $default_branch. Retarget it, then re-run this job."
    exit 1
  fi
}
require_default_base

input=$(printf '{"tool_name":"Bash","tool_input":{"command":"gh pr merge %s --repo %s --squash --match-head-commit %s"}}' \
  "$pr" "$repo" "$head")
out=$(printf '%s' "$input" | bash "$hook")
rc=$?
if [ "$rc" != 0 ]; then
  echo "::error::the merge gate hook exited with $rc. Blocking (fail closed)."
  exit 1
fi
# Print PR-controlled text (file paths, gh stderr) so that a line in it starting
# with `::` cannot run as a workflow command.
emit_untrusted() {
  local token="t4oc-$RANDOM$RANDOM$RANDOM"
  echo "::stop-commands::$token"
  printf '%s\n' "$1"
  echo "::$token::"
}
prefix='{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"'
case "$out" in
  "")
    require_default_base
    echo "OpenCode merge gate passed for PR #$pr at $head."
    exit 0 ;;
  "$prefix"*'"}}')
    reason=$(printf '%s' "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["hookSpecificOutput"]["permissionDecisionReason"])' 2>/dev/null) \
      || reason="(the deny reason could not be decoded) $out"
    echo "::error::PR #$pr cannot merge yet: the OpenCode merge gate says no."
    emit_untrusted "$reason"
    echo
    echo "Fix the findings and push: the new head gets a new OpenCode review and this check reruns."
    echo "After resolving or answering threads, or posting a marker comment, re-run only this job:"
    echo "  gh run rerun --job <job-id>   (job id: gh run view <run-id> --json jobs)"
    exit 1 ;;
esac
echo "::error::the merge gate hook printed something that is not a decision. Blocking (fail closed)."
emit_untrusted "$(printf '%s' "$out" | head -c 2000)"
exit 1
