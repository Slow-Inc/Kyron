# ADR 0001 — บังคับ required checks บน `main` ด้วย classic branch protection เสริม ruleset

- **Status:** Accepted (2026-12-10) — implemented
- **Area:** Infra
- **Related:** issue #1 · PR #3 · `.github/workflows/t4-verify.yml` · ruleset id `29153481`

## Context (บริบท)

หลัง bootstrap merge แล้ว `main` ต้องมี gate ที่คน merge บนเว็บก็ข้ามไม่ได้: ต้องผ่าน PR, ต้องผ่าน
check `docs` และ `guards`, ห้าม force-push, ห้ามลบ branch และต้อง up-to-date กับ `main` ก่อน merge
(`xeno-skills` → `t4-project-bootstrap` → `references/ci-cd-layer.md`)

repo นี้เป็น public อยู่ใต้ org `Slow-Inc` และ API ของ ruleset **รับบาง rule type เท่านั้น**:

- สร้าง ruleset สำเร็จด้วย `deletion`, `non_fast_forward`, `required_status_checks` →
  `ruleset id 29153481` (`gh api repos/Slow-Inc/Team-Knowledge/rulesets`)
- rule type `pull_request` ถูกปฏิเสธ **422** ทุก variant ที่ลอง (`required_approving_review_count: 0`,
  parameters ว่าง, `required_review_thread_resolution: true`, `allowed_merge_methods`) ด้วยข้อความ
  `Invalid property /rules/2: data matches no possible input`
  (`gh api --method PUT repos/Slow-Inc/Team-Knowledge/rulesets/29153481`, probe 4 variants)
- classic branch protection รับครบ: `PUT repos/.../branches/main/protection` → 200 โดยคืน
  `required_status_checks.contexts = ["docs","guards"]`, `strict: true`,
  `required_pull_request_reviews.required_approving_review_count = 0`,
  `allow_force_pushes.enabled = false`, `allow_deletions.enabled = false`,
  `required_conversation_resolution.enabled = true`

## Decision (การตัดสินใจ)

ใช้ **สองกลไกพร้อมกัน** เพราะแต่ละตัวปิดคนละช่อง:

1. **ruleset `T4 main gate`** (`id 29153481`, `enforcement: active`) — `deletion`,
   `non_fast_forward`, `required_status_checks` (`docs`, `guards`, strict) ตามที่ API รับได้
2. **classic branch protection บน `main`** — เพิ่มส่วนที่ ruleset ทำไม่ได้: required pull request
   และ required conversation resolution

ทั้งสองอ้าง **check context ชุดเดียวกัน** คือ `docs` และ `guards` ซึ่งเป็น job key ใน
`.github/workflows/t4-verify.yml` (job `docs` และ job `guards` ไม่ตั้ง `name:` override) — ถ้าเปลี่ยน
ชื่อ job ต้องอัปเดตทั้ง ruleset และ branch protection พร้อมกัน ไม่งั้น required check จะค้าง
"Expected — waiting for status"

(ย่อหน้านี้ถูกแทนที่ด้วย Update 2026-12-21 (#81) ด้านล่าง: กฎ "เพิ่มเป็น 1 ทันทีที่มีคนที่สอง" และ
`require_code_owner_reviews: true` ไม่ใช้แล้ว)

required approval เป็น **0** ตั้งใจ: repo นี้ agent เป็นผู้พัฒนาและยังไม่มี reviewer มนุษย์คนที่สอง
การบังคับ approval ที่ agent ให้ตัวเองคือพิธีกรรม · เพิ่มเป็น 1 ทันทีที่มีคนที่สองบน repo
(2026-12-20, #79: ค่านี้ยังเป็น 0 ตามที่อ่านกลับ `required_approving_review_count: 0` แต่ PR ที่แตะ path ใน
`.github/CODEOWNERS` ต้องได้ approve จาก code owner เพราะเปิด `require_code_owner_reviews: true` แล้ว
PR อื่นยังไม่ต้องมี approval)

**Update 2026-12-20 (#75):** เพิ่ม context `opencode-gate` (job ใน `.github/workflows/opencode-review.yml`)
เข้าทั้ง ruleset `29153481` และ classic branch protection ชุด context จึงเป็น `docs`, `guards`, `opencode-gate`
ทั้งสองที่ (อ่านกลับด้วย `gh api repos/Slow-Inc/Kyron/rulesets/29153481` และ
`gh api repos/Slow-Inc/Kyron/branches/main/protection` แล้ว) · ข้อจำกัด: workflow บน `pull_request` อ่านจาก PR
เอง collaborator ที่ push ได้จึงแก้ job ให้ผ่านได้ (ดู `docs/agents/workflow.md` → Limits) จึงเปิด
`require_code_owner_reviews` บน classic branch protection คู่กับ `.github/CODEOWNERS` ที่ครอบ `.github/`, `.claude/` และไฟล์ที่ required check รันหรืออ่าน (#79)

**Update 2026-12-21 (#81):** owner ตัดสินใจว่า OpenCode review gate (`opencode-gate`) คือการ review ที่ใช้
(บันทึกไว้ที่ <https://github.com/Slow-Inc/Kyron/issues/81#issuecomment-7892992756>) และแทนที่กฎ "เพิ่ม approval เป็น 1 ทันทีที่มีคนที่สอง" ด้านบน
จึงปิด `require_code_owner_reviews` บน classic branch protection แล้ว (อ่านกลับเมื่อ 2026-12-21 ด้วย
`gh api repos/Slow-Inc/Kyron/branches/main/protection/required_pull_request_reviews` ได้
`require_code_owner_reviews: false`, `required_approving_review_count: 0`) · ลบ `.github/CODEOWNERS` ออก
เพราะ workflow ที่ออกแบบไว้ให้ OpenCode agent review คนเดียว ไม่มีการขอ review จากคน (ไฟล์เดิมขอ review จากบัญชีที่ไม่ได้พัฒนา repo นี้)
· ข้อจำกัดที่ยอมรับ: บน server ไม่มีอะไรกัน PR ที่ตั้งใจแก้ required check ให้ผ่านเอง workflow บน `pull_request`
อ่านจาก PR เอง จึงแก้หรือปลอม job `review`, `opencode-gate`, `docs`, `guards` ได้ และ marker independent review
รับจาก comment ของ `OWNER`/`MEMBER`/`COLLABORATOR` คนไหนก็ได้ รวมถึงผู้เขียน PR เอง เมื่อไม่มี approval บังคับ
คนที่มีสิทธิ์ write จึง merge PR แบบนั้นเข้า `main` ได้ OpenCode review และ independent review ใน hook
(สำหรับ `riskPaths` ของ `.claude/t4.json`) จับความผิดพลาดที่ไม่ได้ตั้งใจได้ แต่ไม่กันคนที่ตั้งใจ สิ่งที่กันได้จริงคือ
ความไว้ใจคนที่มีสิทธิ์ write ซึ่งวันที่ 2026-12-21 มี admin 4 บัญชี (อ่านจาก
`gh api repos/Slow-Inc/Kyron/collaborators`) การลดสิทธิ์บัญชีที่ไม่ได้พัฒนา repo นี้จะลดความเสี่ยงนี้ได้ แต่เป็นการตัดสินใจของ owner

**Update 2026-12-21 (#88):** ปิด strict บน classic branch protection แล้ว
(`gh api repos/Slow-Inc/Kyron/branches/main/protection/required_status_checks` → `"strict":false`)
เพราะ strict ทำให้ทุก PR ต้อง Update branch ทุกครั้งที่ `main` ขยับ ซึ่งสร้าง head ใหม่และทำให้ OpenCode ต้อง review
ใหม่ทุกรอบ ส่วน ruleset `29153481` ถูกตั้ง `strict_required_status_checks_policy` เป็น `false` เมื่อ 21:23:38 (+07)
แต่ version ถัดมา (21:23:53, `gh api repos/Slow-Inc/Kyron/rulesets/29153481/history`) ตั้งกลับเป็น `true` และเพิ่ม
`lint`/`typecheck`/`test`/`build` เป็น required check owner (xenodeve) จึงสั่งคืนค่า: version `63911325` (23:37:51) ตั้ง strict เป็น `false` และ required check เหลือ `docs`/`guards`/`opencode-gate` (อ่านกลับแล้ว) เพราะ check ทั้งสี่รันเฉพาะเมื่อแก้โค้ด PR ที่แก้แค่ docs จะรอ check เหล่านั้นตลอดไป การกันไม่ให้แก้ gate ทับกันอีกอยู่ใน #91

**Update 2026-12-22 (#81):** owner ให้ PR ของ agent merge เองเมื่อ gate เขียว โดยไม่มี dev กำกับ จึงเปิด `allow_auto_merge`
ของ repo และปิด `required_conversation_resolution` บน classic branch protection (อ่านกลับแล้ว ค่าอื่นไม่เปลี่ยน)
เพราะมันทำให้ thread ระดับ minor/nit ขวาง merge ทั้งที่ `opencode-gate` นับเฉพาะ blocker/major (#88) ผลที่ยอมรับ:
thread ที่คนเปิดเองไม่ขวาง merge แล้ว

## Alternatives considered (ทางเลือกที่พิจารณาแล้ว)

- **ruleset เดียวครบทุก rule.** Rejected — API ปฏิเสธ rule `pull_request` บน repo นี้ด้วย 422 ทั้งสี่
  variant ที่ลอง จึงไม่มีทางได้ required PR จาก ruleset
- **classic branch protection เดียว.** Rejected — ทำได้จริงและครบ แต่ ruleset ให้ declarative
  `non_fast_forward`/`deletion` และเป็นที่ที่ rule type ใหม่จะมาลง; ต้นทุนการมีสองชั้นต่ำกว่าความเสี่ยง
  ที่ GitHub เปลี่ยนพฤติกรรมของชั้นใดชั้นหนึ่ง
- **ไม่มี required check เลย.** Rejected — `docs`/`guards` เป็น check จริงสองตัวเดียวที่ repo นี้มี
  และ PR ที่ไม่บังคับ check คือ PR ที่ merge ได้โดยไม่ผ่านอะไรเลย

## Consequences (ผลที่ตามมา)

- merge เข้า `main` ต้องผ่าน PR และ check `docs` + `guards` + `opencode-gate` (ตั้งแต่ #75) ต้องเขียว (ไม่ต้อง up-to-date ตั้งแต่ #88 เพราะปิด strict แล้ว);
  push ตรง, force-push และการลบ `main` ถูกปฏิเสธ (ยืนยันด้วย `gh api .../branches/main/protection`
  แล้ว ไม่ใช่สันนิษฐาน)
- ใครจะเพิ่ม required check ของโค้ด (`lint` / `typecheck` / `test` / `build`) ต้องเพิ่มใน **ทั้งสองที่**
  — และต้องให้ workflow รันผ่านอย่างน้อยหนึ่งครั้งก่อน เพราะ GitHub เลือก check ที่ยังไม่เคยเห็นไม่ได้
- ถ้า GitHub เริ่มรับ rule `pull_request` บน repo นี้ ให้ย้ายมาใช้ ruleset เดียวแล้วบันทึก ADR ใหม่
  ว่า supersede ตัวนี้ (ไม่แก้ body ของ ADR นี้)
