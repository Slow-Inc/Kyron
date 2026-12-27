<!-- lang:en -->
# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps each role to the label string installed on `Slow-Inc/Kyron`, then applies the **T4 delta**: the Type and Severity groups and the Component labels that pocock's vocabulary does not carry.

## Canonical roles — names unchanged

| Label in `mattpocock/skills` | Label in our tracker | Meaning |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | Maintainer needs to evaluate this issue |
| `needs-info` | `needs-info` | Waiting on the reporter for more information |
| `ready-for-agent` | `ready-for-agent` | Fully specified, ready for an AFK agent |
| `ready-for-human` | `ready-for-human` | Requires human implementation |
| `wontfix` | `wontfix` | Will not be actioned |

The two columns are equal on purpose: when a skill says "apply the AFK-ready triage label", use `ready-for-agent` — never a synonym.

### What each role means operationally

- **`needs-triage`** — the landing state for a new issue. A maintainer, or the OpenCode triage job, moves it to a `ready-for-*` role or to `wontfix`.
- **`needs-info`** — blocked on the reporter: no repro, no scope, no acceptance criteria. Do not start work while this is the role.
- **`ready-for-agent`** — fully specified: scope, acceptance criteria and change inventory are in the body, everything needed is inside the repo, and an unattended agent may pick it up and finish it.
- **`ready-for-human`** — needs a person: a decision, a review, credentials, consent, or an external side effect.
- **`wontfix`** — will not be actioned. Closed with the stated reason. The triage bot never applies it; a maintainer does.

An issue carries **exactly one** role at a time. A scoped issue waiting on a named blocker keeps its role and carries `## Blocked by #<n>` in the body — this repo has no `blocked` label.

OpenCode triage (`.github/workflows/opencode-triage.yml`) reads this file and adds one Component label and one role to a new issue, only when the issue has none. It never applies `wontfix`.

## T4 delta — Type

One or more per issue. Labels marked *installed* exist on the tracker today.

| Label | Use when |
| --- | --- |
| `bug` *(installed)* | Something is broken or behaves incorrectly. GitHub's default label, reused as-is: label names are case-insensitive, so `Bug` resolves to it. |
| `Feature` *(installed)* | New capability the product does not have. |
| `tech-debt` *(installed)* | Internal debt with no user-visible behaviour change. |
| `security` *(installed)* | Crosses a security or privacy boundary. Must also carry `critical` or `Major` — see Severity. |
| `Optimization` *(installed)* | Performance, cost or resource improvement. |
| `Cleanup` *(installed)* | Dead code, naming or structure, with no behaviour change. |
| `Test` *(installed)* | Test coverage, fixtures or test infrastructure. |

GitHub's default `enhancement` and `documentation` labels pre-date this vocabulary and no skill reads them. `Feature` is the Type label for new capability; `documentation` work carries the `docs` Component.

## T4 delta — Severity

One per `bug` issue and one per `security` issue.

| Label | Use when |
| --- | --- |
| `critical` *(installed)* | Blocks release, or breaks data or security integrity. |
| `Major` *(installed)* | Serious impact, with a workaround or a limited blast radius. |
| `Minor` *(installed)* | Low impact: cosmetic, or a rare edge case. |

**A `security` issue must be `critical` or `Major`.** A `Minor` security issue is not valid vocabulary: either the Type is wrong (the issue does not cross a trust boundary), or the severity understates it. Fix the label, not the rule.

## T4 delta — Component

Exactly one per issue: which part of the repo owns the work. The installed set is short on purpose.

- **Component** — one per issue: `ci`, `docs`. Must match the components list in .github/opencode/config.json; the setup script reads this line.

| Label | Owns |
| --- | --- |
| `ci` *(installed)* | CI, workflows, hooks and repo tooling |
| `docs` *(installed)* | Governance docs, plans and evidence |

`.github/opencode/config.json` `components` is the runtime list: `post.py` refuses a Component label outside it, so the OpenCode triage job can only apply a name that is in both that file and this table. Adding a Component is therefore a three-part change that has to stay in step:

1. add the name to `.github/opencode/config.json` `components` (owner: the `.github/**` change);
2. `gh label create <name> --color <hex> --description "Component: ..."`;
3. add its row to the table above.

The plan's future areas — `web`, `api`, `discord`, `worker`, `agent-runtime`, `mcp`, `knowledge`, `integrations` — get their own Component label this way when the code lands, not before. A vocabulary documented with no label and no config entry behind it reads as configured and is not.

## Conventions

- Every issue has at least one triage role, exactly one Component, and one Severity when its Type is `bug` or `security`.
- Type is one or more: a fix that is also tech-debt carries both `bug` and `tech-debt`.
- `Latent` and `Dormant` (the Lifecycle group in `t4-dev-workflow`) are **not installed**: no issue has needed them yet. Add them when the first latent defect is recorded; a `Latent` bug that activates becomes a normal `bug` issue with a Severity.
- When a label here and `.github/opencode/config.json` disagree, the config wins for what the bot can apply — then fix this file, because drift between the two is the defect.
<!-- lang:end -->

<!-- lang:th -->
<!-- markdownlint-disable MD025 -->

# Triage Labels (ภาษาไทย)

Skill ทั้งหลายพูดถึง triage role มาตรฐานห้าตัว ไฟล์นี้แมปแต่ละ role กับชื่อ label ที่ติดตั้งอยู่บน `Slow-Inc/Kyron` แล้วเติม **T4 delta**: กลุ่ม Type, Severity และ Component ที่ vocabulary ของ pocock ไม่มี

## Role มาตรฐาน — ชื่อไม่เปลี่ยน

| Label ใน `mattpocock/skills` | Label ใน tracker ของเรา | ความหมาย |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | maintainer ต้องประเมิน issue นี้ |
| `needs-info` | `needs-info` | รอข้อมูลเพิ่มเติมจากคนแจ้ง |
| `ready-for-agent` | `ready-for-agent` | ระบุครบแล้ว พร้อมให้ agent แบบ AFK ทำงาน |
| `ready-for-human` | `ready-for-human` | ต้องให้คนลงมือทำ |
| `wontfix` | `wontfix` | จะไม่ทำ |

สองคอลัมน์ตั้งใจให้เหมือนกัน: เมื่อ skill พูดว่า "apply the AFK-ready triage label" ให้ใช้ `ready-for-agent` — ห้ามใช้คำอื่นที่ความหมายใกล้กัน

### แต่ละ role หมายถึงอะไรในทางปฏิบัติ

- **`needs-triage`** — สถานะตั้งต้นของ issue ใหม่ maintainer หรือ job triage ของ OpenCode จะย้ายมันไปเป็น `ready-for-*` หรือ `wontfix`
- **`needs-info`** — ติดที่คนแจ้ง: ไม่มี repro ไม่มี scope ไม่มี acceptance criteria ห้ามเริ่มงานระหว่างที่ role ยังเป็นตัวนี้
- **`ready-for-agent`** — ระบุครบ: scope, acceptance criteria และ change inventory อยู่ใน body ทุกอย่างที่ต้องใช้อยู่ใน repo และ agent ที่ทำงานแบบไม่มีคนเฝ้าทำต่อจนจบได้
- **`ready-for-human`** — ต้องมีคน: ตัดสินใจ, review, credential, consent หรือ side effect กับระบบภายนอก
- **`wontfix`** — จะไม่ทำ ปิดพร้อมระบุเหตุผล bot triage ไม่เคยใส่ label นี้ คนเท่านั้นที่ใส่

issue หนึ่งมี role ได้ **ครั้งละหนึ่งตัวเท่านั้น** issue ที่ scope ชัดแล้วแต่รอ blocker ที่ระบุชื่อไว้ ให้คง role เดิมและใส่ `## Blocked by #<n>` ใน body — repo นี้ไม่มี label `blocked`

OpenCode triage (`.github/workflows/opencode-triage.yml`) อ่านไฟล์นี้ แล้วใส่ Component label หนึ่งตัวกับ role หนึ่งตัวให้ issue ใหม่ เฉพาะเมื่อ issue ยังไม่มี label พวกนี้เลย และไม่เคยใส่ `wontfix`

## T4 delta — Type

ใส่ได้มากกว่าหนึ่งต่อ issue · label ที่มี *(installed)* ต่อท้ายคือมีอยู่บน tracker จริงแล้ววันนี้

| Label | ใช้เมื่อ |
| --- | --- |
| `bug` *(installed)* | มีอะไรพังหรือทำงานผิด เป็น label มาตรฐานของ GitHub ที่ใช้ต่อเลย: ชื่อ label บน GitHub ไม่แยกตัวพิมพ์เล็กใหญ่ ดังนั้น `Bug` ก็ชี้มาที่ตัวนี้ |
| `Feature` *(installed)* | capability ใหม่ที่ผลิตภัณฑ์ยังไม่มี |
| `tech-debt` *(installed)* | หนี้ภายในที่ไม่เปลี่ยนพฤติกรรมที่ผู้ใช้เห็น |
| `security` *(installed)* | แตะ security หรือ privacy boundary ต้องมี `critical` หรือ `Major` คู่ด้วย — ดูหัวข้อ Severity |
| `Optimization` *(installed)* | ปรับ performance, cost หรือการใช้ resource |
| `Cleanup` *(installed)* | โค้ดตาย, naming หรือโครงสร้าง โดยพฤติกรรมไม่เปลี่ยน |
| `Test` *(installed)* | test coverage, fixture หรือโครงสร้างพื้นฐานของ test |

label `enhancement` และ `documentation` ที่ GitHub ให้มาแต่แรกมีมาก่อน vocabulary นี้ และไม่มี skill ไหนอ่าน label สองตัวนั้น `Feature` คือ Type label ของ capability ใหม่ ส่วนงานเอกสารใช้ Component `docs`

## T4 delta — Severity

หนึ่งตัวต่อ issue ที่เป็น `bug` และหนึ่งตัวต่อ issue ที่เป็น `security`

| Label | ใช้เมื่อ |
| --- | --- |
| `critical` *(installed)* | บล็อกการ release หรือทำลายความถูกต้องของ data/security |
| `Major` *(installed)* | กระทบหนัก แต่มี workaround หรือวงจำกัดการกระทบแคบ |
| `Minor` *(installed)* | กระทบน้อย: เรื่อง cosmetic หรือ edge case ที่เกิดน้อย |

**issue ที่เป็น `security` ต้องเป็น `critical` หรือ `Major`** issue `security` ที่เป็น `Minor` ไม่ใช่ vocabulary ที่ถูกต้อง: ไม่ก็ Type ผิด (เรื่องนี้ไม่ได้ข้าม trust boundary) ไม่ก็ประเมิน severity ต่ำเกินไป แก้ที่ label ไม่ใช่แก้ที่กฎ

## T4 delta — Component

หนึ่งตัวต่อ issue: งานนี้เป็นของส่วนไหนของ repo ชุดที่ติดตั้งตั้งใจให้สั้น

- **Component** — หนึ่งตัวต่อ issue: `ci`, `docs` · ต้องตรงกับรายการ components ใน .github/opencode/config.json เพราะ setup script อ่านบรรทัดนี้

| Label | ดูแลส่วนไหน |
| --- | --- |
| `ci` *(installed)* | CI, workflow, hook และเครื่องมือของ repo |
| `docs` *(installed)* | governance doc, plan และ evidence |

`.github/opencode/config.json` key `components` คือรายการที่ใช้ตอนรันจริง: `post.py` ปฏิเสธ Component label ที่ไม่อยู่ในรายการนี้ job triage ของ OpenCode จึงใส่ได้เฉพาะชื่อที่อยู่ทั้งในไฟล์นั้นและในตารางนี้ การเพิ่ม Component จึงเป็นการแก้สามจุดที่ต้องไปด้วยกัน:

1. เพิ่มชื่อใน `components` ของ `.github/opencode/config.json` (เจ้าของคือ change ที่แตะ `.github/**`)
2. `gh label create <name> --color <hex> --description "Component: ..."`
3. เพิ่มแถวในตารางข้างบน

พื้นที่ในอนาคตตาม plan — `web`, `api`, `discord`, `worker`, `agent-runtime`, `mcp`, `knowledge`, `integrations` — จะได้ Component label ของตัวเองด้วยวิธีนี้ตอนโค้ดลง ไม่ใช่ก่อนหน้านั้น vocabulary ที่เขียนไว้แต่ไม่มี label และไม่มี config รองรับ อ่านแล้วเหมือนตั้งค่าแล้ว แต่ไม่ใช่

## Conventions

- ทุก issue มี triage role อย่างน้อยหนึ่งตัว, Component หนึ่งตัวพอดี และ Severity หนึ่งตัวเมื่อ Type เป็น `bug` หรือ `security`
- Type ใส่ได้มากกว่าหนึ่ง: fix ที่เป็น tech-debt ด้วยใส่ทั้ง `bug` และ `tech-debt`
- `Latent` กับ `Dormant` (กลุ่ม Lifecycle ใน `t4-dev-workflow`) **ยังไม่ติดตั้ง**: ยังไม่มี issue ที่ต้องใช้ distinction นี้ เพิ่มเมื่อเจอ latent defect ตัวแรก และ `Latent` bug ที่ manifest ขึ้นมาแล้วจะกลายเป็น issue `bug` ปกติพร้อม Severity
- เมื่อ label ในไฟล์นี้กับ `.github/opencode/config.json` ไม่ตรงกัน config คือตัวที่กำหนดว่า bot ใส่ label อะไรได้ — แล้วแก้ไฟล์นี้ตาม เพราะการที่สองที่ไม่ตรงกันคือ defect
<!-- lang:end -->
