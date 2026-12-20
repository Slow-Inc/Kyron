# Team Knowledge

คลังความรู้และความจำการตัดสินใจของทีมพัฒนา ในรูปผู้ช่วยแบบ agentic ที่เข้าไปอยู่ในเครื่องมือที่ทีมใช้อยู่แล้ว (Discord, GitHub, Google Calendar, เอกสารประชุม) แทนที่จะขอให้ใครเปลี่ยนวิธีทำงาน

**สถานะ: ยังอยู่ขั้นวางแผน — ยังไม่มีโค้ดแอปพลิเคชัน** repo นี้มีนิยามผลิตภัณฑ์, master plan และ operating layer ของ agent ที่กำกับการทำงานใน repo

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
- `bun install` ติดตั้ง toolchain สำหรับตรวจเอกสารและ dependency ของ Phase 0 spikes
- `git config core.hooksPath .githooks` เปิด guard ของ git ครั้งเดียวต่อ clone (ตั้งใจให้เป็นแบบ opt-in)
- `bun run verify` ตรวจ Markdown (`docs:lint`) และรันชุดทดสอบ Phase 0 ทั้ง 6 ชุดใน `spikes/` (`test:opencode`, `test:discord`, `test:voice`, `test:github`, `test:calendar`, `test:providers`) ดู[เวอร์ชันและวิธีทดสอบ Phase 0](docs/VERSIONS.md)
- ทุกการเปลี่ยนแปลงผูกกับ GitHub issue และทุก PR ต้องอ้าง issue นั้น
