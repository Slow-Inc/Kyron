<!-- lang:en -->
# Issue tracker: GitHub

Issues, PRDs and specs for this repo live as GitHub issues on **`Slow-Inc/Kyron`**. Use the `gh` CLI for every tracker operation.

- **Repo:** `Slow-Inc/Kyron` — public, issues enabled, `gh` installed and authenticated.
- **Default branch:** `main` — the source of truth for code, PR and issue state.
- **Triage vocabulary:** the five canonical roles plus the T4 delta (Type / Severity / Component), defined in `docs/agents/triage-labels.md`.

## Conventions

| Operation | Command |
|---|---|
| Create | `gh issue create --title "..." --body-file <file>` — use a file, or a heredoc, for a multi-line body |
| Read | `gh issue view <number> --comments` |
| List | `gh issue list --state open --json number,title,body,labels --jq '...'`, with `--label` and `--state` filters |
| Comment | `gh issue comment <number> --body-file <file>` |
| Label | `gh issue edit <number> --add-label "<label>"` / `--remove-label "<label>"` |
| Close | `gh issue close <number> --comment "<reason + evidence>"` |

`gh` infers the repo from `git remote -v` inside the clone; pass `--repo Slow-Inc/Kyron` when running outside it.

## Language: bilingual bodies (English + Thai)

Every issue body, PRD body and PR description is **bilingual**:

- **Title**: English, conventional-commit style (`fix(<scope>): ...`).
- **Body**: each section in English, then a mirrored Thai version — a `## สรุปภาษาไทย` section covering the whole body, or `EN / TH` paired paragraphs per section for a long document.
- **The Thai mirrors the English at the same depth** — same detail, sentence count, bullets and tables. `สรุป` is not a summary; never shorten or omit.
- Code identifiers, filenames, labels, log excerpts and acceptance-criteria checkboxes stay English inside the Thai text. The Thai explains them; it never translates them.
- Review-reply comments may be English-only. Anything a teammate reads in order to *decide* gets both languages.

`docs/agents/*` and the other governed docs use the same full-mirror rule inside one file, with `<!-- lang:en -->` and `<!-- lang:th -->` markers.

## Pull requests as a request surface

**PRs as a request surface: no.** Pull requests are not a triage queue in this repo — the `/triage` skill reads issues only, and feature requests arrive as issues. Flip the flag in this section only if external PRs become an intake channel; `/triage` then runs PRs through the same labels and states with the `gh pr` equivalents.

## Hierarchy: plan → PRD → issues

Parenthood is a native GitHub **sub-issue** edge, not a `## Parent` heading — a heading cannot be queried, and GitHub cannot report what a plan produced from it.

- A **plan** gets a tracking issue; the reviewable artifact stays its markdown file in `docs/planning/`, and the issue body links the file. Two artifacts, one link each way.
- A **PRD** (one per epic) is a sub-issue of its plan's tracking issue.
- An **issue** (one per deliverable) is a sub-issue of its PRD.

Create the edge with the child's numeric **database id** (not its `#number`, not its `node_id`):

```bash
# parent issue: 42, child issue: 57
child_id=$(gh api repos/Slow-Inc/Kyron/issues/57 --jq .id)
gh api --method POST repos/Slow-Inc/Kyron/issues/42/sub_issues -F sub_issue_id="$child_id"
```

Three properties of the tree that mislead if unknown:

- **`sub_issues_summary` counts direct children only.** A plan at 0% may have every slice done — never read a plan's percentage as slice progress.
- **A child has exactly one parent.** Where a slice serves two, it belongs under the one that decomposed it; the other reference stays prose.
- **`## Blocked by` stays prose.** A sub-issue expresses decomposition, not ordering, and GitHub has no native dependency edge. The ordering lives in the child's body as `## Blocked by #<n>`, and an issue is unblocked when every blocker is closed.

## When a skill says "publish to the issue tracker"

Create a GitHub issue on `Slow-Inc/Kyron` — not a markdown file under `.scratch/`.

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number> --comments`, then read its labels and body. The body is the current scope; comments are history.

## Issue lifecycle

- Every code change maps to one issue that is authored by us or carries `ready-for-agent`.
- Keep the **body** current — not just the comments — as scope and state change. The body is what the next agent and the triage job read.
- Close with a stated reason: completed with evidence, cancelled, duplicate, `wontfix`, or stale. Never close silently, and never leave finished work open.
- Work discovered mid-session gets an issue when it is non-trivial, plus a row in the open-work ledger, so it does not vanish into prose.
<!-- lang:end -->

<!-- lang:th -->
<!-- markdownlint-disable MD025 -->

# Issue tracker: GitHub (ภาษาไทย)

Issue, PRD และ spec ของ repo นี้อยู่ใน GitHub issues บน **`Slow-Inc/Kyron`** ใช้ `gh` CLI กับทุก operation ของ tracker

- **Repo:** `Slow-Inc/Kyron` — public, เปิด issues, ติดตั้ง `gh` และ authenticate ไว้แล้ว
- **Default branch:** `main` — source of truth ของสถานะ code, PR และ issue
- **Triage vocabulary:** ห้า role มาตรฐาน บวก T4 delta (Type / Severity / Component) นิยามอยู่ใน `docs/agents/triage-labels.md`

## Conventions

| Operation | Command |
|---|---|
| Create | `gh issue create --title "..." --body-file <file>` — ใช้ไฟล์หรือ heredoc เมื่อ body หลายบรรทัด |
| Read | `gh issue view <number> --comments` |
| List | `gh issue list --state open --json number,title,body,labels --jq '...'` พร้อม filter `--label` และ `--state` |
| Comment | `gh issue comment <number> --body-file <file>` |
| Label | `gh issue edit <number> --add-label "<label>"` / `--remove-label "<label>"` |
| Close | `gh issue close <number> --comment "<reason + evidence>"` |

ใน clone `gh` เดา repo จาก `git remote -v` เอง ถ้ารันนอก clone ให้ใส่ `--repo Slow-Inc/Kyron`

## Language: body สองภาษา (English + Thai)

ทุก issue body, PRD body และ PR description ต้องเป็น **bilingual**:

- **Title**: ภาษาอังกฤษ แบบ conventional-commit (`fix(<scope>): ...`)
- **Body**: แต่ละ section เป็นภาษาอังกฤษ แล้วตามด้วย Thai mirror — ใช้ section `## สรุปภาษาไทย` ครอบทั้ง body หรือจับคู่ `EN / TH` ต่อ section สำหรับเอกสารยาว
- **Thai ต้อง mirror English ที่ depth เดียวกัน** — รายละเอียดเท่ากัน จำนวนประโยคเท่ากัน bullet และตารางเท่ากัน `สรุป` ไม่ใช่การย่อ ห้ามตัดหรือละ
- Code identifier, ชื่อไฟล์, label, log excerpt และ checkbox ของ acceptance criteria คงเป็นภาษาอังกฤษในเนื้อหาไทย ภาษาไทยอธิบายสิ่งนั้น ไม่แปลตัว identifier
- Comment ที่ตอบ review เป็นภาษาอังกฤษล้วนได้ แต่สิ่งที่ทีมใช้อ่านเพื่อ *ตัดสินใจ* ต้องมีทั้งสองภาษา

`docs/agents/*` และ governed doc อื่นใช้กฎ full-mirror เดียวกันภายในไฟล์เดียว ด้วย marker `<!-- lang:en -->` และ `<!-- lang:th -->`

## Pull requests เป็น request surface

**PRs as a request surface: no.** Pull request ไม่ใช่คิว triage ของ repo นี้ — skill `/triage` อ่านเฉพาะ issue และ feature request เข้ามาทาง issue เท่านั้น เปิด flag ใน section นี้เฉพาะเมื่อ external PR กลายเป็นช่องทางรับงานจริง ตอนนั้น `/triage` จึงจะวิ่ง PR ผ่าน label และ state ชุดเดียวกันด้วยคำสั่ง `gh pr`

## ลำดับชั้น: plan → PRD → issues

ความเป็นพ่อแม่กันคือ **sub-issue** ของ GitHub ไม่ใช่ heading `## Parent` — heading ถูก query ไม่ได้ และ GitHub รายงานไม่ได้ว่า plan หนึ่งสร้างอะไรออกมา

- **plan** มี tracking issue ของตัวเอง ส่วน artifact ที่ใช้อ่านจริงยังเป็นไฟล์ markdown ใน `docs/planning/` และ body ของ issue ลิงก์ไปที่ไฟล์นั้น สอง artifact ลิงก์หากันคนละทาง
- **PRD** (หนึ่งต่อหนึ่ง epic) เป็น sub-issue ของ tracking issue ของ plan
- **issue** (หนึ่งต่อหนึ่ง deliverable) เป็น sub-issue ของ PRD

สร้าง edge ด้วย numeric **database id** ของ child (ไม่ใช่ `#number` และไม่ใช่ `node_id`):

```bash
# parent issue: 42, child issue: 57
child_id=$(gh api repos/Slow-Inc/Kyron/issues/57 --jq .id)
gh api --method POST repos/Slow-Inc/Kyron/issues/42/sub_issues -F sub_issue_id="$child_id"
```

สามคุณสมบัติของ tree ที่ถ้าไม่รู้จะเข้าใจผิด:

- **`sub_issues_summary` นับเฉพาะ child โดยตรง** plan ที่ขึ้น 0% อาจมี slice เสร็จครบแล้ว — อย่าอ่านเปอร์เซ็นต์ของ plan เป็นความคืบหน้าของ slice
- **child มี parent ได้คนเดียว** ถ้า slice หนึ่งตอบสองงาน ให้อยู่ใต้ตัวที่แตกมันออกมา ส่วนอีกอันอ้างอิงด้วย prose
- **`## Blocked by` ยังเป็น prose** sub-issue แสดงการแตกงาน ไม่ใช่ลำดับการทำ และ GitHub ไม่มี dependency edge แบบ native ลำดับจึงอยู่ใน body ของ child เป็น `## Blocked by #<n>` และ issue จะ unblock เมื่อ blocker ทุกตัวถูกปิด

## เมื่อ skill บอกว่า "publish to the issue tracker"

ให้สร้าง GitHub issue บน `Slow-Inc/Kyron` — ไม่ใช่ไฟล์ markdown ใต้ `.scratch/`

## เมื่อ skill บอกว่า "fetch the relevant ticket"

รัน `gh issue view <number> --comments` แล้วอ่าน label กับ body · body คือ scope ปัจจุบัน ส่วน comment คือประวัติ

## Issue lifecycle

- ทุก code change ผูกกับ issue หนึ่งตัวที่เราเขียนเองหรือมี label `ready-for-agent`
- อัปเดต **body** ให้ตรงเสมอ ไม่ใช่แค่ comment เมื่อ scope หรือสถานะเปลี่ยน body คือสิ่งที่ agent ถัดไปและ job triage อ่าน
- ปิดพร้อมระบุเหตุผล: completed พร้อม evidence, cancelled, duplicate, `wontfix` หรือ stale ห้ามปิดเงียบ ๆ และห้ามปล่อยงานที่เสร็จแล้วค้างเปิด
- งานที่เจอระหว่าง session ให้เปิด issue เมื่อมันไม่เล็ก และเพิ่มแถวใน open-work ledger เพื่อไม่ให้หายไปใน prose
<!-- lang:end -->
