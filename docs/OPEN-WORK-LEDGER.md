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

**Tier:** Seed (`t4-project-bootstrap`) · กำลังติดตั้ง operating layer และยัง**ไม่มีโค้ด product** —
`apps/` กับ `packages/` ยังไม่เกิด; สิ่งที่บอกหน้าตา layout ที่จะได้มีอยู่ที่เดียวคือ
`docs/MASTER_PLAN_V1.0.md` §15

---

## Track 1 — Bootstrap (ปิดแล้ว)

| รายการ | สถานะ | Gate | งานถัดไป |
|---|---|---|---|
| **#1 `chore(bootstrap): install T4 operating layer and OpenCode reviewer`** — hooks `.claude/`, guards `.githooks/`, check `docs` ใน CI, OpenCode bundle, memory layer ชุดนี้ (`docs/OPEN-WORK-LEDGER.md`, `DONE.md`, `Obsidian-Team-Knowledge/`), `docs/agents/**`, `docs/adr/`, `CLAUDE.md` | ✅ merge แล้ว | PR #3 (squash merge 2026-12-10) · issue #1 ปิดแล้ว · `docs` + `guards` เขียวและถูกบังคับบน `main` | ไม่มี · record การ ship อยู่ใน `DONE.md` |

## Track 2 — CI และ integration ภายนอก

| รายการ | สถานะ | Gate | งานถัดไป |
|---|---|---|---|
| **Code CI checks** — check ที่ required วันนี้คือ `docs` (markdownlint-cli2 ผ่าน `bun run docs:lint`, config `.markdownlint-cli2.jsonc`) และ `guards` (`check-issue-ref` + `check-gate-ledger`); เพิ่ม job `lint` / `typecheck` / `test` / `build` จริงใน `.github/workflows/t4-verify.yml` แล้วใน P1-01 (#25) | ✅ รอเปิด required บน `main` | P1-01 (#25) ติดตั้ง `apps/{api,web}` + `packages/{config,contracts}` พร้อม `bun run verify` (`docs:lint` + `lint` + `typecheck` + `test`) และ `bun run build` เขียวแล้ว | หลัง merge PR เข้า `main` ให้อัปเดต required checks บน ruleset `T4 main gate` เพิ่ม `lint` / `typecheck` / `test` / `build` |
| **#2 ขั้นตอนภายนอกของ OpenCode** — (1) ติดตั้ง OpenCode GitHub App บน `Slow-Inc/Team-Knowledge` (`https://github.com/apps/opencode-agent`, *Only select repositories*); (2) สร้าง OpenCode Console service account สองตัว — `Team-Knowledge PR Review` (Runs from **Pull requests**) และ `Team-Knowledge Automation` (Runs from branch `main`) — Console ผูกแต่ละตัวกับ id ของ repository นี้ (`1490569026`); (3) เก็บ client ID ของทั้งสองไว้เป็น repository variable `OPENCODE_PR_CLIENT_ID` และ `OPENCODE_AUTOMATION_CLIENT_ID`; (4) พิสูจน์ว่า `opencode-agent[bot]` โพสต์ review ที่ head SHA ของ PR จริง; (5) พลิก `"requireOpenCodeReview": true` ใน `.claude/t4.json` | 🟢 เหลือพลิก gate | ณ 2026-12-10: สร้าง Console service account แล้วทั้งสองตัว (`Team-Knowledge PR Review` = Pull requests, `Team-Knowledge Automation` = branch `main`) และตั้ง repo variable แล้วทั้งคู่ (`gh variable list` มีค่า `sk_…` ซึ่งเป็น credential ID ไม่ใช่ secret) · GitHub App ครอบ repo นี้แล้ว (ยืนยันทางอ้อม: review โพสต์ได้ในชื่อ `opencode-agent[bot]` เท่านั้นที่จะทำได้ผ่าน App token) · review โพสต์แล้วหลายรอบและรอบสุดท้ายสะอาด — `0 blocker, 0 major` ที่ `7fad0ab` · ลำดับรอบและ run id ทั้งหมดอยู่ใน `DONE.md` (แหล่งเดียว) · เหลือพลิก `requireOpenCodeReview` | ตัวติดตามคือ **#2** · ขั้นถัดไปเหลือข้อเดียว: พลิก `requireOpenCodeReview` ใน PR ของมันเอง หลัง review ที่ head สุดท้ายของ PR นั้นสะอาด · ห้ามพลิกก่อนมีหลักฐาน |
| **[ADR 0001](adr/0001-required-checks-mechanism.md) — บังคับ required checks บน `main`** — rule `pull_request` ของ ruleset API ถูกปฏิเสธ 422 บน repo นี้ จึงใช้ ruleset `T4 main gate` (`id 29153481`: deletion, non_fast_forward, required checks) เสริมด้วย classic branch protection (required PR, strict, block force-push/deletion, conversation resolution) | ✅ | ยืนยันด้วย `gh api repos/Slow-Inc/Team-Knowledge/rulesets` และ `gh api repos/Slow-Inc/Team-Knowledge/branches/main/protection` เมื่อ 2026-12-10 · check contexts `docs` + `guards` | เมื่อ GitHub รับ rule `pull_request` ให้รวมเป็น ruleset เดียวแล้ว supersede ADR 0001 · **ทดสอบแล้ว 2026-12-10:** `git push origin HEAD:main` ถูกปฏิเสธ `Changes must be made through a pull request` (exit 1) |

## Track 3 — Governance และ product

| รายการ | สถานะ | Gate | งานถัดไป |
|---|---|---|---|
| **Lazy governance docs** — `CONTEXT.md`, `PRODUCT.md`, `UBIQUITOUS_LANGUAGE.md` **ตั้งใจไม่ให้มี** ที่ tier Seed | 🟡 | สร้างเมื่อมีคำหรือการตัดสินใจที่ลงตัวจริง ไม่ใช่ก่อนหน้านั้น (ตาราง tier ของ `t4-project-bootstrap`) | พอมีคำที่ตกลงได้หรือ decision ที่ accept ครั้งแรก ค่อยเขียน doc ตอนนั้น ด้วยคำของโปรเจกต์นี้เอง (Discord Q&A, decision memory, API readiness, feature owner); อย่า scaffold ไฟล์ governance เปล่า ๆ ตอนนี้ |
| **Dependabot exemption ใน `guards`** — job `guards` รันเสมอ แต่ข้าม `check-issue-ref` / `check-gate-ledger` เมื่อ `github.event.pull_request.user.login == 'dependabot[bot]'` (PR ที่ bot สร้างฝั่ง server ไม่มี issue ref/trailer ตามธรรมชาติ) | ✅ | **ทดสอบแล้ว 2026-12-10:** PR #4 (`actions/checkout` bump) rebase แล้วที่ head `364dc73b` → `docs` pass และ `guards` pass (run `48451192590`) | ไม่มี · ถ้าในอนาคต Dependabot เปลี่ยนชื่อผู้สร้าง ให้แก้ predicate ที่ job `env` จุดเดียว |
| **Upstream patch: reviewer รองรับ `CONTRIBUTOR`** — `.github/workflows/opencode-review.yml` ถูก patch ให้รับ `author_association: CONTRIBUTOR` (ค่าที่ event ของ repo นี้รายงานให้ owner) ซึ่งเป็น local divergence ไฟล์เดียวจาก bundle `xeno-skills` | 🟢 | `setup-opencode.sh --force` จะทับ patch นี้; หลักฐานว่าจำเป็น: debug run `48441288056`, review จริง run `48441582113` | เปิด PR/issue ที่ `xenodeve/xeno-skills` ให้รับ `CONTRIBUTOR` ในเงื่อนไข reviewer แล้วดึง bundle ใหม่ — หลัง upstream merge จึงลบ patch ท้องถิ่นนี้ |
| **Product implementation** — `apps/{web,api,discord-bot,worker,agent-runtime}` + `packages/{contracts,database,core,opencode-client,mcp-tools,integrations,knowledge-engine,ui,config}` ตาม `docs/MASTER_PLAN_V1.0.md` §15 และ [ADR 0002](adr/0002-standalone-app-and-provider-registry.md) (Standalone App + Capability-based Provider Registry) | 🚧 | **G0 อนุมัติแล้วเมื่อ 2026-12-14** ([#24](https://github.com/Slow-Inc/Kyron/issues/24) · [VERSIONS.md](VERSIONS.md#p0-06b-การตัดสินขอบเขต-g0)) · **P1-01 [#25](https://github.com/Slow-Inc/Team-Knowledge/issues/25), P1-02 [#26](https://github.com/Slow-Inc/Team-Knowledge/issues/26), P1-03 [#27](https://github.com/Slow-Inc/Team-Knowledge/issues/27), P1-06 [#28](https://github.com/Slow-Inc/Team-Knowledge/issues/28), และ P1-04a [#29](https://github.com/Slow-Inc/Team-Knowledge/issues/29) เสร็จแล้ว** (Features/Tasks + 1-level subtasks + optimistic version + foreign owner guard ภายใต้ RLS) | [#9](https://github.com/Slow-Inc/Kyron/issues/9) [แผนงาน](planning/README.md) · **งานถัดไป: P1-04b [#30](https://github.com/Slow-Inc/Team-Knowledge/issues/30) (กำหนดแผน API: endpoint, environment, owner)** · ข้อยกเว้นจาก G0 ที่ยังห้ามเปิดใช้ก่อนผ่านเกณฑ์: Embedding (ก่อน G4) และ Discord Voice [#19](https://github.com/Slow-Inc/Kyron/issues/19) + STT (ก่อน G5) |

---

## แผนบริหารงาน

**Phase 0 — merge PR bootstrap · เสร็จแล้ว (PR #3, 2026-12-10).** session ใหม่มีกฎให้อ่านแล้ว
(`CLAUDE.md` + `docs/agents/**`) และ merge ครั้งแรกผ่าน check `docs` + `guards` จริง

**Phase 1 — ขั้นตอนภายนอกของ OpenCode (#2) · เกือบจบ.** Console service account 2 ตัว, repo variable 2 ตัว
และ GitHub App พร้อม; review จาก `opencode-agent[bot]` โพสต์จริงแล้วสองรอบ · เหลือพลิก `requireOpenCodeReview`
ใน PR ของมันเอง หลัง review ที่ head สุดท้ายของ PR นั้นสะอาด

**Phase 2 — product implementation เริ่มที่ Phase 0 / P0-01 ของ `docs/MASTER_PLAN_V1.0.md` §16**
ไม่ใช่ที่ tree ของ repository ใน §15 · check `docs` จะถูกอัปเกรดเป็น check โค้ดสี่ตัวจริงตอนที่
package แรกเกิด
