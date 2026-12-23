# Architecture Decision Records

ADR แต่ละตัวบันทึก **การตัดสินใจสำคัญหนึ่งเรื่องที่ย้อนกลับยาก**: context ที่บังคับให้ต้องตัดสินใจ,
สิ่งที่เลือก, ทางเลือกที่แพ้, และผลที่ตามมา · เป้าหมายคือให้ maintainer คนถัดไป — คนหรือ agent —
กู้ *ทำไม* กลับมาได้โดยไม่ต้องรื้อหาใหม่จากโค้ด

ADR บันทึกการตัดสินใจที่**มีผลบังคับใช้อยู่แล้ว** (สะท้อนอยู่ในโค้ดหรือในแผนที่ตกลงกันไว้ชัดเจน)
เว้นแต่ status ของมันจะบอกเป็นอย่างอื่น · ADR ที่เล่าเจตนาซึ่งโค้ดยังไม่สะท้อน แย่กว่าไม่มี ADR
เพราะมันอ่านเหมือนมีอำนาจทั้งที่ผิด

record พวกนี้พูดถึง **repository นี้**: ตัว Team-Knowledge assistant ถูกสร้าง, กำหนดขอบเขต และ
ดูแลอย่างไร · ไม่ใช่ decision memory ที่ assistant เก็บไว้ให้ผู้ใช้ของมัน

## Index (ดัชนี)

ตารางข้างล่างคือ index ของ ADR ที่บันทึกไว้จริง · เพิ่มแถวเมื่อ decision ถูกบันทึกแล้วเท่านั้น
อย่าเพิ่มแถวให้ decision ที่ยังไม่ได้ตัดสิน

| # | Title | Area | Status |
|---|-------|------|--------|
| [0001](0001-required-checks-mechanism.md) | บังคับ required checks บน `main` ด้วย classic branch protection เสริม ruleset | Infra | `Accepted (2026-12-10) — implemented` |
| [0002](0002-standalone-app-and-provider-registry.md) | Standalone App พร้อม Capability-based Provider Registry | Data / Backend | `Accepted (2026-12-19) — implemented` |
| [0003](0003-desktop-app-opens-the-web-app.md) | แอป desktop เปิดเว็บ KYRON ตัวเดียวกัน | Frontend | `Accepted (2026-12-23) — implemented` |

<!-- Format example only — NOT a recorded decision, do not treat as history.
     แถวมีหน้าตาแบบนี้:

| [0001](0001-example-decision-title.md) | Short decision title | Backend | Accepted |

     แถวที่ superseded ถูกทำเครื่องหมายตรงที่เดิม ไม่ลบทั้งแถว:

| [0001](0001-example-decision-title.md) | Short decision title | Backend | **Superseded by 0002** |
-->

## Conventions (ข้อตกลง)

### Filename and number (ชื่อไฟล์และหมายเลข)

- ไฟล์: `docs/adr/NNNN-kebab-title.md` — เลขสี่หลักเติมศูนย์ข้างหน้า, ขีดกลาง, แล้วตามด้วยชื่อ
  แบบ kebab-case สั้น ๆ (`0007-use-webhook-over-polling.md`)
- หมายเลขคือ identity ของ decision และ**ห้ามนำกลับมาใช้ซ้ำหรือเปลี่ยนเลขอีกครั้งเมื่อ merge แล้ว**
  · หมายเลขต้องไม่ซ้ำกันใน**ทุก branch** ไม่ใช่แค่บน `main`
- วิธีหาเลขว่างตัวถัดไป ให้ list ชื่อไฟล์ ADR ทุกไฟล์ที่เข้าถึงได้จากทุก branch หรือ PR แล้วเอา
  ค่ามากสุดบวกหนึ่ง:

  ```sh
  git log --all --format= --name-only -- 'docs/adr/*.md' | sort -u
  ```

- PR สองตัวอาจเลือกเลขเดียวกันได้ · เมื่อเกิดเรื่องนั้น PR ที่ merge **ทีหลัง** ต้องเปลี่ยนเลข ADR
  ของตัวเองก่อน merge; ADR ที่ merge ไปแล้วห้ามถูกแก้เพื่อเปิดที่ให้

### Body (เนื้อ ADR)

body ของทุก ADR เรียงตามนี้:

1. บรรทัดหัวข้อ: `# ADR NNNN — Full decision title`
2. บล็อก bullet: **Status**, **Area**, **Related**
3. `## Context` (บริบท) — แรงที่เข้ามา: ปัญหา, ข้อจำกัด, หลักฐานที่เห็น
4. `## Decision` (การตัดสินใจ) — เลือกอะไร ระบุให้ชัด โดยยึดกับโค้ดที่มีอยู่จริงตอนนี้
5. `## Alternatives considered` (ทางเลือกที่พิจารณาแล้ว) — แต่ละทางเลือกแพ้เพราะอะไร
6. `## Consequences` (ผลที่ตามมา) — ข้อดี, ข้อเสีย/ข้อจำกัด, งานที่ต้องตามต่อ

`docs/adr/template.md` คือโครงที่ให้ copy ไปใช้; อย่าเขียน body ขึ้นมาใหม่ตั้งแต่ศูนย์

### Status vocabulary (ชุดค่า status)

| Status | Meaning |
|---|---|
| `Accepted (YYYY-MM-DD) — implemented` | มีผลบังคับใช้ และโค้ดสะท้อนมันแล้ว |
| `Accepted (YYYY-MM-DD) — impl pending #NNN` | มีผลบังคับใช้, implementation ติดตามที่ issue นั้น |
| `Accepted (YYYY-MM-DD) — planned` | ตกลงกันและผูกพันแล้ว แต่ยังไม่มี implementation |
| `Superseded by NNNN` | ไม่มีผลบังคับใช้แล้ว · body ยังอยู่เหมือนเดิมไม่ถูกแตะ |

คอลัมน์ `Status` ใน index ใส่ค่าเดียวกัน โดย `Superseded` ทำเป็นตัวหนา

### Area

`Backend`, `Frontend`, `Infra`, `Data` หรือ `Process` ครอบ decision ส่วนใหญ่ได้; เพิ่ม area ใหม่
เฉพาะตอนที่ไม่มีตัวไหนเข้าข่ายจริง ๆ และให้สะกดเหมือนกันตลอดทั้ง index

## Rules for writing one (กฎตอนเขียน)

- **หนึ่ง decision, หนึ่ง ADR.** ถ้าฉบับร่างมีสอง decision ให้แยก
- **การล้ม decision เก่าไม่ใช่การแก้มัน.** เขียน ADR ใหม่ แล้วทำเครื่องหมายตัวเก่าว่า
  `Superseded by NNNN` · ข้อความเดิมคือประวัติ; การลบมันทิ้งคือ failure mode
- **ยึดทุกข้อกล่าวอ้างกับโค้ดที่มีอยู่จริงตอนนี้.** อ้างจุดที่บังคับใช้ — `path/to/file.ts:42`,
  ชื่อฟังก์ชันหรือ symbol, commit SHA ที่ทำให้เกิด · ระหว่างที่ repository นี้ยังไม่มี implementation
  ให้อ้าง issue number หรือ section ของแผนที่ตรึงข้อจำกัดไว้ (`docs/MASTER_PLAN_V1.0.md`, section N)
  แล้วค่อยเพิ่ม citation ของโค้ดเมื่อโค้ดมี
- **ห้ามกุหลักฐาน.** ถ้าตัวเลขไหนไม่ได้วัด ให้เขียน `not measured` · ถ้าทางเลือกไหนไม่ได้ถูก
  ประเมินจริงจัง ให้บอกตามนั้น
- **เขียนแบบไม่กล่าวโทษใคร และใช้ active voice.** บรรยายข้อจำกัด ไม่ใช่บรรยายคน
- **เก็บข้อความเต็มไว้ที่เดียว.** ไฟล์ ADR ถือ decision; แถวใน index เป็น pointer ไม่ใช่สรุปที่
  drift ได้
- **การเปลี่ยนแปลงเล็ก ๆ ไม่ต้องมี ADR.** PR description พอ · เก็บ ADR ไว้สำหรับ decision ที่
  ย้อนกลับยาก, rediscover แพง, หรือเป็นการบันทึก trade-off ด้าน quality/performance ไว้

## Related record types (record type ที่เกี่ยวข้อง)

Post-mortem, system-impact register และ bug-case catalog เป็น record **คนละแบบ**: มันบันทึกว่า
เกิดอะไรขึ้น ไม่ใช่ว่าตัดสินใจอะไร และอยู่ใต้ `docs/reports/` · พวกนี้ไม่ใช่ส่วนหนึ่งของ directory
นี้ และยังไม่ได้ติดตั้งใน repository นี้ · อย่าเปิด bug หรือ post-mortem ที่นี่
