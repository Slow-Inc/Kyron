---
name: project-opencode-gate-rollout
description: "OpenCode review gate เปิดใช้งานแล้ว (requireOpenCodeReview = true) หลังมี review จริงจาก opencode-agent[bot] ที่ head SHA ของ PR"
type: project
---

`.claude/t4.json` ตั้ง `"requireOpenCodeReview": true` แล้ว (เปิดใน #2 หลังพิสูจน์ว่า `opencode-agent[bot]` โพสต์ review จริงที่ head SHA ของ PR ได้) · gate (`t4-opencode-gate`) บล็อก merge ถ้า PR ไม่มี review ที่สะอาด (`Verdict: 0 blocker, 0 major`) จาก `opencode-agent[bot]` ที่ head SHA

**Why:** สวิตช์นี้เปิด/ปิดด้วยหลักฐาน ไม่ใช่ด้วยตารางเวลา · การเปิดสวิตช์ไม่ได้พิสูจน์
อะไรเกี่ยวกับ workflow; review จริงหนึ่งครั้งที่ head SHA พิสูจน์ทั้งการติดตั้ง App และ workflow ·
ขั้นตอนอยู่ใน `docs/agents/opencode-setup.md` และ Track 2 ของ `docs/OPEN-WORK-LEDGER.md`

**How to apply:** gate เปิดใช้งานแล้ว (`"requireOpenCodeReview": true`) — ห้ามปิด gate เพื่อข้าม review · ยืนยันบน PR ถัดไปว่า merge โดยไม่มี review ถูกบล็อกจริง · ทุก PR ต้องมี review จาก `opencode-agent[bot]` ที่ head SHA พร้อม `Verdict: 0 blocker, 0 major` (และ independent-review comment เมื่อแตะ `riskPaths`) · หาก OpenCode ใช้งานไม่ได้จากปัญหา infra ให้ใช้ขั้นตอน fallback ใน `docs/agents/workflow.md` · ขั้นตอนภายนอกต้องใช้ browser ของ owner เสมอ; agent ต้องไม่สร้าง App หรือ Console account เองโดยไม่มีใครสั่ง

Related: [[reference-opencode-setup]], [[feedback-ci-check-must-be-real]].
