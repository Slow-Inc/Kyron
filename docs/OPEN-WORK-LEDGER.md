# Open Work Ledger — แหล่งความจริงเดียวที่รวมไว้ (2026-12-10)

> อ่านไฟล์นี้ตอนเริ่ม session ก่อนแตะ repository · มันตอบคำถามเดียว:
> **อะไรยังเปิดอยู่ตรงนี้?** GitHub issue #1 เป็นแหล่งความจริงของงาน bootstrap ที่ติดตามอยู่ ·
> ledger นี้เป็น index สำหรับ discovery ที่เก็บของที่ไม่มี issue ครอบไว้ด้วย · งานไหนเสร็จแล้ว
> ให้อัปเดตทั้งแถวและ issue ของมัน · เจองานที่ยังไม่คุ้มจะเปิด issue ให้เพิ่มแถวไว้ อย่าให้มันหายไป
> ใน chat log
>
> ข้อเท็จจริงและการตัดสินใจถาวรอยู่ที่ memory vault `Obsidian-Team-Knowledge/` (เริ่มที่
> `Home.md`) · ไฟล์นี้เก็บงาน ไม่เก็บการตัดสินใจ

**สัญลักษณ์:** ✅ เสร็จแล้ว รอ merge · 🚧 กำลังทำ · 🟢 เริ่มได้เลยตอนนี้ · 🟡 ติด gate (ต้องมีคน,
credential หรือ layer อื่นก่อน) · 🔴 **UNTRACKED** (ไม่มี GitHub issue — เสี่ยงตกหล่นที่สุด)

**Tier:** Phase 1 (G1 Core Foundation) — มี monorepo (`apps/{api,web,desktop}`, `packages/{config,contracts,database}`) พร้อม PostgreSQL RLS, ADR 0002 และ CI ครบชุดแล้ว (อ้างอิง layout ใน `docs/MASTER_PLAN_V1.0.md` §15)

---

## Track 1 — Bootstrap (ปิดแล้ว)

| รายการ | สถานะ | Gate | งานถัดไป |
|---|---|---|---|
| **#1 `chore(bootstrap): install T4 operating layer and OpenCode reviewer`** — hooks `.claude/`, guards `.githooks/`, check `docs` ใน CI, OpenCode bundle, memory layer ชุดนี้ (`docs/OPEN-WORK-LEDGER.md`, `DONE.md`, `Obsidian-Team-Knowledge/`), `docs/agents/**`, `docs/adr/`, `CLAUDE.md` | ✅ merge แล้ว | PR #3 (squash merge 2026-12-10) · issue #1 ปิดแล้ว · `docs` + `guards` เขียวและถูกบังคับบน `main` | ไม่มี · record การ ship อยู่ใน `DONE.md` |

## Track 2 — CI และ integration ภายนอก

| รายการ | สถานะ | Gate | งานถัดไป |
|---|---|---|---|
| **Code CI checks** — `.github/workflows/t4-verify.yml` รัน `docs`, `guards` (`check-issue-ref` + `check-gate-ledger` + `tests/ci`), `lint`, `typecheck`, `test`, `build` และ `opencode-review.yml` รัน `opencode-gate` (#75) | ✅ เพิ่มครบใน PR #86 | `.claude/t4.json` `verify` ชี้ `bun run verify && bun run build` ตรงกับ CI แล้ว; รอเพิ่ม `lint`/`typecheck`/`test`/`build` เข้า ruleset `T4 main gate` หลัง PR #86 merge | หลัง PR #86 merge ให้เพิ่ม 4 checks เข้า `T4 main gate` ruleset |
| **#2 ขั้นตอนภายนอกของ OpenCode** — (1) ติดตั้ง OpenCode GitHub App บน repo นี้ (`https://github.com/apps/opencode-agent`, *Only select repositories*); (2) สร้าง OpenCode Console service account สองตัว (Pull requests + branch `main`); (3) เก็บ client ID ไว้เป็น repository variable `OPENCODE_PR_CLIENT_ID` และ `OPENCODE_AUTOMATION_CLIENT_ID`; (4) พิสูจน์ว่า `opencode-agent[bot]` โพสต์ review ที่ head SHA ของ PR จริง; (5) พลิก `"requireOpenCodeReview": true` ใน `.claude/t4.json` | ✅ merge แล้ว | PR #71 merge แล้ว · issue #2 ปิดแล้ว · Console service account 2 ตัว, repo variable 2 ตัว และ GitHub App พร้อม; `opencode-agent[bot]` โพสต์ review จริงที่ head SHA และเปิด `"requireOpenCodeReview": true` ใน `.claude/t4.json` บน `main` แล้ว (ลำดับรอบและ run id อยู่ใน `DONE.md` และ `docs/agents/opencode-setup.md`) | ไม่มี |
| **[ADR 0001](adr/0001-required-checks-mechanism.md) — บังคับ required checks บน `main`** — rule `pull_request` ของ ruleset API ถูกปฏิเสธ 422 บน repo นี้ จึงใช้ ruleset `T4 main gate` (`id 29153481`: deletion, non_fast_forward, required checks) เสริมด้วย classic branch protection (required PR, block force-push/deletion, conversation resolution; strict ปิดทั้งสองชั้นตั้งแต่ #88) | ✅ | ยืนยันด้วย `gh api repos/Slow-Inc/Team-Knowledge/rulesets` และ `gh api repos/Slow-Inc/Team-Knowledge/branches/main/protection` เมื่อ 2026-12-10 · check contexts `docs` + `guards` · เพิ่ม `opencode-gate` เมื่อ 2026-12-20 (#75) | เมื่อ GitHub รับ rule `pull_request` ให้รวมเป็น ruleset เดียวแล้ว supersede ADR 0001 · **ทดสอบแล้ว 2026-12-10:** `git push origin HEAD:main` ถูกปฏิเสธ `Changes must be made through a pull request` (exit 1) |

## Track 3 — Governance และ product

| รายการ | สถานะ | Gate | งานถัดไป |
|---|---|---|---|
| **Lazy governance docs** — `PRODUCT.md` สร้างแล้วใน Phase 0 ส่วน `CONTEXT.md` และ `UBIQUITOUS_LANGUAGE.md` ยังรอให้สถาปัตยกรรมลงตัวจริง | 🟡 | `PRODUCT.md` มีแล้ว; `CONTEXT.md` / `UBIQUITOUS_LANGUAGE.md` สร้างเมื่อมีคำหรือการตัดสินใจระดับแอปพลิเคชันจริง (ตาราง tier ของ `t4-project-bootstrap`) | เมื่อเริ่มโค้ดแอปพลิเคชันและคำศัพท์ลงตัว ค่อยเขียน `CONTEXT.md` และ `UBIQUITOUS_LANGUAGE.md` ด้วยคำของโปรเจกต์นี้เอง |
| **Dependabot exemption ใน `guards`** — job `guards` รันเสมอ แต่ข้าม `check-issue-ref` / `check-gate-ledger` เมื่อ `github.event.pull_request.user.login == 'dependabot[bot]'` (PR ที่ bot สร้างฝั่ง server ไม่มี issue ref/trailer ตามธรรมชาติ) | ✅ | **ทดสอบแล้ว 2026-12-10:** PR #4 (`actions/checkout` bump) rebase แล้วที่ head `364dc73b` → `docs` pass และ `guards` pass (run `48451192590`) | ไม่มี · ถ้าในอนาคต Dependabot เปลี่ยนชื่อผู้สร้าง ให้แก้ predicate ที่ job `env` จุดเดียว |
| **Upstream patch: reviewer รองรับ `CONTRIBUTOR`** — `.github/workflows/opencode-review.yml` ถูก patch ให้รับ `author_association: CONTRIBUTOR` (ค่าที่ event ของ repo นี้รายงานให้ owner) ซึ่งเป็น local divergence จุดแรกจาก bundle `xeno-skills` · จุดที่สองคือ job `opencode-gate` กับ `.github/opencode/merge-gate-check.sh` (#75) | 🟢 | `setup-opencode.sh --force` จะทับทั้งสอง patch; หลักฐานว่าจุดแรกจำเป็น: debug run `48441288056`, review จริง run `48441582113` · จุดที่สอง: run `50635014122` ที่ `opencode-gate` บล็อก PR #76 ด้วย 7 major | เปิด PR/issue ที่ `xenodeve/xeno-skills` ให้รับ `CONTRIBUTOR` ในเงื่อนไข reviewer และให้ bundle มี job `opencode-gate` แล้วดึง bundle ใหม่ — หลัง upstream merge จึงลบ patch ท้องถิ่นทั้งสอง |
| **Product implementation** — `apps/{web,api,discord-bot,worker,agent-runtime}` + `packages/{contracts,database,core,opencode-client,mcp-tools,integrations,knowledge-engine,ui,config}` ตาม `docs/MASTER_PLAN_V1.0.md` §15 | 🟢 | **G0 อนุมัติแล้วเมื่อ 2026-12-14** ([#24](https://github.com/Slow-Inc/Kyron/issues/24) · [VERSIONS.md](VERSIONS.md#p0-06b-การตัดสินขอบเขต-g0)): ผ่าน P0-01/02, P0-03 Discord, P0-05a–c GitHub/Calendar, และ P0-06a LLM (`opencode-go/deepseek-v4.1-flash`, 39/40) | [#9](https://github.com/Slow-Inc/Kyron/issues/9) [แผนงาน](planning/README.md) · **พร้อมเริ่ม Phase 1 ([G1](planning/G1.md))** · ข้อยกเว้นที่ยังห้ามเปิดใช้ก่อนผ่านเกณฑ์: Embedding (ก่อน G4 vector/hybrid search) และ Discord Voice [#19](https://github.com/Slow-Inc/Kyron/issues/19) + STT (ก่อน G5 บันทึกเสียงประชุม) |
| **มอบหมายผู้ตรวจการตัดสินใจ** — `docs/MASTER_PLAN_V1.0.md` §13.1 ให้ผู้ที่ถูกมอบหมายยืนยันการตัดสินใจได้ แต่ยังไม่มีระบบมอบหมาย developer เลือกไว้เมื่อ 2026-12-23 ให้เฉพาะ `owner` และ `maintainer` ยืนยันได้ก่อน และตรวจเฉพาะแหล่งอ้างอิงใน KYRON | 🟡 | รอ developer: ต้องยืนยันก่อนว่าต้องการระบบนี้ จึงยังไม่เปิด issue | developer ยืนยันว่าต้องการ แล้วเปิด issue |
| **[#104](https://github.com/Slow-Inc/Kyron/issues/104) AI จริงผ่าน OpenCode** — ตัวเชื่อม HTTP, การยกเลิกเมื่อผู้ใช้ปิดหน้า และ `bun run dev:ai` | ✅ merge แล้ว | ลองกับโมเดลจริงแล้วเมื่อ 2026-12-25 ([ผล](RELEASE_EVIDENCE.md)) · ยังไม่มี tool ให้โมเดลเรียก เพราะยังผูก grant กับ OpenCode session ไม่ได้ | ไม่มี · PR [#126](https://github.com/Slow-Inc/Kyron/pull/126) merge เมื่อ 2026-12-25 |
| **[#105](https://github.com/Slow-Inc/Kyron/issues/105) ซิงก์ GitHub จริงผ่าน GitHub App** | 🟢 | ผูกและซิงก์ repository จริงแล้วเมื่อ 2026-12-26 · ต้องตัดสินใจก่อนมี workspace ที่สอง เพราะทุก workspace ใช้ GitHub App ตัวเดียวกัน | PR [#137](https://github.com/Slow-Inc/Kyron/pull/137) merge แล้วเมื่อ 2026-12-26 · ตรวจเกณฑ์ที่เหลือใน issue |
| **[#106](https://github.com/Slow-Inc/Kyron/issues/106) ล็อกอินบนเว็บด้วย Supabase** | 🟢 | เข้าสู่ระบบจริงแล้วหนึ่งครั้งเมื่อ 2026-12-26 | PR [#137](https://github.com/Slow-Inc/Kyron/pull/137) merge แล้วเมื่อ 2026-12-26 · ตรวจเกณฑ์ที่เหลือใน issue |
| **[#107](https://github.com/Slow-Inc/Kyron/issues/107) Discord bot ที่ทำงานจริง** | 🟢 | ลองผูกบัญชีและถามตอบใน Discord จริงแล้ว · ยังไม่ได้ลองการ์ดนัดหมายจริง | PR [#129](https://github.com/Slow-Inc/Kyron/pull/129), [#132](https://github.com/Slow-Inc/Kyron/pull/132), [#134](https://github.com/Slow-Inc/Kyron/pull/134) และ [#138](https://github.com/Slow-Inc/Kyron/pull/138) merge แล้ว · ลองการ์ดนัดหมายใน Discord จริง |
| **[#130](https://github.com/Slow-Inc/Kyron/issues/130) ถอนสิทธิ์ของ role สาธารณะใน Supabase** — migration `0022_supabase_public_roles` | 🟡 | PR [#131](https://github.com/Slow-Inc/Kyron/pull/131) merge แล้วเมื่อ 2026-12-25 · ยังไม่ได้ตรวจกับโปรเจกต์ Supabase จริง | รัน `bun run db:migrate` กับโปรเจกต์จริง แล้วตรวจด้วยคำสั่งในหัวข้อ "Hosted Database (Supabase)" ของ [RUNBOOK_SETUP.md](RUNBOOK_SETUP.md) ก่อนเริ่ม #106 |
| **[#108](https://github.com/Slow-Inc/Kyron/issues/108) Worker ส่งงานจาก outbox** — migration `0024_background_jobs` | 🟢 | รัน migration `0024_background_jobs` บน Supabase จริงแล้ว (2026-12-28) · ยังไม่ได้เปิดและทดสอบ worker กับฐานข้อมูลจริง | PR [#146](https://github.com/Slow-Inc/Kyron/pull/146) merge แล้วเมื่อ 2026-12-27 · เปิดและทดสอบ worker ตาม [RUNBOOK_SETUP.md](RUNBOOK_SETUP.md) §5 |
| **[#109](https://github.com/Slow-Inc/Kyron/issues/109) Google Calendar จริง** | 🟢 | โค้ดผ่าน test ที่ใช้คำตอบจำลอง · ยังไม่ได้ลองอนุญาต จอง และเลิกเชื่อมกับ Google จริง | PR [#137](https://github.com/Slow-Inc/Kyron/pull/137) merge แล้วเมื่อ 2026-12-26 · ให้คนที่มีบัญชี Google ลองจริงหนึ่งรอบ |
| **[#110](https://github.com/Slow-Inc/Kyron/issues/110) Deploy ขึ้น staging** | 🟡 | รอ developer เลือก host และรอ #106 สำหรับทดสอบล็อกอิน | developer เลือก host · ย้าย `startRuntime` ออกจาก `spikes/opencode/fixture.mjs` ไปไว้กับ agent runtime ก่อนใช้บน host |
| **[#135](https://github.com/Slow-Inc/Kyron/issues/135) ฟอร์มเพิ่มข้อมูลบนเว็บ** | 🟢 | ยังสร้างโครงการบนเว็บไม่ได้ | PR [#136](https://github.com/Slow-Inc/Kyron/pull/136) merge แล้ว · การแก้ไขและลบอยู่ใน [#141](https://github.com/Slow-Inc/Kyron/issues/141) · การเพิ่มสมาชิกอยู่ใน [#139](https://github.com/Slow-Inc/Kyron/issues/139) |
| **[#139](https://github.com/Slow-Inc/Kyron/issues/139) เพิ่มสมาชิกบนเว็บด้วยอีเมล** | 🟢 | ระบบยังไม่ส่งอีเมลเชิญ และยังสร้างโครงการบนเว็บไม่ได้ | PR [#143](https://github.com/Slow-Inc/Kyron/pull/143) merge แล้วเมื่อ 2026-12-27 · แก้ข้อเล็กจากรีวิวรอบสุดท้าย |
| **[#140](https://github.com/Slow-Inc/Kyron/issues/140) หน้าเข้าสู่ระบบและสมัคร ด้วยอีเมล, Google, Microsoft และ GitHub** | 🟡 | ยังไม่ได้ลองกับผู้ให้บริการจริงและในแอป Windows จริง | PR [#147](https://github.com/Slow-Inc/Kyron/pull/147) merge แล้วเมื่อ 2026-12-27 · เจ้าของโปรเจกต์ Supabase สร้าง OAuth app และเปิดผู้ให้บริการตาม RUNBOOK_SETUP §4 แล้วลองเข้าสู่ระบบอย่างละหนึ่งครั้ง |
| **[#141](https://github.com/Slow-Inc/Kyron/issues/141) แก้ไขและลบฟีเจอร์ งาน และแผน API บนเว็บ** | ✅ merge แล้ว | PR [#144](https://github.com/Slow-Inc/Kyron/pull/144) merge แล้วเมื่อ 2026-12-27 และ test สองการเชื่อมต่อของการล็อกงานและแผน API บน PostgreSQL จริงเพิ่มครบใน PR [#149](https://github.com/Slow-Inc/Kyron/pull/149) (`7e46e4d`) · แก้ method หรือเส้นทางของแผน API ยังยึดหลักให้เพิ่มแผนใหม่ถ้าเป็นคนละเส้นทาง | ไม่มี |
| **[#142](https://github.com/Slow-Inc/Kyron/issues/142) ข้อเล็กจากรีวิวของ #137 และ #138** | 🟢 | ยังไม่ได้ลองถอนสิทธิ์กับบัญชี Google จริง | PR [#145](https://github.com/Slow-Inc/Kyron/pull/145) merge แล้วเมื่อ 2026-12-27 · ลองเปลี่ยนบัญชี Google จริงหนึ่งครั้ง |
| **[#148](https://github.com/Slow-Inc/Kyron/issues/148) ข้อเล็ก 25 ข้อจากรีวิวของ #143–#147** | ✅ merge แล้ว | PR [#149](https://github.com/Slow-Inc/Kyron/pull/149) merge แล้ว (`7e46e4d`, issue #148 ปิดแล้ว) · ผ่าน independent review และรัน migration `0025_final_scheduling_cards` กับ `0026_unique_lowercase_email` บน Supabase จริงแล้ว (2026-12-28) | ไม่มี |
| **เผยแพร่แอป Windows** — `apps/desktop` build ตัวติดตั้งได้แล้ว แต่ยังไม่มีไฟล์เผยแพร่ ปุ่มดาวน์โหลดบนเว็บจึงซ่อนอยู่ | 🟡 | รอ host จริง ([#110](https://github.com/Slow-Inc/Kyron/issues/110)) และ developer: ต้องอนุมัติการเผยแพร่ไฟล์ ใบรับรองสำหรับเซ็นชื่อ และโลโก้ (ไอคอนตอนนี้เป็นตัวชั่วคราว) | ทำตามหัวข้อ "Desktop App (Windows)" ของ [RUNBOOK_SETUP.md](RUNBOOK_SETUP.md) แล้วตั้ง `DESKTOP_DOWNLOAD_URL` |

---

## แผนบริหารงาน

**Phase 0 — merge PR bootstrap · เสร็จแล้ว (PR #3, 2026-12-10).** session ใหม่มีกฎให้อ่านแล้ว
(`CLAUDE.md` + `docs/agents/**`) และ merge ครั้งแรกผ่าน check `docs` + `guards` จริง

**Phase 1 — ขั้นตอนภายนอกของ OpenCode (#2) · เสร็จแล้ว (PR #71, issue #2 ปิดแล้ว).** Console service account 2 ตัว, repo variable 2 ตัว
และ GitHub App พร้อม; `opencode-agent[bot]` โพสต์ review จริงที่ head SHA แล้ว และตั้ง `"requireOpenCodeReview": true`
ใน `.claude/t4.json` บน `main` เรียบร้อย

**Phase 2 — product implementation เริ่มที่ Phase 0 / P0-01 ของ `docs/MASTER_PLAN_V1.0.md` §16**
ไม่ใช่ที่ tree ของ repository ใน §15 · check `docs` จะถูกอัปเกรดเป็น check โค้ดสี่ตัวจริงตอนที่
package แรกเกิด
