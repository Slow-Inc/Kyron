# KYRON — Product Definition

> Shared knowledge, decision memory, delivery evidence, and privacy-safe scheduling for software teams.

## Target Users & Core Problems Solved

- **Developers (`member`):** Need to see assigned scope (`My Work`) without noisy rankings, check whether an API is actually deployed in `staging`/`production`, and recover why a past technical decision changed.
- **Team Leads (`owner` / `maintainer`):** Need deterministic project progress (with explicit scope and staleness flags), immutable decision history with reviewer sign-off, lead-only team/integration health administration, and conflict-free scheduling across time zones.
- **Reviewers & Stakeholders (`viewer`):** Need read-only access to cited answers, decision evidence graphs, and approved meeting minutes strictly within permitted projects.

## Delivered Product Capabilities (v1.0-core + Phase 5 Backend)

1. **Workspace & Planning (G1):** Project switcher, features, tasks, 1-level subtasks with weights, API endpoint plans, append-only audit trail, and idempotent outbox.
2. **GitHub Evidence (G2):** Read-only repository bindings, paginated sync with stale detection, signed HMAC-SHA256 webhook reconciliation, per-environment API readiness, and scope-aware progress projections.
3. **Cited Team Q&A (G3):** Unified Web & Discord Q&A backed by scoped MCP tools, dated citations, audience permission checks, and strict `UNKNOWN` abstention.
4. **Knowledge & Decision Memory (G4):** Versioned private documents with immutable `sourceLocator`, cross-revision hybrid passage search, Decision Memory (`draft` → `confirmed` → `superseded`), time-scoped (`asOf`) Knowledge MCP, and interactive Evidence Trace Graph.
5. **Privacy-Safe Scheduling (G6):** Minimal-scope encrypted Google Calendar connect/revoke, DST-aware cross-timezone mutual availability without titles, actor/version/expiry-bound scheduling cards, idempotent single booking with conflict guard, and synchronized Inbox.
6. **Dashboard & Team Admin (G7):** Weighted My Work, lead-only Team Admin & Integration Health, live refresh/reconnect with revocation wipe, and mobile-first (`360x780`) + keyboard-accessible navigation.
7. **Meeting Intelligence Backend (G5 — AFK Complete, Live Audio Gated):** Unanimous consent & revalidation state machine, private speaker track finalization, revisioned bilingual transcripts, sourced draft minutes, publish/retract search consistency, `manual_import` history, and mention-only meeting suggestions.
