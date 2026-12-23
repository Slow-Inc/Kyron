<!-- lang:en -->

# KYRON — Architectural & Operational Context

> Crystallized from delivered Phases G0–G8 and [ADR 0002](docs/adr/0002-standalone-app-and-provider-registry.md).

## 1. System Architecture

KYRON is a **Standalone Web Application + Capability-Based Provider Registry** (`apps/{web,api}`, `packages/{config,contracts,database,opencode-client,mcp-tools}`).

- **Core App (`apps/web`, `apps/api`):** Works standalone without mandatory third-party chat apps. Users authenticate via signed HMAC-SHA256 sessions and link external provider accounts (`discord`, `github`, `google_calendar`, plus schema-ready `microsoft_teams`, `slack`, `outlook_calendar`, `gitlab`).
- **PostgreSQL Row-Level Security (`packages/database`):** 18 reversible up/down SQL migrations (`0001`–`0018`) enforcing `FORCE ROW LEVEL SECURITY` on `kyron_app` using session variables (`app.current_user_id`). Every cross-project read/write, revoked membership, and unapproved scope is denied at both SQL and API layers.
- **Scoped AI Runtime (`packages/opencode-client`, `packages/mcp-tools`):** All LLM Q&A runs through OpenCode Go (`opencode-go/deepseek-v4.1-flash`, `variant: "low"`, `zdr: true`, `training: false`) using short-lived, revocable `GrantStore` tokens and strict `z.strictObject` MCP tools (`kyron_project_get_progress`, `kyron_api_get_readiness`, `kyron_github_list_activity`, `kyron_decisions_get_history`, `kyron_knowledge_search`). Every answer must pass `validateAssistantOutput` (permitted citations only, `UNKNOWN` abstention when unsupported, secret/injection rejection).

## 2. Hard Invariants

1. **No Cross-Project Leakage:** Switching projects clears previous state immediately; RLS isolates all tables; shared-channel Discord Q&A checks audience membership before disclosing private facts.
2. **Merge Alone Never Means Ready:** Per-environment API readiness requires verified/deployed evidence per environment (`development`, `staging`, `production`).
3. **Immutable Decision History:** A draft decision cannot be confirmed without an active in-project reviewer and ≥1 source locator; superseding creates revision `N+1` while preserving revision `N`'s reviewer, rationale, alternatives, and evidence intact.
4. **Privacy-Safe Scheduling:** Free/busy checks use minimal scopes, encrypt tokens with AES-256-GCM, strip event titles, never treat unavailable access as free, recheck availability before booking, and reconcile uncertain retries via `bookingKey`.
5. **Consent-Gated Meetings:** Live capture requires unanimous per-round consent; refusal, join, withdrawal, or reconnect blocks capture immediately pending fresh revalidation. Retracted/rejected/expired minutes disappear from search immediately.
6. **No Individual Rankings:** My Work tracks weighted scope without double counting parent+subtask and never computes employee rankings or leaderboards.

## 3. Gated / Deferred Capabilities

- **Production Embedding Vector API:** Gated per `#24`; document search defaults to lexical-only in G4 per `docs/VERSIONS.md` while recording `embeddingVersion` on every passage.
- **Live Discord Voice (`#19`) & Bilingual STT:** Gated before live audio activation per `#24`; backend consent/track/transcript/minutes state machines are implemented and tested (`apps/api/src/meetings.test.ts`).

<!-- lang:th -->

## KYRON — บริบทสถาปัตยกรรมและการปฏิบัติการ

> สรุปจากสถาปัตยกรรมที่ส่งมอบใน Phase G0–G8 และ [ADR 0002](docs/adr/0002-standalone-app-and-provider-registry.md)

### 1. สถาปัตยกรรมระบบ

KYRON คือ **เว็บแอปพลิเคชันแบบ Standalone ร่วมกับ Provider Registry แบบอิงความสามารถ** (`apps/{web,api}`, `packages/{config,contracts,database,opencode-client,mcp-tools}`)

- **แอปหลัก (`apps/web`, `apps/api`):** ใช้งานได้ด้วยตัวเองโดยไม่บังคับแอปแชตภายนอก ผู้ใช้ยืนยันตัวตนด้วย HMAC-SHA256 session และเชื่อมต่อบัญชีภายนอกได้ (`discord`, `github`, `google_calendar` รวมถึงสคีมาที่รองรับ `microsoft_teams`, `slack`, `outlook_calendar`, `gitlab`)
- **PostgreSQL Row-Level Security (`packages/database`):** มี SQL migration แบบย้อนกลับได้ 18 ชุด (`0001`–`0018`) บังคับใช้ `FORCE ROW LEVEL SECURITY` บนบทบาท `kyron_app` ผ่าน session variable (`app.current_user_id`) ปฏิเสธการเข้าถึงข้ามโครงการ สมาชิกที่ถูกเพิกถอน และขอบเขตที่ไม่ได้รับอนุมัติทั้งในระดับ SQL และ API
- **Scoped AI Runtime (`packages/opencode-client`, `packages/mcp-tools`):** การถาม-ตอบผ่าน LLM ทำงานผ่าน OpenCode Go (`opencode-go/deepseek-v4.1-flash`, `variant: "low"`, `zdr: true`, `training: false`) ด้วย `GrantStore` token อายุสั้นที่เพิกถอนได้ และเครื่องมือ MCP แบบ `z.strictObject` ทุกคำตอบต้องผ่าน `validateAssistantOutput` (อ้างอิงเฉพาะแหล่งที่ได้รับอนุญาต ตอบ `UNKNOWN` เมื่อหลักฐานไม่พอ และบล็อกความลับ/prompt injection)

### 2. กฎเหล็กของระบบ (Hard Invariants)

1. **ไม่รั่วไหลข้ามโครงการ:** การสลับโครงการจะล้างสถานะเดิมทันที RLS แยกทุกตาราง และ Q&A บนช่องทางแชตกลุ่มต้องตรวจสิทธิ์ผู้รับฟังก่อนเปิดเผยข้อมูลส่วนตัว
2. **การ Merge อย่างเดียวไม่เท่ากับพร้อมใช้งาน (Ready):** สถานะ API Readiness แยกตามสภาพแวดล้อม (`development`, `staging`, `production`) ต้องมีหลักฐานยืนยัน/ดีพลอยจริง
3. **ประวัติมติเปลี่ยนแปลงไม่ได้:** ร่างมติจะยืนยันไม่ได้หากไม่มีผู้ตรวจในโครงการและหลักฐานอย่างน้อย 1 แหล่ง การ supersede จะสร้างรุ่น `N+1` โดยคงผู้ตรวจ เหตุผล ทางเลือก และหลักฐานของรุ่น `N` ไว้ครบถ้วน
4. **การนัดหมายที่รักษาความเป็นส่วนตัว:** การตรวจเวลาว่างใช้ scope ขั้นต่ำ เข้ารหัส token ด้วย AES-256-GCM ตัดชื่อนัดหมายออก ไม่ตีความการเข้าถึงไม่ได้ว่าเป็นเวลาว่าง ตรวจเวลาว่างซ้ำก่อนจอง และ reconcile การลองใหม่ด้วย `bookingKey`
5. **การประชุมที่ต้องได้รับความยินยอมครบทุกคน:** การบันทึกสดต้องได้รับความยินยอมครบทุกคนในรอบนั้น หากมีการปฏิเสธ เข้าร่วมใหม่ ถอนความยินยอม หรือเชื่อมต่อใหม่ ระบบจะบล็อกการบันทึกทันทีจนกว่าจะยืนยันครบใหม่ และรายงานการประชุมที่ถูกถอน/ปฏิเสธ/หมดอายุจะหายจากผลการค้นหาทันที
6. **ไม่มีการจัดอันดับรายบุคคล:** My Work คำนวณสัดส่วนงานตามน้ำหนักโดยไม่นับ parent+subtask ซ้ำ และไม่จัดอันดับพนักงาน

### 3. ความสามารถที่ล็อกเกตหรือเลื่อนไว้

- **Production Embedding Vector API:** ล็อกไว้ตามเกณฑ์ `#24` การค้นหาเอกสารใน G4 ใช้ค่าเริ่มต้นแบบ lexical-only ตาม `docs/VERSIONS.md` โดยบันทึก `embeddingVersion` ไว้ทุกย่อหน้า
- **Live Discord Voice (`#19`) และ Bilingual STT:** ล็อกไว้ก่อนเปิดเสียงสดตาม `#24` ส่วน state machine ของความยินยอม แทร็ก ถอดเสียง และรายงานการประชุมถูกพัฒนาและทดสอบแล้ว (`apps/api/src/meetings.test.ts`)
