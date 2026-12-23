# KYRON — Architectural & Operational Context

> Crystallized from delivered Phases G0–G8 on `feat/p0-01-opencode-runtime` and [ADR 0002](docs/adr/0002-standalone-app-and-provider-registry.md).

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

- **Production Embedding Vector API:** Gated per `#24`; hybrid search currently uses deterministic `fixture-lexical-v1` while recording `embeddingVersion` on every passage.
- **Live Discord Voice (`#19`) & Bilingual STT:** Gated before live audio activation per `#24`; backend consent/track/transcript/minutes state machines are implemented and tested (`apps/api/src/meetings.test.ts`).
