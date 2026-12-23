# Post-Mortem: การป้องกัน owner, ตัวตนผู้ตรวจ, ร่างของสมาชิก และการทำดัชนี passage (#100)

- **วันที่:** 2026-12-23
- **ขอบเขต:** ข้อบกพร่องสี่ข้อบน `main` ที่ `e6de355`
- **Issue / PR:** #100 / #101

## สรุป

การตรวจซ้ำหลัง Phase 5–8 พบข้อบกพร่องสี่ข้อในชั้น API และฐานข้อมูล: ถอด owner คนสุดท้ายได้ผ่าน route เก่า, บันทึกการอนุมัติในชื่อคนอื่นได้, สมาชิกทั่วไปสร้างร่างการตัดสินใจไม่ได้ และไฟล์เล็กที่มีย่อหน้าจำนวนมากทำให้ API ค้าง ทุกข้อทำซ้ำได้ก่อนแก้ และมี regression test ใน `apps/api/src/security-hardening.test.ts`

## สาเหตุและการแก้

1. **ถอด owner คนสุดท้ายผ่าน route เก่า (`apps/api/src/app.ts`, `packages/database/src/access.ts`)**
   - **สาเหตุ:** `/members/:targetUserId/revoke` เรียก `revokeProjectMembership` ซึ่งเป็น `UPDATE` ตรงๆ ส่วนการป้องกัน owner ถูกเพิ่มทีหลังเฉพาะใน `revokeTeamMember` ของ route `/team/members/...` โดยไม่ได้ย้าย route เก่าตาม และ RLS อนุญาตให้ maintainer แก้แถวของ owner ได้
   - **การแก้:** route เก่าเรียก `revokeTeamMember` และลบ `revokeProjectMembership` ออก จึงเหลือทางถอดสมาชิกทางเดียว
   - **การยืนยัน:** maintainer → owner ได้ `403`, owner คนสุดท้ายได้ `400` และ owner ถอด owner คนอื่นหรือตัวเองได้ `200` เมื่อยังมี owner เหลือ
2. **บันทึกการอนุมัติในชื่อคนอื่น (`packages/database/src/decisions.ts`, `meetings.ts`)**
   - **สาเหตุ:** `reviewerId` มาจาก request และถูกตรวจแค่ว่าเป็นสมาชิกที่ยังใช้งานอยู่ ไม่ได้เทียบกับผู้ใช้ที่ล็อกอิน
   - **การแก้:** `assertReviewerIsActor` บังคับให้ `reviewerId` เป็นผู้ใช้ที่ล็อกอินอยู่ ทั้งการยืนยัน การแทนที่ และการตรวจรายงานประชุม
   - **การยืนยัน:** การส่งชื่อคนอื่นได้ `400` และสถานะเดิมไม่เปลี่ยน
3. **สมาชิกทั่วไปสร้างร่างไม่ได้ (`packages/database/src/decisions.ts`)**
   - **สาเหตุ:** `SELECT ... FOR UPDATE` บน `projects` ต้องผ่าน UPDATE policy (`projects_manager_update`) ด้วย RLS จึงซ่อนแถวจาก `member` และโค้ดตีความว่าไม่มีสิทธิ์เข้าถึงโปรเจกต์ ส่วนใน `supersedeDecision` คำสั่งเดียวกันไม่ได้ล็อกอะไรเลยสำหรับ `member` โดยไม่มี error
   - **การแก้:** ใช้ `pg_advisory_xact_lock` ต่อโปรเจกต์แทน
   - **การยืนยัน:** `member` ได้ `201`, `viewer` ได้ `403` และ test ยืนยันว่า lock ของโปรเจกต์นั้นถูกถืออยู่แล้วทุกครั้งที่อ่านเลข revision ล่าสุด
4. **ไฟล์เล็กทำให้ API ค้าง (`packages/database/src/document-search.ts`)**
   - **สาเหตุ:** `indexRevisionPassages` รัน `INSERT` ทีละ passage โดยไม่จำกัดจำนวน ขณะที่ขีดจำกัดเดิมนับเฉพาะขนาดไฟล์
   - **การแก้:** จำกัด 5,000 passages ต่อ revision และบันทึกทั้งหมดด้วย `INSERT ... SELECT FROM unnest(...)` คำสั่งเดียว
   - **การยืนยัน:** 5,000 passages ได้ `201`, 5,001 ได้ `400` โดยไม่บันทึกอะไร ส่วนเวลาของ 5,000 passages ลดจาก 3,786 ms เหลือ 215 ms โดยวัดครั้งเดียวในเครื่องที่พัฒนา ด้วยการเรียก `uploadDocumentRevision` บน PGlite กับเนื้อหา `"a\n\n".repeat(5000)` (15 KB) จึงเป็นค่าอ้างอิงคร่าวๆ ไม่ใช่ benchmark

## ทำไมถึงหลุดมาได้

- test ของ owner guard เรียกเฉพาะ route ใหม่ ส่วน test ของ route เก่าถอดเฉพาะ `member`
- test เดิมและข้อมูลตัวอย่างอนุมัติแทนคนอื่นอยู่แล้ว พฤติกรรมที่ผิดจึงดูเหมือนตั้งใจ
- test ของการตัดสินใจสร้างร่างด้วย owner เท่านั้น จึงไม่เคยผ่านเส้นทาง RLS ของ `member`
- test ของเอกสารใช้ไฟล์ที่มีไม่กี่ย่อหน้า

## สิ่งที่ยังไม่ได้ยืนยัน

- test ใช้ PGlite ซึ่งรันทีละ query จึงพิสูจน์ได้ว่ามีการถือ lock แต่ยังไม่ได้จำลองการสร้างร่างพร้อมกันบน PostgreSQL server จริง
