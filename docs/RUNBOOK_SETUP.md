# KYRON Clean-Machine Setup & Smoke-Test Runbook

> Scope: **P8-05 (#67)** — Reproducible setup from a clean checkout without undocumented steps.

## 1. Prerequisites

- **Node.js 20+** (`node --version`)
- **Bun 1.1+** (`bun --version`)
- Optional (only for live OpenCode Go LLM calls): `.env.opencode.local` containing `OPENCODE_GO_API_KEY` (gitignored; seeded local mode and all automated tests work without external credentials).

## 2. Clean Setup Steps

1. Install workspace dependencies:

   ```bash
   bun install
   ```

2. Run the prerequisite doctor:

   ```bash
   bun run doctor
   ```

   If any prerequisite is missing, the doctor exits non-zero and prints the exact recovery command.

3. Run the seeded smoke test (health, seeded workspace, RLS/security boundaries, and PostgreSQL backup/restore drill):

   ```bash
   bun run smoke
   ```

4. Run the full verification suite (docs lint, Biome lint, TypeScript typecheck across all packages, apps and `tests/`, and full Vitest suite):

   ```bash
   bun run verify
   ```

5. Build production bundles:

   ```bash
   bun run build
   ```

## 3. Start Local Seeded Demo (API + Web)

Start the seeded API (default port `4000`, or set `API_PORT=4020` if `4000` is in use):

```bash
bun run dev:api
```

In a second terminal, start the Next.js web app (pointing `API_BASE_URL` at the API port):

```bash
bun run dev:web
```

Sign in with `lead@example.com` (owner of `Atlas Auth` and `Beacon Billing API`) or `dev@example.com` (member of `Atlas Auth` only).

## 4. Recovery for Common Issues

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `bun: command not found` | Bun not installed or not on `PATH` | Install Bun from `https://bun.sh/docs/installation` and reopen shell |
| `node_modules directory missing` | Dependencies not installed | Run `bun install` at repo root |
| `EADDRINUSE` on port `3000` or `4000` | Port already occupied | Set `API_PORT=4020`, `WEB_ORIGIN=http://127.0.0.1:3020`, `API_BASE_URL=http://127.0.0.1:4020` and start Next.js with `-p 3020` |
| Live LLM calls unavailable | `.env.opencode.local` absent | Create gitignored `.env.opencode.local` with `OPENCODE_GO_API_KEY=...` or use seeded local mode |
