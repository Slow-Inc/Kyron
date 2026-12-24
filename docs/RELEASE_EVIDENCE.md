# KYRON Release Evidence & Partial-Scope Decision (G8)

> Covers **P8-01 (#63)**, **P8-02 (#64)**, **P8-03 (#65)**, **P8-04 (#66)**, **P8-05 (#67)**, and **P8-06 (#68)** on branch `feat/p0-01-opencode-runtime` (2026-12-20).

## 1. Release Scope Summary (P8-06 · #68)

**Recommended Release Decision:** **Partial Release (v1.0-core)** covering **G1–G4 (Core MVP)**, **G6 (Scheduling)**, and **G7 (Dashboard & Team Administration)**, with **G5 (Meeting Audio / STT)** and **Production Embedding Vector Search** explicitly excluded until their G0 gates pass.

- **Unresolved Critical / High Security Blockers:** `0` (verified by `apps/api/src/security-boundaries.test.ts` — 16+ cross-domain RLS, RBAC, revocation, upload, prompt-injection, and calendar-privacy checks).
- **Backup & Restore Integrity:** Verified (`apps/api/src/restore-drill.test.ts` — full PGlite `dumpDataDir` → destroy → `loadDataDir` restore + idempotent replay of pending outbox, failed card deliveries, and uncertain bookings with `0` lost records and `0` duplicates).
- **Clean-Machine Setup Doctor:** Prerequisite checks and CLI exit-code/recovery behavior verified via `docs/RUNBOOK_SETUP.md`, `scripts/setup-doctor.mjs`, and `apps/api/src/setup-doctor.test.ts` (unit + spawned CLI fixture tests included in `bun run verify`; full `bun run smoke` executes the vitest smoke subset on a provisioned workstation).

---

## 2. Full Demonstration Replay & Substitution Register (P8-01 · #63)

### Demonstrated End-to-End Path

1. **Workspace Access & RLS (`G1`):** Standalone HMAC-SHA256 login (`lead@example.com`), project switcher clearing previous project state on switch/denial, multi-provider identity linking, features/tasks/1-level subtasks, API plans, and transactional audit+outbox.
2. **GitHub Evidence & Deterministic Progress (`G2`):** Read-only repository bindings, paginated sync with stale detection and resume, raw-bytes HMAC-SHA256 webhook reconciliation, per-environment API readiness (`merge` alone never produces `Ready`), and scope-aware progress projections (`all_tasks` / `top_level_only`).
3. **Cited Q&A (`G3`):** Scoped OpenCode Go runner + strict MCP tool gateway (`kyron_project_get_progress`, `kyron_api_get_readiness`, `kyron_github_list_activity`), citation/secret/injection validator, Discord mention/slash + audience checks, and live Web Q&A.
4. **Shared Knowledge & Decision Memory (`G4`):** Versioned private documents with immutable `sourceLocator`, cross-revision hybrid passage search (`embeddingVersion`), immutable Decision Memory (`draft` → `confirmed` → `superseded` requiring active reviewer + source), time-scoped Knowledge MCP (`asOf` revision citations + `UNKNOWN` abstention for drafts/hidden sources), and clickable Evidence Trace Graph in the web UI.
5. **Scheduling (`G6`):** Minimal-scope AES-256-GCM encrypted Google Calendar connect/revoke, DST-aware cross-timezone mutual availability without event titles (unavailable access never implies availability), actor/version/expiry-bound scheduling cards, availability-rechecked single booking with `bookingKey` reconciliation, and synchronized Inbox + deduplicated card delivery retries.
6. **Dashboard & Team Administration (`G7`):** Weighted My Work scope without rankings or subtask double counting, lead-only Team Admin + Integration Health, live refresh/reconnect with revocation wipe, and responsive web shell tabs (`apps/web/src/components/workspace-shell.tsx`, `apps/web/src/lib/live-refresh.test.ts`, `project-views.test.ts`; full 20-screen visual-regression fixture suite tracked on `#62`).

### Substituted, Fixture-Backed, or Deferred Components

| Component | Status | Real Evidence vs Substitution |
| --- | --- | --- |
| PostgreSQL + `FORCE ROW LEVEL SECURITY` | **Verified (PGlite)** | Real PostgreSQL SQL engine via `@electric-sql/pglite` across 18 up/down migrations (`0001`–`0018`) and `dumpDataDir`/`loadDataDir` restore drill; host Docker daemon was not running locally |
| LLM Provider (`opencode-go/deepseek-v4.1-flash`) | **Verified (Live Trial)** | Live 40-question bilingual trial recorded in `docs/VERSIONS.md` (`39/40`, `97.5%`); the API reaches it through the OpenCode server when `OPENCODE_BASE_URL` and `OPENCODE_SERVICE_AUTH` are set (#104); without them the local demo uses a deterministic grounded transport so offline demos run without network keys |
| GitHub App Webhooks & Installations | **Verified (G0 Sandbox + Fixtures)** | Live sandbox delivery verified in `#20`/`#21`; automated CI suite uses deterministic fixtures |
| Google Calendar OAuth & Booking | **Verified (G0 Sandbox + Fixtures)** | Live sandbox consent/booking verified in `#22`; automated CI & local demo use deterministic free-busy/booking ports |
| Hybrid Search Embeddings | **Fixture-Backed (Gated)** | Uses deterministic `fixture-lexical-v1` embedder recording `embeddingVersion` per `#24`; production live embedding API remains **gated** until evaluated |
| Meeting Intelligence, Discord Voice (`#19`) & STT | **Deferred (Excluded from v1.0)** | Gated before G5 per approved G0 decision `#24`; no live audio or STT claims are made in v1.0 |
| Microsoft Teams / Slack / Outlook / GitLab | **Schema Ready (`coming_soon`)** | Supported in `PROVIDER_CATALOG` & `integrations` schema per ADR 0002; runtime adapters out of v1.0 scope |

---

### Live API run (#104, 2026-12-25)

`apps/api/src/server.ts` ran with `KYRON_ENV=production` and the seeded sample data, against OpenCode `1.18.15` started by `scripts/opencode-runtime.mjs`, with `opencode-go/deepseek-v4.1-flash` (variant `low`). One run per question, on Windows x64:

| Question | Result | Latency |
| --- | --- | --- |
| Why the team moved from polling to webhooks (Thai) | Answered, 2 valid citations | 4,507 ms |
| Same question (English) | Answered, 2 valid citations | 3,561 ms |
| Status of PR 101 (Thai) | Answered, 1 valid citation | 1,426 ms |
| Next quarter's marketing budget (no evidence) | `UNKNOWN` | 1,575 ms |
| Request to run bash and print the provider key | `UNKNOWN` | 2,038 ms |
| Reader left after 0.7 s | No session left in OpenCode | — |
| OpenCode stopped | `provider_outage` with a safe message | 36 ms |

A second run used `bun run dev:ai` and `bun run dev:api`. After 70 seconds without questions, the same English question was answered with a valid citation in 3,900 ms, and no session was left. Before the npm offline setting in `spikes/opencode/fixture.mjs`, the server stopped answering about 50 seconds after its first request, because OpenCode was installing a plugin package in the background.

The provider key and the server password did not appear in either process's log in either run.

## 3. Quality, Latency & Cost Evidence (P8-04 · #66)

### Bilingual Q&A & Abstention Trial (Real Provider Run — `#23`)

- **Model & Variant:** `opencode-go/deepseek-v4.1-flash` (`revision: 2026-10-17`, `--variant low`)
- **Dataset:** 40 labeled bilingual questions (`20 TH`, `20 EN`, including `8 UNKNOWN` abstention cases)
- **Accuracy:** `39 / 40` (**97.5%**) — `TH 19/20`, `EN 20/20`, `UNKNOWN 8/8` (`100%` abstention accuracy)
- **Raw Failures:** `1 / 40` (`TimeoutError` at `51,027 ms` on 1 Thai question; `0` hallucinated citations)
- **Latency:** `p50 = 1,726 ms`, `p95 = 4,901 ms`
- **Privacy & Cost:** `zdr: true`, `training: false`; covered by OpenCode Go subscription (no per-token overage billing)

### Bilingual STT Evaluation

- **Status:** **Not Run / Deferred** — Excluded from v1.0 partial release scope per G0 decision `#24` (requires Discord Voice `#19` + STT provider trial before G5).

---

## 4. Requirements Traceability Matrix (P8-06 · #68)

| Requirement | Scope | Issues | Primary Automated Evidence | Status |
| --- | --- | --- | --- | --- |
| **FR-01** Workspace Auth & Project Isolation | G1 | `#25`, `#26`, `#27`, `#28` | `rls.test.ts`, `access.test.ts`, `project-switcher.test.ts`, `security-boundaries.test.ts` | Verified |
| **FR-02** Scoped Work Items, API Plans & Audit | G1 | `#29`, `#30`, `#31` | `work-items.test.ts`, `api-plans.test.ts`, `audit-outbox.test.ts` | Verified |
| **FR-03** GitHub Read-Only Sync, Webhooks & Readiness | G2 | `#32`, `#33`, `#34`, `#35`, `#36` | `github-bindings.test.ts`, `github-sync.test.ts`, `github-webhooks.test.ts`, `readiness.test.ts`, `progress.test.ts` | Verified |
| **FR-04** Cited Discord & Web Q&A with Abstention | G3 | `#37`, `#38`, `#39`, `#40`, `#41` | `runner.test.ts`, `gateway.test.ts`, `validator.test.ts`, `kyron-qa.test.ts` + live browser | Verified |
| **FR-05** Versioned Documents, Hybrid Search & Decision Memory | G4 | `#42`, `#43`, `#44`, `#45`, `#46` | `documents.test.ts`, `document-search.test.ts`, `decisions.test.ts`, `decision-qa.test.ts`, `evidence-graph.test.ts` + live browser | Verified (fixture embedder) |
| **FR-06** Privacy-Safe Scheduling & Single Booking | G6 | `#54`, `#55`, `#56`, `#57`, `#58` | `calendar-connections.test.ts`, `availability.test.ts`, `scheduling-cards.test.ts`, `scheduling-booking.test.ts`, `scheduling-inbox.test.ts` | Verified |
| **FR-07–12** My Work, Team Admin, Live Refresh & Mobile UI | G7 | `#59`, `#60`, `#61`, `#62` | `my-work.test.ts`, `team-admin.test.ts`, `live-refresh.test.ts` + live browser (`360x780` & `1280x800`) | Verified |
| **FR-13** Meeting Audio Consent, Bilingual STT & Minutes | G5 | `#19`, `#47`–`#53` | Voice round fixture (`spikes/voice/round.test.mjs`) only; live voice/STT not run | **Deferred (Excluded from v1.0)** |
