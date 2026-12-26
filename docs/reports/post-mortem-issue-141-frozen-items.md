# Post-Mortem: งานของคนที่ออกจากโครงการแก้ไม่ได้ และความพร้อมของ API ติดไปผิดสภาพแวดล้อม (#141)

- **วันที่:** 2026-12-27
- **ขอบเขต:** `packages/database` ที่ `ec4900a` พบระหว่างทำหน้าแก้ไขและลบข้อมูล
- **Issue:** [#141](https://github.com/Slow-Inc/Kyron/issues/141)

## สรุป

พบข้อบกพร่องสองข้อใน API ที่มีอยู่ก่อนแล้ว ข้อแรก ฟีเจอร์ งาน หรือแผน API ที่ผู้รับผิดชอบออกจากโครงการแล้วแก้อะไรไม่ได้เลย ข้อสอง แผน API ที่ย้ายสภาพแวดล้อมยังแสดงว่าพร้อม ทั้งที่ไม่มีหลักฐานของสภาพแวดล้อมใหม่ แก้ทั้งสองข้อแล้ว และมี test ใน `apps/api/src/item-edits.test.ts` ซึ่ง fail ก่อนแก้

## อาการ

1. `PATCH` งานที่ผู้รับผิดชอบถูกถอนสิทธิ์ด้วย `{ version, status: "done" }` ได้ `400` แม้ไม่ได้ส่ง `ownerId`
2. `PATCH` แผน API ที่ `ready` ใน `development` ด้วย `{ version, environment: "production" }` แล้วยังเป็น `ready`

## สาเหตุ

- `updateFeature`, `updateTask` และ `updateApiPlan` ส่ง `nextOwnerId` เข้า `assertActiveProjectOwner` ค่านี้เป็นผู้รับผิดชอบเดิมเมื่อคำขอไม่ได้เปลี่ยน จึงตรวจคนที่คำขอไม่ได้พูดถึง
- `updateApiPlan` ใช้ `input.readiness ?? current.readiness` เสมอ ส่วนการคำนวณความพร้อมจากหลักฐานเกิดเฉพาะตอนบันทึกหลักฐานใน `recordReadinessEvidence`

## การแก้

- ตรวจเฉพาะ `input.ownerId` การมอบหมายให้คนที่ออกไปแล้วยังได้ `400`
- `readProvenReadiness` ใน `packages/database/src/readiness.ts` คำนวณความพร้อมจากหลักฐานของสภาพแวดล้อมเดียว ใช้ทั้งตอนบันทึกหลักฐานและตอนเปลี่ยนสภาพแวดล้อม
- คำขอที่เปลี่ยนสภาพแวดล้อมพร้อมส่ง `readiness` มาด้วยได้ค่าตามหลักฐานเช่นกัน ส่วนการตั้ง `readiness` เองในสภาพแวดล้อมเดิมยังทำได้ตามที่ API ออกแบบไว้

## ทำไมถึงหลุดมาได้

test เดิมเปลี่ยนผู้รับผิดชอบหรือสถานะแยกกัน และผู้รับผิดชอบทุกคนใน test ยังอยู่ในโครงการ ไม่มี test ที่เปลี่ยนสภาพแวดล้อมของแผน

## การยืนยัน

- `changes an item whose owner has left the project, but gives them nothing new`
- `asks for new evidence when an API plan moves to another environment`

## งานต่อ

ถ้าแก้ method หรือเส้นทาง หลักฐานเดิมยังผูกกับแผนนั้น เพราะแยกไม่ได้ว่าเป็นการแก้คำผิดหรือเปลี่ยนเป็นคนละเส้นทาง ฟอร์มจึงบอกให้เพิ่มแผนใหม่ในกรณีหลัง
