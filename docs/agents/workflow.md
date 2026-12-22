<!-- lang:en -->
# Agent Workflow

How agents plan and implement in this repo, and which skills to invoke automatically.

## Development workflow

When planning or implementing a feature, follow this order:

1. **`/grill-me`** — stress-test the concept first (interview-style).
2. **`/grill-with-docs`** — challenge the plan against existing ADRs in `docs/adr/`.
3. **Survey the change sites** — enumerate every place the change touches, before the plan exists (see the skill). Check adjacent issues for an inventory someone already built.
4. **`/to-prd`** — create a PRD from the grilled plan (one PRD per epic), carrying the survey as its change inventory.
5. **`/to-issues`** — break the PRD into GitHub issues on `Slow-Inc/Team-Knowledge` with triage labels (one issue per deliverable).
6. **`/tdd`** — implement test-first, then make the tests pass.

Hard ordering: **PRD → issues → PR**. Never open a PR without a referenced issue. `check-issue-ref` enforces it in CI (`t4-verify.yml` → `guards`) and in the local pre-push hook. In CI the checkout is detached, so the guard falls back to a `#<n>` in a commit message or the PR body — put the reference there, not only in the branch name.

`/grill-me` and `/grill-with-docs` are developer-invocation-only upstream, and an agent may not see them in its skill list at all. **Absence from that list is not evidence that a skill is missing**, and a filtered-out skill is indistinguishable from an uninstalled one. When a step names a skill you cannot call, ask the developer to run it and use the result — do not reproduce its workflow by other means. `/to-prd` and `/to-issues` are normally in the same developer-only group; on this machine they were made model-invocable, which is a local harness setting and travels with neither the repo nor another agent.

## Auto-triggered skills

| Trigger | Skill | Condition |
|---|---|---|
| Bug / error / stack trace | `/debug-mantra` | Start a debug session every time |
| After fixing a bug | `/post-mortem` | Record root cause + fix + validation |
| After writing or changing code | `/simplify` | Before committing — check over-engineering |
| Editing UI / frontend | `/impeccable` | Every time a component or CSS is touched |
| Before merge / ship | `/code-review` + `/scrutinize` | Correctness + outsider perspective. When `requireOpenCodeReview` is on, the OpenCode review takes their place — see [Review gates](#review-gates--opencode-merge-gate) |
| Touching a security boundary | `/security-review` | Every time code crosses auth/secret/token |
| After implementation | `/verify` | Confirm the feature works in the app |

## Verification mandate

`bun run verify` runs `docs:lint`, `lint` (Biome), `typecheck` (tsc), and `test` (Vitest). `.claude/t4.json` runs `bun install --frozen-lockfile --silent && bun run verify && bun run build` so `t4-gate` works in a freshly created worktree that has no `node_modules` and matches CI's `build` job.

**The CI checks are `docs` (markdown lint), `guards` (`check-issue-ref`, `check-gate-ledger`, `tests/ci` unit tests), `lint`, `typecheck`, `test`, `build` (in `t4-verify.yml`), and `opencode-gate` (the OpenCode merge gate, #75, in `opencode-review.yml`).** Ruleset `T4 main gate` (`29153481`) and classic branch protection require `docs`, `guards`, and `opencode-gate` today, and add `lint`/`typecheck`/`test`/`build` once Phase 1 merges (ADR 0001). Do not add a job that runs a script the repo does not have — a permanently red check teaches everyone to ignore red. `check-tree-budget` runs only in the local pre-push hook: a CI checkout is always clean, so there it could never fail.

So for a docs change, the honest report is: `bun run docs:lint` → the counts it printed. Not "verified", not "tested", not "works".

State every judgment gate, whether or not it applied. The trailer goes on the commit:

```text
T4-Gates: simplify=ran code-review=ran scrutinize=not-run security-review=n-a verify=ran
```

`not-run` is a legal value (the legal set is `ran`, `not-run`, `n-a`); silence is not. `.githooks/check-gate-ledger` rejects a pushed commit whose `T4-Gates:` trailer omits one of the five keys (opt-in per clone: `git config core.hooksPath .githooks`), and the `guards` job runs the same check on pull requests. A passing ledger is a floor — it proves nothing was silent, never that the skips were justified.

## OpenCode (read-only reviewer)

OpenCode is a second-model **reviewer and assistant** for this repo (issue #1). It **never changes code**: no job holds `contents: write`, and nothing commits, pushes, opens a PR or edits a file. Claude is the developer. The reviewer posts on this repo now: the GitHub App, the two Console service accounts and the two repo variables exist, and bot reviews have posted at head SHAs (evidence in `docs/agents/opencode-setup.md`). [The merge gate](#review-gates--opencode-merge-gate) is **ON** (`requireOpenCodeReview: true`); it becomes advisory only if the gate is switched off.

The layer is installed by the bootstrap PR: workflows under `.github/workflows/`, the shared action `.github/actions/opencode-run/action.yml`, the posting and token scripts under `.github/opencode/`, and the reviewer skills under `.github/opencode/skills/`. The design comes from `Slow-Inc/OrionFX` (PRs #144, #148, #163) by way of xeno-skills.

Each job runs the shared OpenCode action:

1. **Install** the pinned CLI before any key exists in the job.
2. **Install the reviewer skills** from `.github/opencode/skills/<name>.md` into `.opencode/skills/<name>/SKILL.md` (`install-skills.sh`). They are not stored as `SKILL.md` because the `npx skills` installer scans the whole tree and would ship them to every consumer of the repo. The copy next to the action is used, so on PR events the skills come from the trusted revision, never from the PR. Before installing, it deletes everything a PR could use to reach the reviewer through OpenCode's own loading: all of `.opencode/`, `.claude/skills`, `.agents/skills`, and `opencode.json`/`opencode.jsonc`.
3. **Sign in and run in one step.** The job's GitHub OIDC token is exchanged for a short-lived OpenCode key (no repo secret); the key lives only in that step's process env. The CLI runs with a deny-by-default tool policy: `read`, `glob`, `grep`, `list` in the checkout plus the `skill` tool. No bash, edit, web, or reads outside the checkout, and no GitHub token.
4. **Post** as the OpenCode GitHub App (`opencode-agent[bot]`). A trusted step mints an App installation token from a second OIDC exchange; the job's own `GITHUB_TOKEN` is read-only except `pull-requests: write` on the review job, used only for the "OpenCode unavailable" notice.

**Trusted tooling runs from the default branch.** The repo is public, so on PR events every script that holds a token runs from a fresh `_trusted/` checkout of `main` (in `opencode-ask.yml`, of the PR's base for review-comment events). The one exception is the bootstrap PR that introduces the tooling, while `main` has none yet.

| Workflow | Trigger | Can | Cannot |
|---|---|---|---|
| `opencode-review.yml` | `pull_request` from same-repo branches, collaborator/**contributor** authors (this repo's PR events report `author_association: CONTRIBUTOR` for the owner, which the workflow accepts with a documented local patch), non-draft, non-bot | Run the review skills and submit ONE review (`event: COMMENT`, `commit_id` = head SHA) with inline comments on diff lines (at most 15) | Approve, request changes, push, merge |
| `opencode-ask.yml` | An issue or PR comment that starts with `/oc` or `/opencode` followed by a space, written by OWNER / MEMBER / COLLABORATOR | Read the repo and reply once | Change code |
| `opencode-audit.yml` | `schedule` (weekly) and `workflow_dispatch` | Review the last week of `main` and check the ledger against the code; open ONE bilingual issue labelled `needs-triage` plus `ci`, or comment on the open one | Close or edit issues |
| `opencode-triage.yml` | `issues: opened` by a trusted author | Read `docs/agents/triage-labels.md`, add one Component label and one triage role when the issue has none (never `wontfix`), and ask for a missing EN or TH part of the body | Close issues, edit the body |
| `opencode-dispatch.yml` | `workflow_dispatch` with a `prompt` | Answer into the job summary or as an issue comment | Change code |

**Which skills run is computed, not chosen by the model.** `post.py` reads `conditionalSkills` from `.github/opencode/config.json`: `code-review`, `scrutinize` and `simplify` run on every review, `t4-gates` runs last, `security-review` runs when a changed path matches the security pattern (`.env`, `.github/`, `.claude/`, `.opencode/`, `.githooks/`), `test-quality` runs on code changes, and `architecture-audit` runs in the weekly audit only. The prompt names the skills to run and the ones to skip with their reason. `karpathy-guidelines` is applied by the prompt and by `simplify`.

The summary ends with **`Verdict: <n> blocker, <n> major`**, computed by `post.py` — it counts each summary or inline-body line that opens with a `[blocker]`/`[major]` tag (after optional list, numbered, quote, heading or table-cell markers, bold, one short `label:` and a backtick), so a tag quoted inside another finding does not count; inline JSON that could not be parsed counts every tag in it (#88). A review missing a section for a skill that ran, or the `Skipped:` line, is not posted. The merge gate parses that line, in the hook and in the `opencode-gate` CI job that runs the hook: do not change the format without changing `.claude/hooks/t4-opencode-gate`.

### When OpenCode is unavailable

Infrastructure failures — model 429, sign-in or App-token failure, stall, hard cap, malformed review, empty answer — do **not** turn the `review` check red. A final step posts `OpenCode unavailable: <cause>` as an issue comment (never a review) and exits 0. The check is red only for config or security causes: a missing client-id variable, a missing `id-token` permission, a tool-policy breach, an App token not scoped to exactly this repo, or GitHub refusing the notice itself. Record the gate as `not-run` with that cause.

### Run budgets

| Workflow | Idle budget (min) | Hard cap (min) | Job `timeout-minutes` |
|---|---|---|---|
| `opencode-review.yml` | 4 | 20 | 30 |
| `opencode-ask.yml` | 4 | 9 | 14 |
| `opencode-audit.yml` | 4 | 15 | 20 |
| `opencode-dispatch.yml` | 4 | 12 | 17 |
| `opencode-triage.yml` | 4 | 7 | 12 |

The idle budget is the margin over one silent model turn. Free models are refused from CI (`429 FreeUsageLimitError`). PRs from forks get no review. Workflows on `issue_comment`, `issues`, `schedule` and `workflow_dispatch` run from `main`, so they only work after this PR merges.

## Review gates — OpenCode merge gate

This is the before-merge review policy. It supersedes any wording that calls the OpenCode review advisory only. **The gate is ON**: `"requireOpenCodeReview": true` in `.claude/t4.json` (enabled in #2 after `opencode-agent[bot]` posted real reviews at head SHAs; see `docs/agents/opencode-setup.md`). Merging requires a clean review (`Verdict: 0 blocker, 0 major`) at the final head SHA.

**The hook is the real gate.** `t4-opencode-gate` runs on Bash, PowerShell and Monitor commands and on GitHub MCP merge tools. It is on when `"requireOpenCodeReview": true` is set in the working-tree `.claude/t4.json` **or** in the default branch's copy, which it reads with `gh api`. When the default branch has it on, that copy's settings win (bot login, `riskPaths`, round cap), so an uncommitted edit or an old worktree cannot switch it off. The config is read from the repo the merge **targets** (`--repo`, `-R`, a PR URL), not only the one the project directory resolves to. An HTTP 404 for that config means the gate is off there; every other read error denies.

**CI runs the same gate (issue #75).** The `opencode-gate` job in `opencode-review.yml` runs `t4-opencode-gate` from the current `main` on a synthetic `gh pr merge` of the PR at its head SHA, through `.github/opencode/merge-gate-check.sh`, and is red whenever the hook would deny. It is a required status check on `main`, in both the ruleset and the classic branch protection (ADR 0001, added 2026-12-20), so a merge on the web meets the same rules as a merge by Claude. A PR opened before this job existed waits as "Expected" until its next event (a push, reopen or ready-for-review) runs the workflow, which on `pull_request` is read from the merge commit and so already contains the job. The loop is: OpenCode reports a finding, the check goes red, you push a fix, the new head gets a new review, and the check reruns, until it is green. It runs after `review` whatever that job's result. Thread replies, resolutions and marker comments do not start a run: re-run only this job with `gh run rerun --job <job-id>` (`--failed` would also re-run a failed `review` and call OpenCode again). A re-run uses the gate that is on `main` now. **Only a run started for `main` can turn green (#93):** a check result belongs to the head commit and a base change starts no run. A PR stacked on another branch therefore gets no OpenCode review and a red gate. Retarget it to `main`, then push, or close and reopen it, so that OpenCode reviews the real diff. **Limit:** on `pull_request` the workflow comes from the merge of the PR and its base, so a PR stacked on a branch older than #93 still runs the old workflow, and a green result from it survives a retarget. Update such a branch from `main` first.

### Who reviews

| Case | Review | What the gate checks |
|---|---|---|
| Every PR | OpenCode: the `review` check, posted by `opencodeBotLogin` (`opencode-agent[bot]`) | The latest review at the head SHA ends with `Verdict: 0 blocker, 0 major`, and every thread the bot opened with `[blocker]` or `[major]`, in any round, is resolved and either answered or outdated. Other threads (`[minor]`, `[nit]`, untagged) are advisory |
| A changed file (or a rename's old path) matches `riskPaths` | OpenCode **plus** one independent subagent review | A PR comment whose first line is `<!-- t4:independent-review head=<sha> -->`, followed by the findings and how each was handled |
| OpenCode is down — model 429, App-token failure, timeout, or the `review` check finished without a review for an infra reason | Fallback self-review with subagents: `code-review`, `scrutinize`, `simplify`, plus `security-review` when relevant | A PR comment whose first line is `<!-- t4:opencode-fallback head=<sha> reason="<cause>" -->`, **and** the independent-review comment, both at the head SHA. A **completed** `review` check at the head is also required, so the fallback cannot be used while OpenCode is still running |

With the gate on (active today), the OpenCode review **is** the `code-review` + `scrutinize` gate, and outside these cases the agent does not spawn subagents to review its own work. TDD, `verify`, and the in-session `simplify` / `security-review` triggers stay the agent's own work. If the gate is ever turned off, the table at the top of this file applies unchanged.

### The only merge command that passes

```bash
gh pr merge <number|PR URL> --squash --match-head-commit <head sha>
```

Run it as **the only command in the tool call**, with plain `gh` (no path, no call operator): another statement in the same call could change which `gh` runs (`export PATH=…`, `hash -p`, an alias, `cd`). A trailing `# comment` is allowed. The gate refuses, fail-closed, any other text that looks like a merge: `pr merge`, `/pulls/<n>/merge`, `mergePullRequest` and `enablePullRequestAutoMerge`, counted in the raw text with quotes and escapes stripped and in the lexed words. That covers wrappers and prefixes (`bash -c`, `eval`, `xargs`, `{ …; }`, `if …; then`, `time`, `env`, `command`, `VAR=x`), other routes (`gh -R x pr merge`, `gh api … merge`, two merges in one command), and shell expansion in the merge arguments (`$`, a backtick, `{ }`, `* ? [ ]`, `( )`, a PowerShell splat, a line continuation). It also refuses a missing PR or a branch selector, a missing or stale `--match-head-commit`, `--auto` in any spelling, `--admin`, and unknown flags. Put a subject with parentheses in quotes.

**A non-merge command that merely mentions a merge is refused too** (`rg 'pr merge' docs/`): telling a mention from a disguised merge needs the full shell grammar, so the gate fails closed on purpose. Put such text in a file (`--body-file`, `-F`) or a heredoc.

### The review → fix loop

1. **Push.** OpenCode reviews the new head. Wait for it: `gh pr checks <n> --watch`.
2. **Read the latest review at the current head:** `gh api repos/Slow-Inc/Team-Knowledge/pulls/<n>/reviews`, author `opencode-agent[bot]`, `commit_id` = head SHA. Read its summary, its last line `Verdict: <n> blocker, <n> major`, and its inline threads. A finding can live only in the summary, because inline comments are capped at 15.
3. **Handle every blocker and major finding.** Fix it if it is valid; otherwise reply on its thread with the reason. Then **resolve the thread**. `[minor]` and `[nit]` threads do not block; handle them if they are worth it. A resolved blocker/major thread passes only with a reply, or when it is outdated because the fix changed its line. Thread ids come from `pullRequest.reviewThreads { id isResolved }` in GraphQL; resolve with `gh api graphql -f query='mutation{resolveReviewThread(input:{threadId:"<id>"}){thread{isResolved}}}'`.
4. **If you pushed a fix, go back to step 1.** The new head needs its own review with `Verdict: 0 blocker, 0 major`. Threads from older rounds still count.
5. **Merge only when the gate passes**, with the command above. On a risk-path PR, re-post the independent-review comment after each push, naming the new head.
6. **Round cap.** `opencodeMaxRounds` (default 5) caps the loop, counted as OpenCode reviews on distinct commits. Above the cap a failing gate says **stop and ask the owner**: do not push another round; report the open findings and wait.
7. **Repeat rule.** If the same finding comes back a third time, stop and ask the owner, even below the cap. The hook does not detect repeats; this is the agent's own procedure.

### Markers

Post each marker as the **first line** of its own comment, from your own account (`gh pr comment <n> --body-file <file>`). The gate ignores a marker in a code fence, a blockquote or a later line, and accepts it only when the author is not a bot and is `OWNER`, `MEMBER` or `COLLABORATOR` or has `admin`, `maintain` or `write` permission on the repo (the PR author without that access does not count), the SHA is the full 40-character head, the fallback `reason` is a real cause (not empty, not `...`), and the independent-review comment has text below the marker. The block message prints markers with placeholders only, so pasting it satisfies nothing.

```text
<!-- t4:independent-review head=<40-char head sha> -->
Independent review (subagent: code-review + scrutinize) of <sha>:
1. <finding> — fixed in <commit>
2. <finding> — not fixed: <reason>
```

```text
<!-- t4:opencode-fallback head=<40-char head sha> reason="model 429 FreeUsageLimitError on run <id>" -->
```

### Switching it on

`.claude/t4.json` carries `requireOpenCodeReview`, `opencodeBotLogin`, `opencodeMaxRounds` and `riskPaths` (globs: `**` spans directories, `*` stays within one). Ship the gate with the switch off, merge, then set it to `true` in a follow-up PR once the first review has posted — the `opencodeNote` in that file says the same, and the bootstrap's OpenCode step sets it in a new repo.

### `T4-Gates` trailer

With the gate on, `code-review=ran` and `scrutinize=ran` mean OpenCode reviewed the work, or the fallback subagent review ran. The trailer is written when you commit, usually before OpenCode has run, so `not-run` is the honest value then. The merge gate enforces the review; the trailer does not.

### Limits

- **The hook binds Claude only.** A human merging on the web is not seen by the hook. Server-side required checks are the backstop: `docs`, `guards` and `opencode-gate`, which runs this hook in CI (#75).
- **A required check is only as strong as who can edit workflows.** On `pull_request` the workflow file comes from the PR itself, so anyone whose PR gets a workflow run (a collaborator, or a fork author once the run is approved) can change the `opencode-gate` job, or add another job with that name, and make it pass. The same holds for `docs` and `guards`. `pull_request_target` does not close this: the PR can still add a `pull_request` job with the same name. It holds against honest mistakes and web merges, not against a PR that edits CI on purpose, which is why a change to `.github/workflows/**` is a risk path that needs the independent review; so `.github/CODEOWNERS` makes the repo admins owners of `.github/`, `.claude/` and every file a required check runs or reads (`.githooks/`, `tests/ci/`, `package.json`, `bun.lock`, `.markdownlint-cli2.jsonc`), and the branch protection on `main` requires a code-owner approval from someone other than the author (#79).
- **How it blocks.** A PreToolUse `deny` JSON on stdout with exit 0, like `t4-gate`, never an exit code: on Windows `run-hook.cmd` runs `exit /b %ERRORLEVEL%` inside a `( … )` block, which expands to 0 at parse time. Allow = exit 0 with empty stdout.
- **Fail closed:** a `gh` or API error, GraphQL `errors`, a checker crash, output that is not one deny object, an unexpected exit or signal, perl missing while the switch is on locally, the 100 s `gh` budget, and a hook timeout (`timeout: 150`, `onFailure: "block"`).
- **"Trusted" is identity-based.** The agent posts as the OWNER account too, so a trusted reply does not prove a human wrote it.
- **Who can answer a thread** (#88): anyone with `admin`, `maintain` or `write` permission, and the PR's own author. A private org member shows as `CONTRIBUTOR` to CI's `GITHUB_TOKEN`, so when the association is not `OWNER`/`MEMBER`/`COLLABORATOR` the gate asks `repos/<o>/<r>/collaborators/<login>/permission`; a failed lookup leaves the reply untrusted (fail closed). The PR author's reply counts too. It can close an old-round thread with a reason, but not a `major` that the latest review at the head still reports: the verdict rule blocks that on its own. Markers need the repo permission; the PR author alone is not enough. **Fork PRs:** the `review` job runs only for same-repo branches (`opencode-review.yml`, `head.repo.full_name == github.repository`), so a fork PR gets no OpenCode review, and someone with write access must post the fallback and independent-review markers after reviewing it.
- **Who can change the gate** (#91): a PR that changes a file in `.claude/t4.json` `"gateOwnerPaths"` (the hooks and their config, the CI workflows, the OpenCode scripts and agents, the git hooks) passes only when a gate owner (`"gateOwners"`, now `xenodeve`) posts `<!-- t4:gate-owner-approval head=<full head sha> -->` as the first line of a new PR comment, also on a PR the owner opened, because anyone with write access can push to its branch. The marker is bound to the head, so a new push needs a new approval. An edited comment does not count, because a writer can edit anyone's comment. A marker from anyone else, admins included, does not count. CI reads both keys from the default branch (`main`), so a PR cannot add its own author. The lock is per GitHub account, and the ruleset itself stays editable by repo admins in Settings (visible in its history). **It does not stop a PR that rewrites `.github/workflows/**`:** on `pull_request` GitHub runs the workflow from the PR, so such a PR can replace the `opencode-gate` job itself (ADR 0001's accepted limit); review workflow diffs by eye.
- **A text hook cannot see indirect forms:** `$(…)`, a variable holding the command, encoded commands, a script written in one call and run in another. The ruleset is the backstop.
- `run-hook.cmd` exits 0 when bash is missing (fail-open), one more reason the gate relies on the deny JSON.
- Review threads are read 100 per page, every page, inside the 100 s `gh` budget (#85). If GitHub reports another page but gives no new cursor, or the reply has no `pageInfo`, the gate blocks. A thread with more than 50 comments is read up to its first 50, so a trusted reply after that is not seen (fail closed).
- Dependabot PRs get no OpenCode review (bot authors are skipped), and `opencode-gate` is required for them too, so they stay red until a trusted person posts the fallback marker `<!-- t4:opencode-fallback head=<sha> reason="dependabot" -->` and, when the bump touches `.github/workflows/**`, the independent-review marker, then re-runs the `opencode-gate` job.

## Docs language

`docs/agents/*` and the other governed docs carry both languages in one file: an `<!-- lang:en -->` block, then a full `<!-- lang:th -->` mirror at the same depth — not a summary. Identifiers, labels, commands and paths stay English inside the Thai text. Issue, PRD and PR bodies follow the tracker rule in `docs/agents/issue-tracker.md`.
<!-- lang:end -->

<!-- lang:th -->
<!-- markdownlint-disable MD025 -->

# Workflow ของ Agent

วิธีที่ agent วางแผนและลงมือทำใน repo นี้ และ skill ไหนที่ต้องเรียกเองอัตโนมัติ

## Development workflow

เมื่อวางแผนหรือ implement feature ให้ทำตามลำดับนี้:

1. **`/grill-me`** — ทดสอบแนวคิดก่อน (แบบ interview)
2. **`/grill-with-docs`** — ท้าทายแผนกับ ADR ที่มีอยู่ใน `docs/adr/`
3. **Survey change sites** — ระบุทุกจุดที่การเปลี่ยนแปลงแตะถึง ก่อนที่แผนจะถูกเขียน (ดูใน skill) และเช็ก issue ข้างเคียงว่ามีคนทำ inventory ไว้แล้วหรือยัง
4. **`/to-prd`** — สร้าง PRD จากแผนที่ grill แล้ว (หนึ่ง PRD ต่อหนึ่ง epic) พร้อมพา survey ไปเป็น change inventory
5. **`/to-issues`** — แตก PRD เป็น GitHub issues บน `Slow-Inc/Team-Knowledge` พร้อม triage label (หนึ่ง issue ต่อหนึ่ง deliverable)
6. **`/tdd`** — implement แบบ test-first แล้วทำให้ test ผ่าน

ลำดับบังคับ: **PRD → issues → PR** ห้ามเปิด PR ที่ไม่อ้างอิง issue · `check-issue-ref` บังคับเรื่องนี้ใน CI (`t4-verify.yml` → job `guards`) และใน pre-push hook ที่รันบนเครื่อง · ใน CI checkout อยู่ในสถานะ detached guard จึงถอยไปอ่าน `#<n>` จาก commit message หรือ PR body — ใส่ reference ไว้ที่นั่น ไม่ใช่แค่ในชื่อ branch

`/grill-me` และ `/grill-with-docs` เปิดให้คนเรียกเท่านั้น (upstream) และ agent อาจมองไม่เห็นมันในรายการ skill ของตัวเองเลย **การที่ไม่มีอยู่ในรายการไม่ใช่หลักฐานว่า skill หายไป** และ skill ที่ถูกกรองออกก็แยกไม่ออกจาก skill ที่ไม่ได้ติดตั้ง เมื่อ step ไหนระบุชื่อ skill ที่คุณเรียกไม่ได้ ให้ขอให้ developer รันแล้วใช้ผลลัพธ์ — ห้ามลอก workflow ของมันมาทำเองด้วยวิธีอื่น `/to-prd` กับ `/to-issues` ปกติอยู่ในกลุ่มที่คนเรียกเท่านั้นเหมือนกัน บนเครื่องนี้มันถูกเปิดให้ model เรียกได้ ซึ่งเป็นการตั้งค่าของ harness ในเครื่อง ไม่ติดไปกับ repo และไม่ติดไปกับ agent ตัวอื่น

## Auto-triggered skills

| Trigger | Skill | เงื่อนไข |
|---|---|---|
| Bug / error / stack trace | `/debug-mantra` | เริ่ม debug session ทุกครั้ง |
| หลังแก้ bug | `/post-mortem` | บันทึก root cause + fix + validation |
| หลังเขียนหรือแก้โค้ด | `/simplify` | ก่อน commit — เช็ก over-engineering |
| แก้ UI / frontend | `/impeccable` | ทุกครั้งที่แตะ component หรือ CSS |
| ก่อน merge / ship | `/code-review` + `/scrutinize` | correctness + มุมมองคนนอก เมื่อเปิด `requireOpenCodeReview` review ของ OpenCode ทำหน้าที่แทนสองตัวนี้ — ดู [Review gates](#review-gates--opencode-merge-gate) |
| แตะ security boundary | `/security-review` | ทุกครั้งที่โค้ดข้าม auth/secret/token |
| หลัง implementation | `/verify` | ยืนยันว่า feature ทำงานจริงในแอป |

## Verification mandate

`bun run verify` รัน `docs:lint`, `lint` (Biome), `typecheck` (tsc) และ `test` (Vitest) โดย `.claude/t4.json` รัน `bun install --frozen-lockfile --silent && bun run verify && bun run build` เพื่อให้ `t4-gate` ทำงานได้ใน worktree ใหม่ที่ยังไม่มี `node_modules` และตรงกับ `build` job บน CI

**CI check คือ `docs` (markdown lint), `guards` (`check-issue-ref`, `check-gate-ledger`, unit test ใน `tests/ci`), `lint`, `typecheck`, `test`, `build` (ใน `t4-verify.yml`) และ `opencode-gate` (OpenCode merge gate, #75, ใน `opencode-review.yml`)** ruleset `T4 main gate` (`29153481`) และ classic branch protection บังคับ `docs`, `guards` และ `opencode-gate` อยู่แล้ว และจะเพิ่ม `lint`/`typecheck`/`test`/`build` หลัง Phase 1 merge (ADR 0001) ห้ามเพิ่ม job ที่รัน script ที่ยังไม่มี — check ที่แดงตลอดสอนให้ทุกคนชินกับสีแดง · `check-tree-budget` รันเฉพาะใน pre-push hook บนเครื่อง เพราะ CI checkout สะอาดเสมอ มันจึงแดงใน CI ไม่ได้

ดังนั้นสำหรับการแก้ docs รายงานที่ซื่อตรงคือ: `bun run docs:lint` → ตัวเลขที่นับได้ ไม่ใช่ "verified", ไม่ใช่ "tested", ไม่ใช่ "works"

ให้ระบุทุก judgment gate ไม่ว่าจะได้ใช้หรือไม่ได้ใช้ trailer นี้อยู่บน commit:

```text
T4-Gates: simplify=ran code-review=ran scrutinize=not-run security-review=n-a verify=ran
```

`not-run` เป็นค่าที่ใช้ได้ (ค่าที่ถูกต้องคือ `ran`, `not-run`, `n-a`) ความเงียบใช้ไม่ได้ · `.githooks/check-gate-ledger` ปฏิเสธ commit ที่ถูก push แล้ว trailer `T4-Gates:` ขาดหนึ่งในห้า key (เปิดใช้ต่อ clone: `git config core.hooksPath .githooks`) และ job `guards` รัน check เดียวกันบน pull request ledger ที่ผ่านเป็นแค่พื้นล่าง — มันยืนยันว่าไม่มีอะไรเงียบ ไม่เคยยืนยันว่าการข้ามเหตุผลดี

## OpenCode (reviewer แบบอ่านอย่างเดียว)

OpenCode เป็น **reviewer และผู้ช่วย** จาก model ตัวที่สองของ repo นี้ (issue #1) มัน **ไม่เปลี่ยนโค้ดเลย**: ไม่มี job ไหนถือ `contents: write` และไม่มีอะไร commit, push, เปิด PR หรือแก้ไฟล์ Claude คือ developer · review โพสต์บน repo นี้ได้แล้ว: GitHub App, Console service account 2 ตัว และ repo variable 2 ตัวมีอยู่จริง และ review จาก bot เคยโพสต์ที่ head SHA แล้ว (หลักฐานใน `docs/agents/opencode-setup.md`) · [merge gate](#review-gates--opencode-merge-gate) **เปิดใช้งานแล้ว** (`requireOpenCodeReview: true`) และจะเป็นแค่ advisory ก็ต่อเมื่อปิด gate เท่านั้น

layer นี้ถูกติดตั้งใน PR bootstrap: workflow อยู่ใต้ `.github/workflows/`, action ที่ใช้ร่วมกันคือ `.github/actions/opencode-run/action.yml`, script สำหรับ post และ token อยู่ใต้ `.github/opencode/` และ reviewer skill อยู่ใต้ `.github/opencode/skills/` การออกแบบมาจาก `Slow-Inc/OrionFX` (PR #144, #148, #163) ผ่าน xeno-skills

ทุก job รัน OpenCode action ตัวเดียวกัน:

1. **ติดตั้ง** CLI ที่ pin เวอร์ชันไว้ก่อนที่ job จะมี key ใด ๆ
2. **ติดตั้ง reviewer skill** จาก `.github/opencode/skills/<name>.md` ไปที่ `.opencode/skills/<name>/SKILL.md` (`install-skills.sh`) ที่ไม่เก็บเป็น `SKILL.md` ตั้งแต่แรกเพราะ installer ของ `npx skills` ไล่ทั้ง tree แล้วจะติดตั้งมันไปให้ทุกคนที่ใช้ repo สำเนาข้าง action คือตัวที่ถูกใช้ บน event ของ PR skill จึงมาจาก revision ที่ไว้ใจได้ ไม่ใช่จาก PR ก่อนติดตั้ง script จะลบทุกอย่างที่ PR ใช้เข้าถึง reviewer ผ่านการโหลดของ OpenCode เองได้: ทั้ง `.opencode/`, `.claude/skills`, `.agents/skills` และ `opencode.json`/`opencode.jsonc`
3. **Sign in และรันใน step เดียว** OIDC token ของ GitHub job ถูกแลกเป็น key ของ OpenCode อายุสั้น (ไม่มี repo secret) key อยู่แค่ใน process env ของ step นั้น CLI รันด้วย tool policy แบบปฏิเสธเป็นค่าเริ่มต้น: `read`, `glob`, `grep`, `list` ใน checkout บวก tool `skill` ไม่มี bash, edit, web หรือการอ่านนอก checkout และไม่มี GitHub token
4. **โพสต์** ในชื่อ OpenCode GitHub App (`opencode-agent[bot]`) step ที่ไว้ใจได้ออก App installation token จากการแลก OIDC รอบที่สอง `GITHUB_TOKEN` ของ job เองเป็นแบบอ่านอย่างเดียว ยกเว้น `pull-requests: write` บน review job ซึ่งใช้แค่ประกาศ "OpenCode unavailable"

**tooling ที่ไว้ใจได้รันจาก default branch** repo นี้เป็น public ดังนั้นบน event ของ PR ทุก script ที่ถือ token รันจาก `_trusted/` ที่ checkout `main` ใหม่ทุกครั้ง (ใน `opencode-ask.yml` เป็น base ของ PR เมื่อเป็น event ของ review comment) ข้อยกเว้นเดียวคือ PR bootstrap ที่นำ tooling เข้ามา ตอนที่ `main` ยังไม่มี

| Workflow | Trigger | ทำได้ | ทำไม่ได้ |
|---|---|---|---|
| `opencode-review.yml` | `pull_request` จาก branch ใน repo เดียวกัน ผู้เขียนเป็น collaborator/**contributor** (event ของ PR ใน repo นี้รายงาน `author_association: CONTRIBUTOR` ให้ owner และ workflow รับค่านี้ด้วย local patch ที่บันทึกไว้) ไม่ใช่ draft ไม่ใช่ bot | รัน review skill แล้วส่ง review หนึ่งครั้ง (`event: COMMENT`, `commit_id` = head SHA) พร้อม inline comment บนบรรทัดของ diff (ไม่เกิน 15) | approve, request changes, push, merge |
| `opencode-ask.yml` | comment บน issue หรือ PR ที่ขึ้นต้นด้วย `/oc` หรือ `/opencode` ตามด้วยช่องว่าง โดย OWNER / MEMBER / COLLABORATOR | อ่าน repo แล้วตอบหนึ่งครั้ง | เปลี่ยนโค้ด |
| `opencode-audit.yml` | `schedule` (รายสัปดาห์) และ `workflow_dispatch` | review งานหนึ่งสัปดาห์ล่าสุดของ `main` และตรวจ ledger เทียบกับโค้ด เปิด issue สองภาษาหนึ่งตัวที่ติด `needs-triage` บวก `ci` หรือ comment บนตัวที่เปิดอยู่ | ปิดหรือแก้ issue |
| `opencode-triage.yml` | `issues: opened` โดยผู้เขียนที่ไว้ใจได้ | อ่าน `docs/agents/triage-labels.md` ใส่ Component label หนึ่งตัวและ triage role หนึ่งตัวเมื่อ issue ยังไม่มี (ไม่ใส่ `wontfix`) และขอส่วน EN หรือ TH ของ body ที่ขาด | ปิด issue, แก้ body |
| `opencode-dispatch.yml` | `workflow_dispatch` พร้อม `prompt` | ตอบลง job summary หรือเป็น comment บน issue | เปลี่ยนโค้ด |

**skill ที่จะรันถูกคำนวณไว้ ไม่ใช่ model เลือกเอง** `post.py` อ่าน `conditionalSkills` จาก `.github/opencode/config.json`: `code-review`, `scrutinize` และ `simplify` รันทุก review, `t4-gates` รันสุดท้าย, `security-review` รันเมื่อ path ที่เปลี่ยนตรง pattern ความปลอดภัย (`.env`, `.github/`, `.claude/`, `.opencode/`, `.githooks/`), `test-quality` รันเมื่อมีการเปลี่ยนโค้ด และ `architecture-audit` รันเฉพาะ audit รายสัปดาห์ prompt ระบุ skill ที่ต้องรันและ skill ที่ถูกข้ามพร้อมเหตุผล `karpathy-guidelines` ถูกใช้ผ่าน prompt และผ่าน `simplify`

summary จบด้วย **`Verdict: <n> blocker, <n> major`** ซึ่ง `post.py` คำนวณ (นับบรรทัดใน summary หรือ body ของ inline ที่ขึ้นต้นด้วย tag `[blocker]`/`[major]` ยอมให้มี list, ตัวเลข, quote, heading หรือ table marker, ตัวหนา, `label:` สั้นๆ หนึ่งอัน และ backtick นำหน้า tag ที่ถูกยกมาอ้างกลางข้อความของ finding อื่นจึงไม่นับ ส่วน inline JSON ที่ parse ไม่ได้จะนับทุก tag ในนั้น (#88)) review ที่ขาด section ของ skill ที่รัน หรือขาดบรรทัด `Skipped:` จะไม่ถูกโพสต์ · merge gate อ่านบรรทัดนี้ ทั้งใน hook และใน job CI `opencode-gate` ที่รัน hook ตัวนั้น อย่าเปลี่ยนรูปแบบโดยไม่แก้ `.claude/hooks/t4-opencode-gate` ด้วย

### เมื่อ OpenCode ใช้งานไม่ได้

ความล้มเหลวของโครงสร้างพื้นฐาน — model ตอบ 429, sign in หรือ App token ล้ม, ค้าง, ชน hard cap, review ผิดรูปแบบ, คำตอบว่าง — **ไม่** ทำให้ check `review` แดง step สุดท้ายจะโพสต์ `OpenCode unavailable: <cause>` เป็น comment บน issue (ไม่ใช่ review) แล้ว exit 0 check จะแดงเฉพาะสาเหตุจาก config หรือความปลอดภัย: repo variable ของ client-id หาย, ไม่มีสิทธิ์ `id-token`, tool policy ถูกละเมิด, App token ไม่ได้จำกัดอยู่ที่ repo นี้พอดี หรือ GitHub ปฏิเสธประกาศนั้นเอง ให้บันทึก gate เป็น `not-run` พร้อมสาเหตุนั้น

### งบเวลา

| Workflow | idle budget (นาที) | hard cap (นาที) | `timeout-minutes` ของ job |
|---|---|---|---|
| `opencode-review.yml` | 4 | 20 | 30 |
| `opencode-ask.yml` | 4 | 9 | 14 |
| `opencode-audit.yml` | 4 | 15 | 20 |
| `opencode-dispatch.yml` | 4 | 12 | 17 |
| `opencode-triage.yml` | 4 | 7 | 12 |

idle budget คือระยะเผื่อเหนือ model turn หนึ่ง turn ที่เงียบ · CI ใช้ model ฟรีไม่ได้ (`429 FreeUsageLimitError`) · PR จาก fork ไม่ได้รับ review · workflow ที่ทำงานบน `issue_comment`, `issues`, `schedule` และ `workflow_dispatch` รันจาก `main` จึงใช้ได้หลัง PR นี้ merge แล้วเท่านั้น

## Review gates — ด่านก่อน merge ของ OpenCode

หัวข้อนี้คือ policy การ review ก่อน merge และมีผลเหนือข้อความใดที่บอกว่า review ของ OpenCode เป็นแค่คำแนะนำ **gate เปิดอยู่แล้ว**: `"requireOpenCodeReview": true` ใน `.claude/t4.json` (เปิดใน #2 หลัง `opencode-agent[bot]` โพสต์ review จริงที่ head SHA แล้ว — หลักฐานอยู่ใน `docs/agents/opencode-setup.md`) การ merge ต้องมี review ที่สะอาด (`Verdict: 0 blocker, 0 major`) ที่ head SHA สุดท้าย

**ด่านจริงคือ hook** `t4-opencode-gate` ทำงานกับคำสั่งของ Bash, PowerShell และ Monitor และกับ tool merge ของ GitHub MCP มันเปิดเมื่อ `"requireOpenCodeReview": true` อยู่ใน `.claude/t4.json` ของ working tree **หรือ** ในสำเนาของ default branch ซึ่ง hook อ่านด้วย `gh api` ถ้า default branch เปิดไว้ ค่าในสำเนานั้นชนะ (bot login, `riskPaths`, เพดานรอบ) การแก้ที่ยังไม่ commit หรือ worktree เก่าจึงปิดมันไม่ได้ config อ่านจาก repo ที่ merge **เข้าไป** (`--repo`, `-R`, URL ของ PR) ไม่ใช่แค่ repo ที่ project directory ชี้อยู่ HTTP 404 ตอนอ่าน config นั้นแปลว่า gate ปิดอยู่ที่ repo นั้น error ตอนอ่านแบบอื่นทั้งหมดจะปฏิเสธ

**CI รัน gate ตัวเดียวกัน (issue #75)** job `opencode-gate` ใน `opencode-review.yml` รัน `t4-opencode-gate` จาก `main` ปัจจุบันกับคำสั่ง `gh pr merge` จำลองของ PR นั้นที่ head SHA ผ่าน `.github/opencode/merge-gate-check.sh` และเป็นสีแดงทุกครั้งที่ hook จะปฏิเสธ มันเป็น required status check บน `main` ทั้งใน ruleset และ classic branch protection (ADR 0001, เพิ่มเมื่อ 2026-12-20) การ merge บนเว็บจึงเจอกฎชุดเดียวกับการ merge โดย Claude PR ที่เปิดก่อนมี job นี้จะค้างที่สถานะ "Expected" จนกว่า event ถัดไป (push, reopen หรือ ready-for-review) จะรัน workflow ซึ่งบน `pull_request` อ่านจาก merge commit จึงมี job นี้อยู่แล้ว รอบการทำงานคือ: OpenCode รายงาน finding, check เป็นสีแดง, push การแก้, head ใหม่ได้ review ใหม่ และ check รันใหม่ จนกว่าจะเป็นสีเขียว job นี้รันหลัง `review` ไม่ว่า job นั้นจะจบแบบไหน การตอบ thread, การ resolve และ marker comment ไม่ได้สั่งให้รันใหม่: ให้ re-run เฉพาะ job นี้ด้วย `gh run rerun --job <job-id>` (`--failed` จะ re-run `review` ที่ล้มด้วยและเรียก OpenCode อีกรอบ) การ re-run ใช้ gate ที่อยู่บน `main` ตอนนี้ **เฉพาะ run ที่เริ่มตอน PR มี base เป็น `main` เท่านั้นที่เขียวได้ (#93):** ผล check ผูกกับ head commit และการเปลี่ยน base ไม่เริ่ม run ใหม่ PR ที่ซ้อนอยู่บน branch อื่นจึงไม่ได้ OpenCode review และ gate เป็นสีแดง ให้เปลี่ยน base เป็น `main` แล้ว push หรือปิดแล้วเปิด PR ใหม่ เพื่อให้ OpenCode review diff จริง **ข้อจำกัด:** บน `pull_request` ไฟล์ workflow มาจากผล merge ของ PR กับ base ของมัน PR ที่ซ้อนบน branch ที่เก่ากว่า #93 จึงยังรัน workflow เก่า และผลสีเขียวจากมันยังค้างอยู่หลังเปลี่ยน base ให้อัปเดต branch แบบนั้นจาก `main` ก่อน

### ใคร review

| กรณี | Review | หลักฐานที่ gate ตรวจ |
|---|---|---|
| ทุก PR | OpenCode: check `review` ที่โพสต์โดย `opencodeBotLogin` (`opencode-agent[bot]`) | review ล่าสุดที่ head SHA จบด้วย `Verdict: 0 blocker, 0 major` และทุก thread ที่ bot เปิดโดยติด `[blocker]` หรือ `[major]` ไม่ว่ารอบไหน ถูก resolve แล้ว และมีคำตอบ หรือเป็น outdated ส่วน thread อื่น (`[minor]`, `[nit]`, ไม่มี tag) เป็นแค่คำแนะนำ |
| ไฟล์ที่เปลี่ยน (หรือ path เดิมของไฟล์ที่ rename) ตรงกับ `riskPaths` | OpenCode **บวก** review อิสระจาก subagent อีกหนึ่งครั้ง | comment ใน PR ที่บรรทัดแรกคือ `<!-- t4:independent-review head=<sha> -->` ตามด้วยสิ่งที่พบและวิธีจัดการแต่ละข้อ |
| OpenCode ใช้ไม่ได้ — model ตอบ 429, App token ล้ม, timeout หรือ check `review` จบโดยไม่มี review เพราะเหตุด้าน infra | review ตัวเองแบบสำรองด้วย subagent: `code-review`, `scrutinize`, `simplify` บวก `security-review` เมื่อเกี่ยวข้อง | comment ใน PR ที่บรรทัดแรกคือ `<!-- t4:opencode-fallback head=<sha> reason="<cause>" -->` **และ** comment independent-review ทั้งคู่ที่ head SHA ต้องมี check run `review` ที่ head ซึ่ง **จบแล้ว** ด้วย จึงใช้ทางสำรองระหว่างที่ OpenCode ยังทำงานอยู่ไม่ได้ |

เมื่อเปิด gate (สถานะปัจจุบัน) review ของ OpenCode **คือ** ด่าน `code-review` + `scrutinize` และนอกจากกรณีข้างบน agent จะไม่ spawn subagent มา review งานของตัวเอง TDD, `verify` และ trigger `simplify` / `security-review` ระหว่าง session ยังเป็นงานของ agent เอง หากมีการปิด gate ตารางที่หัวไฟล์นี้จะกลับมาใช้ตามเดิม

### คำสั่ง merge แบบเดียวที่ผ่าน

```bash
gh pr merge <number|PR URL> --squash --match-head-commit <head sha>
```

รันเป็น **คำสั่งเดียวใน tool call นั้น** ด้วย `gh` เปล่า ๆ (ไม่ใส่ path ไม่ใช้ call operator) เพราะคำสั่งอื่นใน call เดียวกันเปลี่ยนได้ว่า `gh` ตัวไหนจะรัน (`export PATH=…`, `hash -p`, alias, `cd`) ใส่ `# comment` ต่อท้ายได้ gate จะปฏิเสธแบบ fail-closed กับข้อความอื่นที่ดูเหมือน merge: `pr merge`, `/pulls/<n>/merge`, `mergePullRequest` และ `enablePullRequestAutoMerge` โดยนับทั้งในข้อความดิบที่ตัด quote และ escape ออกแล้ว และในคำที่ lex แล้ว ครอบคลุมตัวห่อและ prefix (`bash -c`, `eval`, `xargs`, `{ …; }`, `if …; then`, `time`, `env`, `command`, `VAR=x`), ทางอื่น (`gh -R x pr merge`, `gh api … merge`, merge สองครั้งในคำสั่งเดียว) และ shell expansion ใน argument ของ merge (`$`, backtick, `{ }`, `* ? [ ]`, `( )`, splat ของ PowerShell, line continuation) นอกจากนี้ยังปฏิเสธเมื่อไม่ระบุ PR หรือระบุเป็นชื่อ branch, ไม่มีหรือใช้ `--match-head-commit` ที่เก่าแล้ว, `--auto` ทุกรูปแบบ, `--admin` และ flag ที่ไม่รู้จัก subject ที่มีวงเล็บให้ใส่ quote

**คำสั่งที่ไม่ใช่ merge แต่แค่เอ่ยถึง merge ก็ถูกปฏิเสธด้วย** (`rg 'pr merge' docs/`): การแยกการเอ่ยถึงออกจาก merge ที่ปลอมตัวมาต้องใช้ grammar ของ shell ทั้งหมด gate จึงตั้งใจ fail closed ให้ย้ายข้อความแบบนั้นไปไว้ในไฟล์ (`--body-file`, `-F`) หรือ heredoc

### Loop review → แก้

1. **Push** แล้ว OpenCode จะ review head ใหม่ รอด้วย `gh pr checks <n> --watch`
2. **อ่าน review ล่าสุดที่ head ปัจจุบัน:** `gh api repos/Slow-Inc/Team-Knowledge/pulls/<n>/reviews` ผู้เขียน `opencode-agent[bot]` และ `commit_id` = head SHA อ่าน summary บรรทัดสุดท้าย `Verdict: <n> blocker, <n> major` และ inline thread ทั้งหมด ข้อที่พบอาจอยู่แค่ใน summary เพราะ inline comment มีเพดาน 15 ข้อ
3. **จัดการทุกข้อที่เป็น blocker และ major** ถ้าถูกต้องให้แก้ ถ้าไม่แก้ให้ตอบใน thread พร้อมเหตุผล แล้ว **resolve thread** thread `[minor]` และ `[nit]` ไม่ block จะจัดการก็ต่อเมื่อเห็นว่าคุ้ม thread blocker/major ที่ resolve แล้วจะผ่านก็ต่อเมื่อมีคำตอบ หรือเป็น outdated เพราะการแก้เปลี่ยนบรรทัดนั้น id ของ thread มาจาก `pullRequest.reviewThreads { id isResolved }` ใน GraphQL และ resolve ด้วย `gh api graphql -f query='mutation{resolveReviewThread(input:{threadId:"<id>"}){thread{isResolved}}}'`
4. **ถ้า push การแก้ ให้กลับไปข้อ 1** head ใหม่ต้องมี review ของตัวเองที่ได้ `Verdict: 0 blocker, 0 major` และ thread จากรอบก่อนยังนับอยู่
5. **merge เมื่อ gate ผ่านเท่านั้น** ด้วยคำสั่งข้างบน ถ้า PR แตะ risk path ให้โพสต์ comment independent-review ใหม่หลังทุกครั้งที่ push โดยระบุ head ใหม่
6. **เพดานรอบ** `opencodeMaxRounds` (ค่าเริ่มต้น 5) จำกัด loop โดยนับจากจำนวน review ของ OpenCode บน commit ที่ต่างกัน ถ้าเกินเพดานแล้ว gate ยังไม่ผ่าน มันจะบอกให้ **หยุดและถาม owner** ห้าม push รอบใหม่ ให้รายงานข้อที่ยังค้างแล้วรอ
7. **กฎข้อซ้ำ** ถ้าข้อเดิมกลับมาเป็นครั้งที่สาม ให้หยุดและถาม owner แม้ยังไม่ถึงเพดาน hook ไม่ได้ตรวจข้อซ้ำ ข้อนี้เป็นขั้นตอนที่ agent ต้องทำเอง

### Marker

โพสต์ marker แต่ละตัวเป็น **บรรทัดแรก** ของ comment ของมันเอง จากบัญชีของเรา (`gh pr comment <n> --body-file <file>`) gate ไม่สนใจ marker ที่อยู่ใน code fence, blockquote หรือบรรทัดหลัง ๆ และยอมรับเมื่อผู้เขียนไม่ใช่ bot และเป็น `OWNER`, `MEMBER` หรือ `COLLABORATOR` หรือมีสิทธิ์ `admin`, `maintain` หรือ `write` ใน repo (ผู้เขียน PR ที่ไม่มีสิทธิ์นั้นไม่นับ), SHA เป็น head ครบ 40 ตัวอักษร, `reason` ของทางสำรองเป็นสาเหตุจริง (ไม่ว่าง ไม่ใช่ `...`) และ comment independent-review มีข้อความอยู่ใต้บรรทัด marker ข้อความ block ของ gate แสดง marker เป็น placeholder เท่านั้น การแปะข้อความนั้นจึงไม่ช่วยให้ผ่าน

```text
<!-- t4:independent-review head=<40-char head sha> -->
Independent review (subagent: code-review + scrutinize) of <sha>:
1. <finding> — fixed in <commit>
2. <finding> — not fixed: <reason>
```

```text
<!-- t4:opencode-fallback head=<40-char head sha> reason="model 429 FreeUsageLimitError on run <id>" -->
```

### การเปิดใช้

`.claude/t4.json` มี `requireOpenCodeReview`, `opencodeBotLogin`, `opencodeMaxRounds` และ `riskPaths` (glob: `**` ข้ามหลาย directory, `*` อยู่ใน directory เดียว) ให้ ship gate โดยปิดสวิตช์ไว้ merge แล้วค่อยตั้งเป็น `true` ใน PR ถัดไปเมื่อ review แรกโพสต์แล้ว — `opencodeNote` ในไฟล์นั้นเขียนไว้แบบเดียวกัน และขั้น OpenCode ของ bootstrap จะตั้งค่านี้ให้ repo ใหม่

### Trailer `T4-Gates`

เมื่อเปิด gate `code-review=ran` และ `scrutinize=ran` แปลว่า OpenCode review งานแล้ว หรือ review สำรองด้วย subagent ได้รันแล้ว · trailer ถูกเขียนตอน commit ซึ่งมักเกิดก่อน OpenCode รัน ค่าที่ซื่อตรงตอนนั้นจึงเป็น `not-run` · สิ่งที่บังคับ review คือ merge gate ไม่ใช่ trailer

### ข้อจำกัด

- **hook ผูกได้แค่ Claude** คนที่ merge บนเว็บไม่ถูก hook เห็น required check ฝั่ง server คือด่านสำรอง: `docs`, `guards` และ `opencode-gate` ซึ่งรัน hook ตัวนี้ใน CI (#75)
- **required check แข็งแรงได้เท่ากับคนที่แก้ workflow ได้** บน `pull_request` ไฟล์ workflow มาจากตัว PR เอง ใครก็ตามที่ PR ของเขาได้รัน workflow (collaborator หรือคนที่ fork มาเมื่อ run ได้รับอนุมัติ) จึงแก้ job `opencode-gate` หรือเพิ่ม job อื่นที่ชื่อเดียวกันให้ผ่านได้ `docs` และ `guards` ก็เป็นแบบเดียวกัน `pull_request_target` ปิดช่องนี้ไม่ได้ เพราะ PR ยังเพิ่ม job บน `pull_request` ที่ชื่อเดียวกันได้ gate นี้กันความผิดพลาดโดยสุจริตและการ merge บนเว็บได้ แต่กัน PR ที่ตั้งใจแก้ CI ไม่ได้ การแก้ `.github/workflows/**` จึงเป็น risk path ที่ต้องมี independent review `.github/CODEOWNERS` จึงให้ admin ของ repo เป็นเจ้าของ `.github/`, `.claude/` และทุกไฟล์ที่ required check รันหรืออ่าน (`.githooks/`, `tests/ci/`, `package.json`, `bun.lock`, `.markdownlint-cli2.jsonc`) และ branch protection บน `main` บังคับให้ได้ approve จาก code owner ที่ไม่ใช่ผู้เขียน (#79)
- **วิธี block** คือ JSON `deny` ของ PreToolUse บน stdout แล้ว exit 0 เหมือน `t4-gate` ไม่ใช้ exit code เพราะบน Windows `run-hook.cmd` รัน `exit /b %ERRORLEVEL%` อยู่ใน block `( … )` ซึ่งถูกขยายเป็น 0 ตั้งแต่ตอน parse การอนุญาต = exit 0 และ stdout ว่าง
- **Fail closed:** `gh` หรือ API error, GraphQL `errors`, ตัวตรวจ crash, output ที่ไม่ใช่ deny object ตัวเดียว, exit หรือ signal ที่ไม่คาดคิด, ไม่มี perl ขณะที่สวิตช์ในเครื่องเปิดอยู่, งบเวลา `gh` 100 วินาที และ hook timeout (`timeout: 150`, `onFailure: "block"`)
- **"เชื่อถือได้" ดูจากตัวตน** agent ก็โพสต์ในชื่อบัญชี OWNER คำตอบที่เชื่อถือได้จึงไม่ได้พิสูจน์ว่าคนเป็นคนเขียน
- **ใครตอบ thread ได้** (#88): ทุกคนที่มีสิทธิ์ `admin`, `maintain` หรือ `write` และผู้เขียน PR นั้นเอง member ของ org ที่ตั้งเป็น private จะเห็นเป็น `CONTRIBUTOR` ผ่าน `GITHUB_TOKEN` ของ CI ถ้า association ไม่ใช่ `OWNER`/`MEMBER`/`COLLABORATOR` gate จะถาม `repos/<o>/<r>/collaborators/<login>/permission` ถ้าถามไม่สำเร็จจะไม่นับคำตอบนั้น (fail closed) คำตอบของผู้เขียน PR ก็นับ ใช้ปิด thread จากรอบก่อนพร้อมเหตุผลได้ แต่ปิด `major` ที่ review ล่าสุดที่ head ยังรายงานอยู่ไม่ได้ เพราะกฎ verdict block เรื่องนั้นเองอยู่แล้ว ส่วน marker ต้องมีสิทธิ์ใน repo การเป็นผู้เขียน PR อย่างเดียวไม่พอ **PR จาก fork:** job `review` รันเฉพาะ branch ใน repo เดียวกัน (`opencode-review.yml`, `head.repo.full_name == github.repository`) PR จาก fork จึงไม่ได้ OpenCode review คนที่มีสิทธิ์ write ต้อง review แล้วโพสต์ marker fallback และ independent-review ให้
- **ใครแก้ gate ได้** (#91): PR ที่แก้ไฟล์ใน `"gateOwnerPaths"` ของ `.claude/t4.json` (hooks และ config ของมัน, workflow ของ CI, สคริปต์และ agent ของ OpenCode, git hooks) จะผ่านก็ต่อเมื่อ gate owner (`"gateOwners"` ตอนนี้คือ `xenodeve`) โพสต์ `<!-- t4:gate-owner-approval head=<full head sha> -->` เป็นบรรทัดแรกของ comment ใหม่ใน PR แม้ owner จะเป็นคนเปิด PR เอง ก็ต้องโพสต์ เพราะคนที่มีสิทธิ์ write push เข้า branch นั้นได้ marker ผูกกับ head ดังนั้น push ใหม่ต้องอนุมัติใหม่ comment ที่ถูกแก้ไม่นับ เพราะคนที่มีสิทธิ์ write แก้ comment ของใครก็ได้ และ marker จากคนอื่น รวมถึง admin ไม่นับ CI อ่านทั้งสอง key จาก default branch (`main`) PR จึงเพิ่มผู้เขียนของตัวเองเข้าไปไม่ได้ การล็อกเป็นระดับบัญชี GitHub และ admin ของ repo ยังแก้ ruleset ใน Settings ได้ (ดูได้จาก history ของ ruleset) **กฎนี้กัน PR ที่เขียน `.github/workflows/**` ใหม่ไม่ได้:** เมื่อเป็น `pull_request` GitHub รัน workflow จาก PR เอง PR แบบนั้นจึงเปลี่ยน job `opencode-gate` ทั้งตัวได้ (ข้อจำกัดที่ยอมรับไว้ใน ADR 0001) ต้องดู diff ของ workflow ด้วยตาเสมอ
- **hook ที่อ่านข้อความมองไม่เห็นรูปแบบทางอ้อม:** `$(…)`, ตัวแปรที่เก็บคำสั่ง, คำสั่งที่ encode ไว้, script ที่เขียนใน call หนึ่งแล้วรันในอีก call ruleset เป็นด่านสำรอง
- `run-hook.cmd` exit 0 เมื่อไม่มี bash (fail-open) อีกเหตุผลที่ gate พึ่ง deny JSON
- gate อ่าน review thread หน้าละ 100 อันจนครบทุกหน้า ภายในงบเวลา `gh` 100 วินาที (#85) ถ้า GitHub บอกว่ายังมีหน้าถัดไปแต่ไม่ให้ cursor ใหม่มา หรือคำตอบไม่มี `pageInfo` gate จะ block thread ที่มีเกิน 50 comment จะอ่านแค่ 50 อันแรก คำตอบจากคนที่เชื่อถือได้ที่อยู่หลังจากนั้นจึงมองไม่เห็น (fail closed)
- PR จาก Dependabot ไม่ได้รับ review ของ OpenCode (ผู้เขียนที่เป็น bot ถูกข้าม) และ `opencode-gate` ก็บังคับกับ PR เหล่านี้ด้วย จึงแดงอยู่จนกว่าคนที่เชื่อถือได้จะโพสต์ fallback marker `<!-- t4:opencode-fallback head=<sha> reason="dependabot" -->` และถ้าการ bump แตะ `.github/workflows/**` ก็ต้องมี independent-review marker ด้วย แล้ว re-run job `opencode-gate`

## ภาษาของเอกสาร

`docs/agents/*` และ governed doc อื่นพาทั้งสองภาษามาในไฟล์เดียว: block `<!-- lang:en -->` แล้วตามด้วย `<!-- lang:th -->` ที่ mirror เต็มที่ depth เดียวกัน — ไม่ใช่การสรุป · identifier, label, command และ path คงเป็นภาษาอังกฤษในเนื้อหาไทย · issue, PRD และ PR body ใช้กฎของ tracker ใน `docs/agents/issue-tracker.md`
<!-- lang:end -->
