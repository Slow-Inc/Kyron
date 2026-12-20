---
name: project-opencode-gate-rollout
description: OpenCode review gate เปิดใช้งานแล้ว (`requireOpenCodeReview: true`) หลังมี review จริงจาก opencode-agent[bot] ที่ head SHA ของ PR
type: project
---

`.claude/t4.json` ตั้ง `"requireOpenCodeReview": true` แล้ว (เปิดใน #2 หลังพิสูจน์ว่า `opencode-agent[bot]` โพสต์ review จริงที่ head SHA ของ PR ได้) · gate (`t4-opencode-gate`) บล็อก merge ถ้า PR ไม่มี review ที่สะอาด (`Verdict: 0 blocker, 0 major`) จาก `opencode-agent[bot]` ที่ head SHA

**Why:** สวิตช์นี้เปิด/ปิดด้วยหลักฐาน ไม่ใช่ด้วยตารางเวลา · การเปิดสวิตช์ไม่ได้พิสูจน์
อะไรเกี่ยวกับ workflow; review จริงหนึ่งครั้งที่ head SHA พิสูจน์ทั้งการติดตั้ง App และ workflow ·
ขั้นตอนอยู่ใน `docs/agents/opencode-setup.md` และ Track 2 ของ `docs/OPEN-WORK-LEDGER.md`

**How to apply:** ห้ามพลิกสวิตช์เพื่อให้ CI ดูครบ · พลิกเมื่อมี review comment ที่ผู้เขียนคือ
`opencode-agent[bot]` และ `commit_id` เป็น head SHA ของ PR เท่านั้น — แล้วตั้ง
`"requireOpenCodeReview": true` ใน `.claude/t4.json` และยืนยันว่า PR ถัดไปถูกบล็อกเมื่อไม่มี
review · ขั้นตอนภายนอกต้องใช้ browser ของ owner (ติดตั้ง App, Console service account สองตัว,
repository variable สองตัว); agent ต้องไม่ไปสร้าง App หรือ account เองโดยไม่มีใครสั่ง

Related: [[reference-opencode-setup]], [[feedback-ci-check-must-be-real]].
