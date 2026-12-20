# Team Knowledge

Shared knowledge and decision memory for a software team: an agentic assistant that sits inside the tools the team already uses (Discord, GitHub, Google Calendar, meeting documents) instead of asking anyone to change how they work.

**Status: planning baseline — no application code yet.** The repository holds the product definition, the master plan, and the agent operating layer that governs how work happens here.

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
- `bun install` installs the docs toolchain and Phase 0 spike dependencies.
- `git config core.hooksPath .githooks` enables the git guards once per clone (they are opt-in by design).
- `bun run verify` runs Markdown lint (`docs:lint`) and all six Phase 0 spike suites in `spikes/` (`test:opencode`, `test:discord`, `test:voice`, `test:github`, `test:calendar`, `test:providers`). See [Phase 0 versions and setup](docs/VERSIONS.md).
- Every change maps to a GitHub issue, and every PR references one.
