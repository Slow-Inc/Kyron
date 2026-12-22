<!-- lang:en -->
# OpenCode reviewer: setup guide (owner steps)

Status: **LIVING** (2026-12-10). The checklist for finishing the OpenCode reviewer in this repo. The reviewer files are already installed by this PR (issue #1); what remains is the work that only the repository owner can do, because it needs a signed-in browser and an owner decision.

**How it works lives in one place:** `docs/agents/workflow.md` → **OpenCode** and **Review gates**. Do not restate it here; when a step changes, change `workflow.md` and the files it names.

## 0. Prerequisites (owner)

- An **OpenCode Go** subscription on the owner's OpenCode Console workspace. Free models are refused from CI with `429 FreeUsageLimitError`.
- Admin rights on `Slow-Inc/Team-Knowledge`, and `gh` authenticated for it.

## 1. Install the OpenCode GitHub App (owner)

1. Open <https://github.com/apps/opencode-agent>, then **Install** / **Configure**, and grant this repository.
2. Granting a third-party App access to a repo is an owner decision. An agent must not do it unasked.
3. Prefer **Only select repositories**. The publisher sets the App's permissions (they include `contents: write`); the repository selection is the only part an installer can narrow.

The App posts reviews as `opencode-agent[bot]`.

## 2. Create two Console service accounts (owner, or the agent in the browser with the owner's approval)

In **opencode.ai/console → Settings → Service accounts → Add**, choose **GitHub Actions**:

| Name | Repository | Runs from | Permissions | Allowed IPs |
|---|---|---|---|---|
| `Team-Knowledge PR Review` | `Slow-Inc/Team-Knowledge` | **Pull requests** | Models · Request | blank (runner IPs vary) |
| `Team-Knowledge Automation` | `Slow-Inc/Team-Knowledge` | **Branch** `main` | Models · Request | blank |

The Console pins each account to the repository ID (**1490569026**) and owner ID. Two accounts are needed because PR events present the OIDC subject `repo:Slow-Inc/Team-Knowledge:pull_request`, while `schedule`, `issue_comment`, `issues` and `workflow_dispatch` present `ref:refs/heads/main`.

The Console then shows each account's **client ID** (`sk_…`). It is a credential ID, not a secret, but **never put it in a workflow file**: secret scanning misreads the prefix as a payment key. Store both as repo variables — these are variables, not secrets, for the same reason:

```sh
gh variable set OPENCODE_PR_CLIENT_ID        --repo Slow-Inc/Team-Knowledge --body "<PR Review client ID>"
gh variable set OPENCODE_AUTOMATION_CLIENT_ID --repo Slow-Inc/Team-Knowledge --body "<Automation client ID>"
```

**A private repo is not visible to the Console.** If the Console shows *"Private or not found"* and offers **Pin repository ID**, enter `1490569026`; otherwise the account is pinned to the owner only.

## 3. State as of 2026-12-10

| Item | State |
|---|---|
| Reviewer files (`.github/opencode/`, `.github/actions/opencode-run/`, `.github/workflows/opencode-*.yml`) | installed by #3, byte-identical to the `xeno-skills` bundle **except two documented local patches**: `.github/workflows/opencode-review.yml` also accepts `author_association: CONTRIBUTOR`, because that is what this repo's PR events report for the owner (debug run `48441288056`). Re-running `setup-opencode.sh --force` would overwrite it — upstreaming the change is tracked in the ledger. **Second local patch (#75):** the `opencode-gate` job in `opencode-review.yml` and `.github/opencode/merge-gate-check.sh`, which run the merge-gate hook in CI; `setup-opencode.sh --force` would drop both. **Third local patch (#85, #88, #91):** `.claude/hooks/t4-opencode-gate` (thread paging, private-member and PR-author trust, blocker/major-only threads, gate owners) and `.github/opencode/post.py` (leading-tag verdict count), patched here first so the team could merge; the port upstream is `xenodeve/xeno-skills#441`, and a re-bootstrap would revert them |
| `.github/opencode/config.json` | written: `components` = `ci`, `docs`; security-review paths cover `.github/`, `.claude/`, `.githooks/`, `.env*` |
| `.claude/t4.json` | `requireOpenCodeReview: true` (enabled in #2), `opencodeBotLogin: opencode-agent[bot]`, `opencodeMaxRounds: 5`, `riskPaths` set |
| GitHub App | installed and covering this repository — proven indirectly but conclusively: a review posted as `opencode-agent[bot]` can only be created with the App's installation token (run `48441582113`) |
| Console service accounts | created 2026-12-10: `Team-Knowledge PR Review` (Runs from **Pull requests**) and `Team-Knowledge Automation` (Runs from branch `main`), both pinned to repo id `1490569026`, permissions **Models · Request** |
| `OPENCODE_PR_CLIENT_ID` / `OPENCODE_AUTOMATION_CLIENT_ID` | set 2026-12-10 (`gh variable list` shows both `sk_…` values; they are credential IDs, not secrets, and are not written into the repo) |
| First review by `opencode-agent[bot]` | **posted**: `86e81cc` in run `48441582113` (`Verdict: 1 blocker, 18 major`); second at `b20381d` in run `48442710493` (`0 blocker, 7 major`). A run can still end in `OpenCode stalled` and post an "unavailable" notice instead — re-running the job is the fix |

The `review` job is **not** a required check, so a stalled or unavailable run never turns it red; the `opencode-gate` job of the same workflow **is** required on `main` (#75) and runs the `t4-opencode-gate` hook, which enforces the gate (`requireOpenCodeReview: true`, enabled in #2) with the documented fallback procedure when OpenCode is unavailable.

## 4. Verify

| What | How | When |
|---|---|---|
| PR review | Open the next PR. `gh pr checks <n> --watch`, then `gh api repos/Slow-Inc/Kyron/pulls/<n>/reviews`. The author must be `opencode-agent[bot]`, the `commit_id` the head SHA, and the summary must end with `Verdict: <n> blocker, <n> major`. | Completed (ongoing on every PR) |
| No secret leaks | The job log shows the OIDC token, the Console key and the App token only as `***`. | Completed (ongoing) |
| The gate itself | Enabled in #2: `"requireOpenCodeReview": true` in `.claude/t4.json` (confirm on the next PR that merging without a clean review is denied by `t4-opencode-gate`). | Enabled in PR #71 |

Troubleshooting table: the `xeno-skills` repository, `docs/agents/opencode-setup.md`.

<!-- lang:th -->
<!-- markdownlint-disable MD025 -->
# OpenCode reviewer: คู่มือ setup (ขั้นของ owner)

สถานะ: **LIVING** (2026-12-10) checklist สำหรับปิดงาน OpenCode reviewer ใน repo นี้ ไฟล์ของ reviewer ถูกติดตั้งแล้วโดย PR นี้ (issue #1) สิ่งที่เหลือคืองานที่ owner ของ repo เท่านั้นทำได้ เพราะต้องใช้ browser ที่ล็อกอินอยู่และการตัดสินใจของ owner

**กลไกการทำงานอยู่ที่เดียว:** `docs/agents/workflow.md` → **OpenCode** และ **Review gates** ห้ามเขียนซ้ำที่นี่ เมื่อขั้นตอนเปลี่ยน ให้แก้ `workflow.md` และไฟล์ที่มันอ้างถึง

## 0. สิ่งที่ต้องมีก่อน (owner)

- subscription **OpenCode Go** บน workspace ของ owner ใน OpenCode Console — โมเดลฟรีถูกปฏิเสธจาก CI ด้วย `429 FreeUsageLimitError`
- สิทธิ์ admin บน `Slow-Inc/Team-Knowledge` และ `gh` ที่ล็อกอินสำหรับ repo นี้แล้ว

## 1. ติดตั้ง OpenCode GitHub App (owner)

1. เปิด <https://github.com/apps/opencode-agent> แล้วกด **Install** / **Configure** และให้สิทธิ์ repo นี้
2. การให้ third-party App เข้าถึง repo เป็นการตัดสินใจของ owner — agent ต้องไม่ทำเองโดยไม่ถาม
3. เลือก **Only select repositories** จะดีกว่า publisher เป็นผู้กำหนด permission ของ App (ซึ่งรวม `contents: write`) สิ่งเดียวที่คนติดตั้งจำกัดได้คือ repo ที่เลือก

App จะโพสต์ review ในชื่อ `opencode-agent[bot]`

## 2. สร้าง Console service account 2 ตัว (owner หรือ agent ใน browser เมื่อ owner อนุมัติ)

ใน **opencode.ai/console → Settings → Service accounts → Add** เลือก **GitHub Actions**:

| Name | Repository | Runs from | Permissions | Allowed IPs |
|---|---|---|---|---|
| `Team-Knowledge PR Review` | `Slow-Inc/Team-Knowledge` | **Pull requests** | Models · Request | ว่าง (runner IP เปลี่ยนตลอด) |
| `Team-Knowledge Automation` | `Slow-Inc/Team-Knowledge` | **Branch** `main` | Models · Request | ว่าง |

Console จะ pin แต่ละ account กับ repository ID (**1490569026**) และ owner ID ที่มันแสดง ต้องมีสอง account เพราะ event ของ PR ส่ง OIDC subject `repo:Slow-Inc/Team-Knowledge:pull_request` ขณะที่ `schedule`, `issue_comment`, `issues` และ `workflow_dispatch` ส่ง `ref:refs/heads/main`

จากนั้น Console จะแสดง **client ID** (`sk_…`) ของแต่ละ account มันเป็น credential ID ไม่ใช่ secret แต่ **ห้ามใส่ใน workflow file**: secret scanning จะเข้าใจผิดว่าเป็น payment key ให้เก็บทั้งสองเป็น repo variable — เป็น variable ไม่ใช่ secret ด้วยเหตุผลเดียวกัน:

```sh
gh variable set OPENCODE_PR_CLIENT_ID        --repo Slow-Inc/Team-Knowledge --body "<PR Review client ID>"
gh variable set OPENCODE_AUTOMATION_CLIENT_ID --repo Slow-Inc/Team-Knowledge --body "<Automation client ID>"
```

**private repo มองไม่เห็นจาก Console** ถ้า Console ขึ้น *"Private or not found"* และเสนอปุ่ม **Pin repository ID** ให้ใส่ `1490569026` ไม่อย่างนั้น account จะถูก pin ไว้ที่ owner อย่างเดียว

## 3. สถานะ ณ 2026-12-10

| รายการ | สถานะ |
|---|---|
| ไฟล์ของ reviewer (`.github/opencode/`, `.github/actions/opencode-run/`, `.github/workflows/opencode-*.yml`) | ติดตั้งแล้วโดย #3 ตรงกับ bundle ของ `xeno-skills` ทุกไบต์ **ยกเว้น local patch สองจุดที่บันทึกไว้**: `.github/workflows/opencode-review.yml` รับ `author_association: CONTRIBUTOR` เพิ่ม เพราะ event ของ PR ใน repo นี้รายงานค่านี้ให้ owner (debug run `48441288056`) · ถ้ารัน `setup-opencode.sh --force` จะทับ — การ upstream เปลี่ยนแปลงนี้ติดตามอยู่ใน ledger · **local patch จุดที่สอง (#75):** job `opencode-gate` ใน `opencode-review.yml` และ `.github/opencode/merge-gate-check.sh` ซึ่งรัน merge-gate hook ใน CI · `setup-opencode.sh --force` จะลบทั้งสองอย่างทิ้ง · **local patch จุดที่สาม (#85, #88, #91):** `.claude/hooks/t4-opencode-gate` (แบ่งหน้า thread, เชื่อ member ที่เป็น private และผู้เขียน PR, นับเฉพาะ thread blocker/major, gate owner) และ `.github/opencode/post.py` (นับ verdict จาก tag ที่ขึ้นต้นบรรทัด) แก้ที่นี่ก่อนเพื่อให้ทีม merge ได้ การ port ขึ้น upstream อยู่ที่ `xenodeve/xeno-skills#441` และการ bootstrap ใหม่จะทับของเหล่านี้ |
| `.github/opencode/config.json` | เขียนแล้ว: `components` = `ci`, `docs`; path ของ security-review ครอบ `.github/`, `.claude/`, `.githooks/`, `.env*` |
| `.claude/t4.json` | `requireOpenCodeReview: true` (เปิดใน #2), `opencodeBotLogin: opencode-agent[bot]`, `opencodeMaxRounds: 5`, ตั้ง `riskPaths` แล้ว |
| GitHub App | ติดตั้งและครอบ repo นี้แล้ว — พิสูจน์ทางอ้อมแต่ชัดเจน: review ที่โพสต์ในชื่อ `opencode-agent[bot]` สร้างได้ด้วย installation token ของ App เท่านั้น (run `48441582113`) |
| Console service account | สร้างแล้ว 2026-12-10: `Team-Knowledge PR Review` (Runs from **Pull requests**) และ `Team-Knowledge Automation` (Runs from branch `main`) ผูกกับ repo id `1490569026` ทั้งคู่, permissions **Models · Request** |
| `OPENCODE_PR_CLIENT_ID` / `OPENCODE_AUTOMATION_CLIENT_ID` | ตั้งแล้ว 2026-12-10 (`gh variable list` แสดงค่า `sk_…` ทั้งคู่ เป็น credential ID ไม่ใช่ secret และไม่ได้เขียนลง repo) |
| review แรกจาก `opencode-agent[bot]` | **โพสต์แล้ว**: `86e81cc` ใน run `48441582113` (`Verdict: 1 blocker, 18 major`) และรอบสองที่ `b20381d` ใน run `48442710493` (`0 blocker, 7 major`) · run ยังจบด้วย `OpenCode stalled` และโพสต์ notice "unavailable" แทน review ได้ — วิธีแก้คือ re-run job |

job `review` **ไม่ใช่** required check run ที่ stall หรือ unavailable จึงไม่ทำให้มันเป็นสีแดง ส่วน job `opencode-gate` ใน workflow เดียวกัน **เป็น** required check บน `main` (#75) และรัน hook `t4-opencode-gate` ซึ่งเป็นผู้บังคับ gate (`requireOpenCodeReview: true` เปิดใน #2) โดยมีขั้นตอน fallback รองรับเมื่อ OpenCode ใช้งานไม่ได้

## 4. ตรวจ

| อะไร | วิธี | เมื่อไหร่ |
|---|---|---|
| PR review | เปิด PR ถัดไป แล้ว `gh pr checks <n> --watch` จากนั้น `gh api repos/Slow-Inc/Kyron/pulls/<n>/reviews` author ต้องเป็น `opencode-agent[bot]`, `commit_id` ต้องเป็น head SHA และ summary ต้องลงท้ายด้วย `Verdict: <n> blocker, <n> major` | พิสูจน์แล้ว (ตรวจต่อทุก PR) |
| ไม่มี secret leak | log ของ job ต้องแสดง OIDC token, Console key และ App token เป็น `***` เท่านั้น | พิสูจน์แล้ว (ตรวจต่อเนื่อง) |
| ตัว gate เอง | เปิดใช้งานใน #2: ตั้ง `"requireOpenCodeReview": true` ใน `.claude/t4.json` (และยืนยันบน PR ถัดไปว่า `t4-opencode-gate` ปฏิเสธการ merge เมื่อไม่มี review ที่สะอาด) | เปิดใน PR #71 |

ตาราง troubleshooting: repo `xeno-skills`, `docs/agents/opencode-setup.md`
<!-- lang:end -->
