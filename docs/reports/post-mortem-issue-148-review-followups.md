# Post-Mortem: ข้อเล็กจากรีวิวของ PR #143–#147 (#148)

- **วันที่:** 2026-12-27
- **ขอบเขต:** worker ส่งการ์ดนัดหมาย, ความไม่ซ้ำของอีเมลในฐานข้อมูล, ฟอร์มแก้ไขและลบงาน, หน้าเข้าสู่ระบบ, แอป Windows และคู่มือการติดตั้ง
- **Issue:** #148

## สรุป

รีวิวรอบสุดท้ายของ PR #143–#147 ผ่านแล้วแต่ทิ้งข้อเล็ก 25 ข้อที่เปลี่ยนพฤติกรรมบางกรณี เช่น การ์ดของคนที่ออกจากโครงการถูกลองส่งซ้ำถึง 8 ครั้ง, ฐานข้อมูลรับอีเมลซ้ำต่างตัวพิมพ์ใหญ่เล็กได้, ฟอร์มแก้ไขแจ้งว่าแสดงค่าล่าสุดแม้โหลดใหม่ไม่สำเร็จ, การลบแผน API พูดถึงงานย่อย, หน้าเข้าสู่ระบบค้างเมื่อเกิด error ที่ไม่คาดคิด และเสียชื่อที่ตั้งใหม่เมื่อเจอ `same_password` ตอนนี้แก้ครบทั้ง 25 ข้อพร้อมชุดทดสอบที่ล้มก่อนแก้

## อาการและสาเหตุ

- **การ์ดของคนที่ออกจากโครงการ (ข้อ 1):** `kyron_finish_card` ใน migration `0024` ไม่มี flag สำหรับความล้มเหลวถาวร (`is_final`) ทำให้ worker ลองส่งการ์ดซ้ำจนครบ 8 รอบ
- **อีเมลต่างตัวพิมพ์ในฐานข้อมูล (ข้อ 2):** ตาราง `users` มีแค่ unique constraint แบบแยกตัวพิมพ์ใหญ่เล็ก (`email text UNIQUE`) จึงพึ่งพาโค้ดแอปเพียงอย่างเดียว
- **ฟอร์มแก้ไข/ลบและล็อกงาน (ข้อ 14–17):** `workspace.refresh()` ไม่คืนผลว่าโหลดสำเร็จหรือไม่, `DeleteButton` ใช้ข้อความเดียวกันแม้ `seen.tasks === undefined`, `AddForm` ส่งทุกช่องถ้า `toRequest(start)` คืนข้อความผิดพลาด, และ `updateTask` ล็อก `"work"` ของทั้งโครงการแม้ไม่ได้ย้ายฟีเจอร์
- **หน้าเข้าสู่ระบบและแอป Windows (ข้อ 19–22, 24):** `SignIn.run` ไม่มี `try/finally`, `loadSignInOptions` ไม่มี timeout และไม่แสดงสถานะกำลังโหลด, `WorkspaceShell` แสดงหน้าเข้าสู่ระบบแวบหนึ่งก่อนอ่าน session จาก `sessionStorage`, และ `finishRegistration` ไม่ส่ง `PUT /auth/v1/user` เฉพาะชื่อเมื่อ Supabase ปฏิเสธ `same_password`

## การแก้

- เพิ่ม migration `0025_final_scheduling_cards` (`is_final` + อัปเดต `kyron_claim_due_card`, `kyron_finish_card`, `kyron_background_job_status`) และ `0026_unique_lowercase_email` (`users_email_lower_uidx` พร้อมรวมบัญชีซ้ำเดิมอย่างปลอดภัยโดยปิด-เปิด immutability trigger ชั่วคราวและรักษาสิทธิ์สูงสุด/ปฏิทินที่ยังเชื่อมต่ออยู่)
- ลด `findOrCreateUser` เหลือไม่เกิน 2 query, รวม helper `findActiveMembershipRole` และ `lockAdvisory`, ใช้ `SUPABASE_CALLBACK_PATH` ร่วมกันผ่าน `@kyron/config/secure-url`, และรวมหน้า OAuth callback เป็น `OAuthAnswerPage`
- ปรับ `AddForm`, `DeleteButton`, `updateTask`, `WorkspaceShell`, `SignIn`, `lib/sign-in.ts`, `browser-sign-in.ts`, `.env.example` และ `docs/RUNBOOK_SETUP.md` ครบทุกข้อใน #148

## วิธีที่พบ

agent ที่รีวิว PR #143–#147 และ independent reviewer รอบก่อน push เป็นผู้พบและรวบรวมไว้ใน issue #148

## การยืนยัน

- `packages/database/src/access.test.ts`, `pg-pool.test.ts`, `project-helpers.test.ts`
- `apps/api/src/worker.test.ts`, `start-worker.test.ts`, `worker-postgres.test.ts`, `item-edits.test.ts`, `security-hardening.test.ts`, `google-calendar.test.ts`, `auth.test.ts`
- `apps/web/src/components/followups-148.test.ts`, `workspace-shell.test.ts`, `google-answer.test.ts`, `supabase-answer.test.ts`
- `apps/desktop/src/main.test.ts`
- `bun run lint`, `bun run docs:lint`, `bun run typecheck`, `bun run build` และ CI เต็มชุดรวม PostgreSQL จริง
