# KYRON · แผนงานบน GitHub

Tracking issue / แผนหลัก [#9](https://github.com/Slow-Inc/Kyron/issues/9)
[Master Plan §16](../MASTER_PLAN_V1.0.md) · [หลักฐาน Phase 0](../VERSIONS.md) · [ข้อกำหนดหน้าจอ](../design/README.md)

One plan → nine PRDs → 50 issues. IDs are local references. Each row maps to the matching Master Plan task.
A suffix splits one task into separate deliverables. GitHub tracks the hierarchy through native sub-issues.

แผนเดียวประกอบด้วย PRD 9 ฉบับและงานที่เสนอ 50 รายการ รหัสอ้างอิงในเครื่องตรงกับ Master Plan
อักษรท้ายแยกงานเดิมเป็นผลส่งมอบย่อย ใช้หมายเลข GitHub จริงและผูกงานด้วย sub-issues แล้ว

| PRD | Requirements / หน้าจอ | AFK | HITL |
| --- | --- | ---: | ---: |
| [G0 · ความพร้อมของระบบภายนอก](G0.md) | FR-01/02/06/13 | 1 | 5 |
| [G1 · สิทธิ์และแผนงาน](G1.md) | FR-07/11 · UI 01–04,08–09 | 7 | 0 |
| [G2 · หลักฐานจาก GitHub](G2.md) | FR-07/09/10 · UI 04,08–11 | 5 | 0 |
| [G3 · ถามตอบพร้อมแหล่งที่มา](G3.md) | FR-01/07/09/10/13 · UI 04,07–11 | 4 | 1 |
| [G4 · คลังความรู้และมติ](G4.md) | FR-05/12 · UI 12–14,19–20 | 4 | 1 |
| [G5 · การประชุมและบันทึกมติ](G5.md) | FR-02/03/04/05/12 · UI 14–15 | 5 | 2 |
| [G6 · การนัดหมาย](G6.md) | FR-06 · UI 06,16,18 | 4 | 1 |
| [G7 · แดชบอร์ดและการจัดการทีม](G7.md) | FR-07–12 · UI 01–20 | 3 | 1 |
| [G8 · หลักฐานก่อนส่งมอบ](G8.md) | FR-01–13 | 3 | 3 |

## Review rules / หลักเกณฑ์ตรวจแผน

- AFK (36) uses local fixtures or approved automation. HITL (14) requires human judgment, real provider access or consent.
  AFK ใช้ข้อมูลจำลองหรือระบบอัตโนมัติที่อนุมัติแล้ว HITL ต้องมีคนตรวจ ให้สิทธิ์ หรือให้ความยินยอม
- P0-01 and P0-02 have local evidence. P0-03 has live Discord evidence. Avoid duplicate implementation tickets.
  P0-01 และ P0-02 มีผลในเครื่อง P0-03 มีผลจริงใน Discord จึงไม่นำมาสร้างเป็นงานใหม่
- P0-04 still needs live verification. P0-05a can run independently. P0-06b (G0 scope) was approved on 2026-12-14 ([VERSIONS.md](../VERSIONS.md#p0-06b-การตัดสินขอบเขต-g0)).
  P0-04 ยังรอทดสอบจริง เริ่ม P0-05a ได้แยกกัน ส่วน P0-06b (ขอบเขต G0) อนุมัติแล้วเมื่อ 2026-12-14 ([VERSIONS.md](../VERSIONS.md#p0-06b-การตัดสินขอบเขต-g0))
- Dependencies are technical prerequisites. Preserve the release gates in Master Plan §16 even when implementation can overlap.
  การพัฒนาอาจทำคู่กันได้ แต่ต้องตรวจเกณฑ์แต่ละระยะตามแผนหลัก G4 คือ Core MVP ส่วน G8 คือจุดตัดสินการส่งมอบเต็มรูปแบบ
- Design decisions after 24.18 and pages 05–20 remain proposals pending review.
  ข้อออกแบบหลัง 24.18 และหน้า 05–20 ยังต้องตรวจทาน ไม่ถือว่าอนุมัติแล้ว

## First TDD proposal / แผนทดสอบแรก P0-05a

Use a local GitHub webhook receiver and a read-only sandbox PR view. Configure an installation and repository allowlist outside the payload.
No live credentials, public endpoint or writes to GitHub are needed for this slice.

เสนอให้ใช้ตัวรับ webhook ในเครื่องและมุมมอง PR จำลองแบบอ่านอย่างเดียว กำหนด installation และ repo ที่อนุญาตนอกข้อมูลขาเข้า
ไม่ต้องใช้กุญแจจริง เปิดปลายทางสาธารณะ หรือเขียนข้อมูลกลับ GitHub

1. Valid signed delivery → one visible PR update. เหตุการณ์ที่ลงลายเซ็นถูกต้องเปลี่ยน PR ที่แสดงหนึ่งครั้ง
2. Changed body or missing signature → reject without any change. แก้เนื้อหาหรือขาดลายเซ็นแล้วข้อมูลเดิมต้องคงอยู่
3. Different installation or repository → no exposed data. ข้ามขอบเขตแล้วต้องไม่แสดงข้อมูล
4. Replayed delivery ID → no duplicate update. ส่งรหัสเดิมซ้ำแล้วไม่เกิดการอัปเดตซ้ำ
