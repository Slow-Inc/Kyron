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
