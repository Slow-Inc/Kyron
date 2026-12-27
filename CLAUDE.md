# CLAUDE.md — Team-Knowledge

> คู่มือการทำงานของ agent ใน repo นี้ อ่านตอนเริ่ม session ทุกครั้ง ไฟล์นี้คือสัญญา ไม่ใช่บทสรุป — ถ้ามันขัดกับ intuition ของคุณ ให้ถือไฟล์นี้ก่อน จนกว่าจะมีคนแก้มันอย่างตั้งใจ
>
> ภาษา: เอกสารโปรเจกต์เป็น**ไทยเป็นหลัก** · identifier / path / command / label / commit message / code เป็นอังกฤษ (รายละเอียดใน §ภาษา)

## repo นี้คืออะไร

Agentic Team Knowledge Assistant — คลังความรู้และความจำการตัดสินใจของทีมพัฒนา ในรูป Discord bot (ถาม-ตอบสถานะงาน, บันทึกประชุมแบบ passive, decision memory, จัดนัด) บวก web dashboard โดยมี OpenCode เป็น AI runtime

**สถานะ: Phase 1 (G1 Core Foundation)** — โครงสร้าง monorepo (`apps/{api,web,desktop}`, `packages/{config,contracts,database}`) พร้อม PostgreSQL RLS, ADR 0002 และ CI ครบชุดแล้ว

แหล่งความจริง 2 ชั้น: `docs/PoC.md` คือขอบเขตต้นฉบับ · `docs/MASTER_PLAN_V1.0.md` คือแผน implement (§15 โครงสร้าง repo, §16 ลำดับงาน)

## Session-start read protocol

1. ไฟล์นี้
2. `docs/OPEN-WORK-LEDGER.md` — มีอะไรค้าง และแต่ละงานอยู่สถานะไหน
3. `Obsidian-Team-Knowledge/Home.md` — vault index ของสิ่งที่ session ก่อนตัดสินใจไว้
4. issue ที่จะหยิบมาทำ — **issue คือแหล่งความจริงของ "จะทำอะไร"** todo ใน session ไม่ใช่
5. skill `using-t4` — แผนที่ routing ของตระกูล T4
6. skill `karpathy-guidelines` ครั้งเดียวต่อ session

อย่าเริ่มแก้โค้ด/เอกสารจาก ledger อย่างเดียว: เทียบ ledger กับ issue ก่อนเลือกงาน

## ค่าเริ่มต้นถาวร (standing defaults)

### `using-t4` เป็นค่าเริ่มต้นถาวร ไม่ใช่ pointer

invoke แล้ว **re-route ทุก phase boundary**: เขียนโค้ดเสร็จ → `simplify` · ก่อน merge → `code-review` + `scrutinize` · แตะ auth/token/secret → `security-review` · implement เสร็จ → `verify`

**การเช็คตอนต้นงานไม่ปลดล็อก trigger ที่เกิดทีหลัง** ("a check at task start does not discharge a later trigger")

### Delegation

ถ้ามี `clink` back-end ที่เรียกได้ (Claude Code + PAL MCP — **ใน DSH session นี้เรียกไม่ได้**) ให้ `clink-subagents` เป็นค่าเริ่มต้นของการ delegate เพราะ context ของ orchestrator คือทรัพยากรที่ขาดแคลน แต่มีสองข้อที่ไม่ผ่อน: **ตรวจทุกอย่างที่ subagent รายงานกลับมา** (รายงานคือ hypothesis จนกว่าจะเช็ค) และ **ห้าม delegate การ verify ขั้นสุดท้ายหรือการเปลี่ยนที่ข้าม trust boundary**

`clink-masteragent` **ไม่ถูก wire** ใน repo นี้: คำถามว่าจะโหลดมันแบบไหนยังไม่ได้ถูกตอบสำหรับ repo นี้ และค่าปริยายที่เขียนไว้เมื่อไม่มีคำตอบคือ "ไม่ wire" — จะเปิดเมื่อ developer สั่งเท่านั้น

### Memory

`t4-agent-memory` ดูแล ledger / ship log / vault · `t4-engineering-records` ดูแล ADR / post-mortem / impact register เมื่อถึง tier นั้น · งานที่เกิดกลาง session และไม่ควรหาย ต้องได้แถวใน ledger (และ issue ถ้าไม่เล็ก)

## หลักวิศวกรรม (สรุปสั้น — รายละเอียดอยู่ใน skill)

- **Evidence before verdict** — `fixed` / `works` / `passes` / `safe` / `done` ต้องมีคำสั่งที่รัน ผลที่เห็น หรือ `file:line` ที่อ่าน มาด้วยเสมอ ไม่มีหลักฐานให้เขียนเป็น hypothesis
- **Root cause before fix** — reproduce → trace path จริง → falsify → แล้วค่อยเสนอ fix
- **TDD บังคับ** สำหรับ feature และ bugfix
- **PRD → issues → PR** — ไม่มี PR ที่ไม่อ้าง issue
- framework/version ที่ไม่มาตรฐาน → อ่าน vendored docs ก่อน ไม่ใช่ความจำ
- **Bun** เป็น package manager (`bun.lock`, `bunx`) — ตราบใดที่ repo ยังไม่มี workspace อื่นที่ใช้ lockfile คนละตัว
- **Records ต้องเป็น index ที่เชื่อได้** — `file:line`, commit SHA, เขียนเฉพาะสิ่งที่ validated แล้ว
- **ถ้าต้องข้ามกฎ ต้องมี proof** ที่ตรวจได้ (ไม่ใช่คำว่า "เล็ก" / "น่าจะไม่เกี่ยว")

## โครงสร้าง repo ตอนนี้

```text
.claude/                  # hooks layer (marker + hooks + settings)
.githooks/                # guards layer (pre-push + 3 guards)
.github/                  # CI (t4-verify) + dependabot + OpenCode bundle
apps/                     # api, web, desktop
packages/                 # config, contracts, database, mcp-tools, opencode-client
spikes/                   # Phase 0 spikes และชุดทดสอบ
scripts/                  # utility scripts ของ repo
tests/                    # ชุดทดสอบระดับ repo และ CI guard unit tests (tests/ci)
docs/
├── OPEN-WORK-LEDGER.md   # งานที่ยังเปิดอยู่
├── PoC.md                # ขอบเขตต้นฉบับ
├── MASTER_PLAN_V1.0.md   # แผน implement
├── RUNBOOK_SETUP.md      # คู่มือตั้งค่าระบบและรันงาน
├── VERSIONS.md           # หลักฐานและการตัดสินใจ Phase 0
├── RELEASE_EVIDENCE.md   # หลักฐานการทดสอบก่อนส่งมอบ
├── planning/             # แผนงาน GitHub และ PRD (G0–G8)
├── design/               # ข้อกำหนดหน้าจอและ QA checklist
├── reports/              # รายงานและ post-mortem
├── agents/               # issue tracker / triage labels / workflow / domain glossary
└── adr/                  # บันทึกการตัดสินใจ
Obsidian-Team-Knowledge/  # memory vault (Home.md + notes)
PRODUCT.md                # ขอบเขตและเป้าหมายของผลิตภัณฑ์
DESIGN.md                 # แนวทางออกแบบระบบ
CLAUDE.md                 # ไฟล์นี้
DONE.md                   # ship log
package.json              # workspace root และสคริปต์หลัก
```

## คำสั่งที่ใช้จริง

| คำสั่ง | ทำอะไร |
|---|---|
| `bun install` | ติดตั้ง toolchain ของ monorepo (`apps/`, `packages/`, `spikes/`, markdownlint) |
| `bun run docs:lint` | markdown lint ทั้ง repo ตาม `.markdownlint-cli2.jsonc` |
| `bun run verify` | รัน `docs:lint`, `lint` (Biome), `typecheck` (tsc) และ `test` (Vitest) |
| `bun run build` | build `@kyron/api`, `@kyron/web` และ `@kyron/desktop` |
| `bun run worker` | เปิด worker งานเบื้องหลัง ดูสถานะที่ `http://127.0.0.1:4001/health` (`docs/RUNBOOK_SETUP.md`) |
| `bun --filter @kyron/desktop dist` | สร้างตัวติดตั้ง Windows ที่ `apps/desktop/release/` |
| `bun run test:spikes` | รันชุดทดสอบ Phase 0 spikes ทั้ง 6 ชุด |
| `git config core.hooksPath .githooks` | เปิด guard ของ git ครั้งเดียวต่อ clone |
| `gh pr checks <n> --watch` | รอ CI |
| `python3 -I -m unittest discover -s tests/ci -p "test_*.py"` | test ของ script ใน CI (รันใน `guards`) |

CI `.github/workflows/t4-verify.yml` รันครบทั้ง `docs`, `guards` (รวม `tests/ci`), `lint`, `typecheck`, `test` และ `build` บนทุก pull request และ `opencode-review.yml` รัน `opencode-gate` (#75) — **ห้ามเพิ่ม CI job ที่รัน script ที่ไม่มีอยู่** check ที่แดงตลอดสอนให้ทุกคนมองข้าม check ที่แดง

## อะไรถูกบังคับจริง เทียบกับอะไรเป็นวินัย

| ชั้น | บังคับอะไร | ขอบเขต |
|---|---|---|
| `.claude/hooks/` (PreToolUse) | `gh pr create` ที่ไม่อ้าง issue · git อันตราย (`reset --hard`, force-push, `clean -f`, `branch -D`) · ก่อน `gh pr merge` รัน `verify` เอง · `t4-opencode-gate` (เปิดอยู่) | เฉพาะ Claude Code และเฉพาะคำสั่งที่ hook เห็นเป็น tool call |
| `.githooks/pre-push` | issue reference · tree budget (25 tracked / 50 untracked) · `T4-Gates:` trailer ครบ 5 gate · `wip/*` เป็น escape hatch | ทุก agent และทุกคนบน clone นี้ — แต่เป็น opt-in ต่อ clone (`core.hooksPath`) |
| CI required checks บน `main` | `docs` (markdown lint) + `guards` (issue reference + gate ledger + `tests/ci` unit tests) + `opencode-gate` (OpenCode merge gate, #75) | ทุกคน รวมถึงคน merge บนเว็บ — ruleset `T4 main gate` (`id 29153481`) + classic branch protection: ห้าม push ตรง, force-push, ลบ branch · เหตุผลที่ใช้สองชั้นอยู่ใน ADR 0001 |
| OpenCode reviewer | review จากโมเดลที่สองบนทุก PR + merge gate | review โพสต์จริงแล้ว · **สวิตช์ gate เปิดแล้ว** (`requireOpenCodeReview: true`) — บล็อก merge จนกว่า review ที่ head สุดท้ายจะได้ `Verdict: 0 blocker, 0 major` |
| ไม่ได้บังคับด้วยเครื่อง | TDD order · ความลึกของการ review · คุณภาพการแปลไทย | วินัยของ agent |

## ภาษา

- **Chat / report / status update: ไทย** — คนอ่านคือ developer ไทย ใช้คำอังกฤษเฉพาะ identifier และคำที่ developer ใช้เอง
- **เอกสารโปรเจกต์: ไทยเป็นหลัก** (`README.md`, `CLAUDE.md`, `docs/**` prose) — `README.en.md` เป็น mirror
- **Governed docs** (`docs/agents/**`, และ `CONTEXT.md` / `PRODUCT.md` / `UBIQUITOUS_LANGUAGE.md` เมื่อถูกสร้าง) ใช้ convention `<!-- lang:en/th -->` + mirror เต็ม ไม่ใช่สรุป
- **Tracker bodies** (issue / PRD / PR) เป็น bilingual EN + TH เต็มความลึกเท่ากัน
- **Identifier, path, command, flag, label, branch, ฟังก์ชัน, error string: อังกฤษและ byte-exact** — ห้ามแปล
- **Commit message: อังกฤษ** ตาม conventional commits + trailer `T4-Gates:`
- **Code และ inline comment: อังกฤษ**

## รายงานให้ developer

สรุปเป็นไทยเป็นก้อนเดียวต่อรอบงาน ไม่ ping ทีละขั้น: ทำอะไรเสร็จ · อะไรยังไม่เสร็จ · อะไร verified ด้วยคำสั่งไหน · อะไรเป็น hypothesis · งานถัดไป

เรื่องที่ต้องตัดสินใจและเป็นของ developer (ไม่ใช่ของ agent) → **park** แล้วรวมใน digest เดียว ไม่หยุดถามกลางงาน ถ้ามีหลายเรื่องให้ตัดสิน ให้ถามครั้งเดียวเป็นชุด

## Agent skills

### Issue tracker

GitHub Issues บน `Slow-Inc/Kyron` ผ่าน `gh` — ดู `docs/agents/issue-tracker.md`

### Triage labels

ห้า triage role มาตรฐาน (`needs-triage` · `needs-info` · `ready-for-agent` · `ready-for-human` · `wontfix`) + กลุ่ม Component / Type / Severity — ดู `docs/agents/triage-labels.md`

### Domain docs

single-context: glossary อยู่ `docs/agents/domain.md`, ADR อยู่ `docs/adr/`

### UI

ก่อนแก้ `apps/web` หรือหน้าจอของ `apps/desktop` อ่าน `docs/design/AGENTS.md` และตรวจตาม `docs/design/QA.md` ก่อนส่งงาน

## ตัดสินใจไว้แล้ว / ช่องว่างที่รู้ตัว

- **Tier: Seed** — memory layer มาก่อน, `PRODUCT.md` สร้างแล้วใน Phase 0 ส่วน `CONTEXT.md` / `UBIQUITOUS_LANGUAGE.md` สร้างเมื่อมีคำหรือการตัดสินใจระดับแอปพลิเคชันจริง
- **CI ต้องทำงานจริง** — `.github/workflows/t4-verify.yml` รัน `docs`, `guards`, `lint`, `typecheck`, `test`, `build` และ `opencode-review.yml` รัน `opencode-gate` (#75); หลัง Phase 1 merge จะเพิ่ม `lint`/`typecheck`/`test`/`build` เข้า ruleset `T4 main gate`
- **OpenCode reviewer และ merge gate เปิดใช้งานแล้ว** (#2) — Console service account 2 ตัว, repo variable 2 ตัว และ GitHub App พร้อม; review จาก `opencode-agent[bot]` โพสต์จริงแล้ว (ลำดับรอบและ run id อยู่ใน `DONE.md` และ `docs/agents/opencode-setup.md`) และ `requireOpenCodeReview: true` ถูกเปิดใช้งานใน `.claude/t4.json` · ระวัง `OpenCode stalled` จาก watchdog ซึ่งโพสต์ notice แทน review (ดู `docs/agents/opencode-setup.md`)
- **Bundled markdown ของ OpenCode ถูกยกเว้นจาก lint** เพราะต้อง byte-identical กับ upstream
- **Skill ใน harness (ไม่ใช่ของ repo)** — superpowers ติดตั้งแล้ว และ `to-prd` / `to-issues` / `setup-matt-pocock-skills` ถูกเปิดให้ model เรียกได้ในเครื่องนี้ (upstream ตั้ง `disable-model-invocation: true` ไว้) สถานะนี้ไม่ติดไปกับ repo
