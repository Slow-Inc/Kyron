# Team Knowledge

Shared knowledge and decision memory for a software team: an agentic assistant that sits inside the tools the team already uses (Discord, GitHub, Google Calendar, meeting documents) instead of asking anyone to change how they work.

**Status: Phase 1 (G1 Core Foundation) — monorepo (`apps/api`, `apps/web`, `apps/desktop`, `packages/{config,contracts,database}`) with PostgreSQL RLS and full CI checks.**

## Documents

| Path | What it is |
|---|---|
| `docs/PoC.md` | Problem statement, scope, high-level architecture and the demo flow — the source document |
| `docs/MASTER_PLAN_V1.0.md` | Implementation plan: scope, stack, contracts, roadmap, release gates |
| `docs/agents/` | How work happens here — issue tracker, triage labels, workflow, domain glossary |
| `docs/OPEN-WORK-LEDGER.md` | What is open right now and where each piece of work stands |
| `docs/adr/` | Decision records and their convention |
| `CLAUDE.md` | The operating manual an agent reads at session start |

## Working in this repo

This repo is **agent-primary**: the coding agent is the main developer, so the documents above are its operating manual rather than team paperwork.

- Read `CLAUDE.md` first — it defines the session-start protocol.
- `bun install` installs the monorepo toolchain (`apps/`, `packages/`, `spikes/`, and markdownlint).
- `git config core.hooksPath .githooks` enables the git guards once per clone (they are opt-in by design).
- `bun run verify` runs Markdown lint (`docs:lint`), Biome (`lint`), TypeScript (`typecheck`), and Vitest (`test`). For Phase 0 spike suites run `bun run test:spikes` (see [Phase 0 versions and setup](docs/VERSIONS.md)).
- Every change maps to a GitHub issue, and every PR references one.
