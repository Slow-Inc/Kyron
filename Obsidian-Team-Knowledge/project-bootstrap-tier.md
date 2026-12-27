---
name: project-bootstrap-tier
description: tier Seed — memory ลงตั้งแต่วันแรก; PRODUCT.md สร้างแล้วใน Phase 0 ส่วน CONTEXT.md / UBIQUITOUS_LANGUAGE.md ยังสร้างแบบ lazy
type: project
---

repository นี้เริ่มจาก tier **Seed** ของ T4 bootstrap (`t4-project-bootstrap`): operating layer
(hooks, guards, CI, OpenCode reviewer, memory, workflow docs, `CLAUDE.md`) ลงใน PR เดียว (#1)
ต่อมาใน Phase 0–1 ได้สร้าง `PRODUCT.md` และเริ่มโครงสร้าง monorepo (`apps/`, `packages/`) แล้ว
แต่ `CONTEXT.md` และ `UBIQUITOUS_LANGUAGE.md` ยังรอให้คำศัพท์และการตัดสินใจระดับแอปพลิเคชันนิ่งก่อน

**Why:** ที่ tier Seed ความจำถาวรคือสิ่งที่กันไม่ให้ bootstrap ถูกทำซ้ำใหม่ทุก session · `PRODUCT.md`
ถูกเขียนเมื่อขอบเขต Phase 0 ชัดเจนแล้ว ส่วน `CONTEXT.md` และ `UBIQUITOUS_LANGUAGE.md` ยังไม่รีบเขียน
จนกว่าขอบเขต domain และคำศัพท์ของระบบจะนิ่งพอ ไม่ให้กลายเป็นสำเนาของ `docs/MASTER_PLAN_V1.0.md`

**How to apply:** อ่าน `docs/OPEN-WORK-LEDGER.md` และ vault นี้ตอนเริ่ม session; เขียน
`CONTEXT.md` และ `UBIQUITOUS_LANGUAGE.md` เมื่อมีคำหรือการตัดสินใจจริงที่ลงตัวเท่านั้น และเขียนด้วยคำ
ของโปรเจกต์นี้เอง (Discord Q&A, PR และ issue state, decision memory, API readiness, feature
owner) — ห้ามใช้คำศัพท์ของโปรเจกต์ข้างเคียง · product คือ Agentic Team Knowledge Assistant ที่
Discord เป็นช่องทางหลัก มี web dashboard และ OpenCode runtime ไม่ใช่ assistant ทั่วไป

Related: [[project-opencode-gate-rollout]], [[reference-plan-map]].
