# Team Knowledge

คลังความรู้และความจำการตัดสินใจของทีมพัฒนา ในรูปผู้ช่วยแบบ agentic ที่เข้าไปอยู่ในเครื่องมือที่ทีมใช้อยู่แล้ว (Discord, GitHub, Google Calendar, เอกสารประชุม) แทนที่จะขอให้ใครเปลี่ยนวิธีทำงาน

**สถานะ: Phase 1 (G1 Core Foundation) — มีโครงสร้าง monorepo (`apps/api`, `apps/web`, `apps/desktop`, `packages/{config,contracts,database}`) พร้อม PostgreSQL RLS และ CI ครบ 7 checks**

## เอกสาร

| Path | คืออะไร |
|---|---|
| `docs/PoC.md` | ปัญหา ขอบเขต สถาปัตยกรรมภาพรวม และ flow สำหรับ demo — เอกสารต้นทาง |
| `docs/MASTER_PLAN_V1.0.md` | แผน implement: ขอบเขต, stack, contract, roadmap, gate ก่อนปล่อย |
| `docs/agents/` | วิธีทำงานใน repo นี้ — issue tracker, triage label, workflow, glossary ของโดเมน |
| `docs/OPEN-WORK-LEDGER.md` | ตอนนี้มีอะไรค้าง และงานแต่ละชิ้นอยู่สถานะไหน |
| `docs/adr/` | บันทึกการตัดสินใจและข้อตกลงการเขียน |
| `CLAUDE.md` | คู่มือการทำงานที่ agent อ่านตอนเริ่ม session |

## การทำงานใน repo นี้

repo นี้เป็น **agent-primary**: coding agent คือนักพัฒนาหลัก เอกสารข้างบนจึงเป็นคู่มือการทำงานของ agent ไม่ใช่เอกสารธุรการของทีม

- อ่าน `CLAUDE.md` ก่อน — เป็นที่มาของ session-start protocol
- `bun install` ติดตั้ง toolchain ของ monorepo (`apps/`, `packages/`, `spikes/` และ markdownlint)
- `git config core.hooksPath .githooks` เปิด guard ของ git ครั้งเดียวต่อ clone (ตั้งใจให้เป็นแบบ opt-in)
- `bun run verify` ตรวจ Markdown (`docs:lint`), Biome (`lint`), TypeScript (`typecheck`) และ Vitest (`test`) — สำหรับชุดทดสอบ Phase 0 spikes ใช้ `bun run test:spikes` ดู[เวอร์ชันและวิธีทดสอบ Phase 0](docs/VERSIONS.md)
- ทุกการเปลี่ยนแปลงผูกกับ GitHub issue และทุก PR ต้องอ้าง issue นั้น
