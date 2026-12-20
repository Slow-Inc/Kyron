# Team-Knowledge — ความจำของทีม (Map of Content)

> อ่าน index นี้ก่อนทุก session; เปิดเฉพาะ note ที่งานปัจจุบันแตะถึง
> หนึ่ง note = หนึ่งความจำ · `[[link]]` ที่ยัง resolve ไม่ได้คือความจำที่ควรเขียน ไม่ใช่ error

## feedback — agent ควรทำงานใน repo นี้ยังไง

- [[feedback-ci-check-must-be-real]] — check ที่ required ต้องรันอะไรจริง: `docs` วันนี้, check โค้ดสี่ตัวทันทีที่โค้ดมี

## project — เป้าหมาย / ข้อจำกัดที่ยังดำเนินอยู่ และอ่านจากโค้ดเอาไม่ได้

- [[project-bootstrap-tier]] — tier Seed: memory มีตั้งแต่วันแรก, governance doc สร้างแบบ lazy
- [[project-opencode-gate-rollout]] — OpenCode review gate เปิดใช้งานแล้ว (`requireOpenCodeReview: true`) หลังมี bot review จริงที่ head SHA
- [[project-superpowers-model-invocable]] — skill ของ Matt Pocock สามตัวเรียกได้โดย model บนเครื่องนี้เท่านั้น ไม่ใช่ใน repository

## reference — pointer ไปยังแหล่งภายนอก

- [[reference-opencode-setup]] — ขั้นตอน App/Console ที่ owner เท่านั้นทำได้, service account สองตัวที่ต้องใช้, และ repository variable สองตัว
- [[reference-plan-map]] — section ไหนของ `docs/PoC.md` / `docs/MASTER_PLAN_V1.0.md` ตอบอะไร

## user — developer เป็นใคร

- (ยังไม่มี — owner คือ Slow-Inc; บันทึก role กับ preference ไว้ที่นี่เมื่อเจอ)

## concept — topic hub ที่รวบรวมไว้

- (ยังไม่มี)

---

## รูปแบบของ note

ทุก note คือหนึ่งไฟล์ชื่อ `<kebab-slug>.md` พร้อม frontmatter ที่ `name` ตรงกับชื่อไฟล์ เพื่อให้
`[[wikilinks]]` resolve ได้:

```markdown
---
name: kebab-slug-matching-the-filename
description: บรรทัดเดียวที่ agent ในอนาคตอ่านแล้วตัดสินได้ว่า note นี้เกี่ยวหรือไม่
type: feedback | project | reference | user | concept
---

ข้อเท็จจริง เขียนเป็นประโยคธรรมดา · วันที่แบบ relative ให้แปลงเป็น absolute

**Why:** เหตุผลที่มันสำคัญ — ถ้าไม่มีแล้วอะไรจะพัง
**How to apply:** การกระทำที่มันเปลี่ยนจริง ๆ

Related: [[another-note]].
```

เขียน note ต่อเมื่อข้อเท็จจริงนั้น**คงทน, ไม่ชัดเจนเอง, และยังไม่มีที่อื่นบันทึกไว้**: note ที่แค่
พูดซ้ำไฟล์ใน repository นี้คือ noise · เช็ค index นี้ก่อน แล้วอัปเดต note เดิมแทนที่จะเพิ่มอันใหม่ ·
ledger เก็บงานที่เปิดอยู่; `DONE.md` เก็บประวัติที่ ship แล้ว; vault นี้เก็บข้อเท็จจริงและการตัดสินใจที่
สองที่นั้นไม่เก็บ
