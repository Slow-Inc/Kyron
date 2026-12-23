<!-- lang:en -->

# KYRON — Ubiquitous Language

> Shared domain terms used consistently across database schemas, `@kyron/contracts`, API routes, MCP tools, and UI copy.

| Term | Meaning in KYRON |
| --- | --- |
| **Project Scope** | Hard tenant/project isolation boundary enforced by PostgreSQL `FORCE ROW LEVEL SECURITY` (`kyron_is_project_member`, `kyron_is_project_editor`, `kyron_is_project_manager`). |
| **Provider Registry** | Capability-based catalog (`PROVIDER_CATALOG`) mapping external platforms (`discord`, `github`, `google_calendar`, and future `microsoft_teams`, `slack`, `outlook_calendar`, `gitlab`) to capabilities (`chat_qa`, `repo_sync`, `calendar_scheduling`, `meeting_capture`). |
| **API Readiness** | Per-environment lifecycle state (`ready`, `pending_checks`, `blocked`, `unknown`) computed from ordered evidence (`draft` → `merged` → `verified` → `deployed`). A merged PR alone never yields `ready`. |
| **Progress Projection** | Deterministic task completion summary supporting `all_tasks` and `top_level_only` scopes, explicit input IDs, `null`% on `zero_denominator`, and `stale_sync` warnings. |
| **Source Locator** | Immutable URI referencing a specific revision or passage (e.g. `kyron://projects/{projectId}/documents/{docId}/revisions/{n}#p={idx}`). |
| **Decision Memory** | Immutable revisioned record (`draft`, `confirmed`, `superseded`) capturing `decisionKey`, `reviewerId`, `rationale`, `alternatives`, `sourceLocators`, and `effectiveAt`. |
| **UNKNOWN Abstention** | Mandatory safe response (`UNKNOWN`) returned whenever authorized project evidence is missing, draft-only, revoked, or hidden. |
| **Booking Key** | Stable unique identifier (`booking_key`) per scheduling request used to reconcile uncertain calendar provider responses on retry without duplicate events. |
| **Scheduling Card** | Interactive approval request bound to invited `actor`, `requestId`, `version`, and `expiresAt` supporting `accept`, `discuss`, and `decline` (with required reason). |
| **My Work** | Individual assigned scope projection using task `weight` while excluding parent tasks whose subtasks are also owned by the same user (never double-counted, never ranked). |
| **Consent Round** | Monotonic round counter (`consent_round`) on a meeting session; any refusal, late join, withdrawal, or reconnect blocks capture and increments the round until unanimous revalidation. |
| **Manual Import** | Meeting history item created without live audio capture, explicitly tagged `manual_import`. |

<!-- lang:th -->

## KYRON — ภาษากลางของโดเมน (Ubiquitous Language)

> คำศัพท์โดเมนที่ใช้ร่วมกันอย่างสม่ำเสมอทั้งในสคีมาฐานข้อมูล `@kyron/contracts`, API routes, เครื่องมือ MCP และข้อความบนหน้าจอ

| คำศัพท์ | ความหมายใน KYRON |
| --- | --- |
| **Project Scope** | ขอบเขตการแยกข้อมูลระดับโครงการที่บังคับด้วย PostgreSQL `FORCE ROW LEVEL SECURITY` (`kyron_is_project_member`, `kyron_is_project_editor`, `kyron_is_project_manager`) |
| **Provider Registry** | แคตตาล็อกอิงความสามารถ (`PROVIDER_CATALOG`) ที่เชื่อมแพลตฟอร์มภายนอก (`discord`, `github`, `google_calendar` และอนาคต `microsoft_teams`, `slack`, `outlook_calendar`, `gitlab`) กับความสามารถ (`chat_qa`, `repo_sync`, `calendar_scheduling`, `meeting_capture`) |
| **API Readiness** | สถานะความพร้อมแยกรายสภาพแวดล้อม (`ready`, `pending_checks`, `blocked`, `unknown`) คำนวณจากลำดับหลักฐาน (`draft` → `merged` → `verified` → `deployed`) โดย PR ที่ merge อย่างเดียวไม่ถือว่า `ready` |
| **Progress Projection** | สรุปความคืบหน้างานแบบกำหนดได้แน่นอน รองรับขอบเขต `all_tasks` และ `top_level_only` แสดงรายการ ID ต้นทาง คืน `null`% เมื่อ `zero_denominator` และแจ้งเตือน `stale_sync` |
| **Source Locator** | URI แบบเปลี่ยนแปลงไม่ได้ที่อ้างอิงรุ่นเอกสารหรือย่อหน้าเฉพาะ (เช่น `kyron://projects/{projectId}/documents/{docId}/revisions/{n}#p={idx}`) |
| **Decision Memory** | บันทึกมติแบบมีรุ่นและเปลี่ยนแปลงไม่ได้ (`draft`, `confirmed`, `superseded`) เก็บ `decisionKey`, `reviewerId`, `rationale`, `alternatives`, `sourceLocators` และ `effectiveAt` |
| **UNKNOWN Abstention** | คำตอบปลอดภัยภาคบังคับ (`UNKNOWN`) เมื่อไม่มีหลักฐานในขอบเขตที่ได้รับอนุญาต หรือมีเฉพาะร่าง/เอกสารถูกเพิกถอน/ซ่อนอยู่ |
| **Booking Key** | รหัสเฉพาะคงที่ (`booking_key`) ต่อคำขอนัดหมาย ใช้ reconcile คำตอบที่ไม่แน่นอนจากผู้ให้บริการปฏิทินเมื่อ retry เพื่อไม่ให้เกิดนัดหมายซ้ำ |
| **Scheduling Card** | การ์ดขออนุมัตินัดหมายที่ผูกกับ `actor` ที่ถูกเชิญ `requestId`, `version` และ `expiresAt` รองรับ `accept`, `discuss` และ `decline` (ต้องระบุเหตุผล) |
| **My Work** | มุมมองสัดส่วนงานที่ได้รับมอบหมายรายบุคคลโดยใช้ `weight` และตัดงานแม่ที่มีงานย่อยของเจ้าของเดียวกันออก (ไม่นับซ้ำ ไม่จัดอันดับ) |
| **Consent Round** | ตัวนับรอบความยินยอมแบบเพิ่มขึ้นเรื่อยๆ (`consent_round`) บนการประชุม หากมีการปฏิเสธ เข้าร่วมช้า ถอนความยินยอม หรือเชื่อมต่อใหม่ จะบล็อกการบันทึกและเพิ่มรอบจนกว่าจะได้รับความยินยอมครบทุกคนใหม่ |
| **Manual Import** | รายการประวัติการประชุมที่สร้างขึ้นโดยไม่มีการบันทึกเสียงสด และติดป้าย `manual_import` อย่างชัดเจน |
