# ADR 0002 — Standalone App พร้อม Capability-based Provider Registry

- **Status:** Accepted (2026-12-19) — implemented (`packages/database/migrations/0001_init_rls.up.sql`, `packages/database/src/schema.ts`, `packages/database/src/rls.test.ts`)
- **Area:** Data / Backend
- **Related:** [#26](https://github.com/Slow-Inc/Team-Knowledge/issues/26), [MASTER_PLAN_V1.0.md §4](../MASTER_PLAN_V1.0.md#4-architecture), [MASTER_PLAN_V1.0.md §19](../MASTER_PLAN_V1.0.md#19-future-expansion)

## Context (บริบท)

แผนเดิมใน `docs/MASTER_PLAN_V1.0.md` กำหนดแนวทาง Discord-first และกัน Microsoft Teams ออกจากขอบเขตเริ่มต้น
แต่ความต้องการใช้งานจริงของเจ้าของโปรเจกต์คือให้ KYRON เป็น **Standalone App** ที่ใช้งานหลักบนเว็บได้ด้วยตัวเอง
และเปิดให้ผู้ใช้กดเชื่อมต่อแอปภายนอกตามต้องการ (เช่น Discord, Microsoft Teams, Slack, GitHub, Google Calendar, Outlook)
แล้วเปิดใช้ฟังก์ชันตามความสามารถ (capability) ของแอปนั้นในขอบเขตของ workspace/project

หากออกแบบฐานข้อมูลตั้งแต่ P1-02 (`#26`) โดยผูกคอลัมน์เฉพาะ Discord ลงในตารางหลัก (เช่น `discord_user_id` ใน `users`
หรือแยกตารางเฉพาะค่ายโดยไม่มี registry กลาง) การเพิ่ม provider อื่นภายหลังจะต้องแก้ schema หลัก, RLS, และ domain service หลายจุด

## Decision (การตัดสินใจ)

1. **KYRON ทำงานเป็น Standalone App:** แกนหลัก (`apps/web`, `apps/api`, `packages/database`, `packages/contracts`, `OpenCode Go`)
   ใช้งานได้ครบวงจรโดยไม่บังคับให้ต่อ Discord หรือ provider ภายนอกก่อน
2. **Identity แยกตาม Provider:** แยกตาราง `users` ภายในของ KYRON ออกจาก `user_identities(user_id, provider, external_id)`
   เพื่อให้ผู้ใช้หนึ่งคนเชื่อมบัญชีได้หลายค่าย (Discord, Microsoft Entra ID, GitHub, Google, Slack) โดยไม่แก้ตาราง `users`
3. **Capability-based Integration Registry:** เก็บการเชื่อมต่อแอปในตาราง `integrations(workspace_id, project_id, provider, capabilities, status, config)`
   ภายใต้ PostgreSQL RLS แยกตามสิทธิ์ของโครงการ ผู้ใช้เลือกเพิ่มแอปและเปิด/ปิดฟังก์ชันตาม capability
   (`chat_qa`, `repo_sync`, `calendar_scheduling`, `meeting_capture`)
4. **ลำดับการต่อ Adapter จริง:** ใน G1–G4 ยัง implement adapter จริงเฉพาะ provider ที่มีหลักฐาน G0 แล้ว
   (**GitHub, Discord, Google Calendar**) ส่วน provider อื่น (**Microsoft Teams, Slack, Outlook, GitLab**)
   รองรับใน schema/registry ตั้งแต่ต้นและค่อยเพิ่ม adapter ภายหลังโดยไม่กระทบ core

## Alternatives considered (ทางเลือกที่พิจารณาแล้ว)

- *ผูก schema กับ Discord-only แล้วค่อย migrate ทีหลัง.* Rejected — ทำให้ต้องรื้อตาราง `users`, RLS และ API contract เมื่อเปิดใช้ provider ที่สอง
- *Implement Microsoft Teams และ Slack adapter พร้อมกันใน Phase 1.* Rejected — เพิ่มความเสี่ยงด้าน Entra ID / Graph / admin consent ก่อนมี Core MVP ที่ใช้งานได้

## Consequences (ผลที่ตามมา)

- **Positive:** เปิดทางให้เพิ่มหน้า **Settings → Integrations** เพื่อกดเพิ่มแอปและเปิดฟังก์ชันได้จริงโดยไม่รื้อแกนกลางหรือฐานข้อมูล และคงขอบเขต RLS แยกตามโครงการได้ครบ
- **Negative / limits:** ต้องดูแล validation ของ `provider` และ `capabilities` ให้ตรงกับ adapter ที่เปิดใช้งานจริง (ห้ามเปิดใช้งาน provider ที่ยังไม่มี adapter)
- **Follow-ups:** บังคับใช้ schema `users`, `user_identities`, `workspaces`, `projects`, `project_memberships`, `integrations` พร้อม PostgreSQL RLS ใน P1-02 (`#26`), และต่อ UI จัดการ Integrations ใน P1-03 / P1-06
