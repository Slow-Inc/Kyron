# Post-Mortem: PR #90 Scrutinize Bug-Fix Record

- **Date:** 2026-12-22
- **Scope:** Follow-up to PR #90 (`2211f00`, Phase 2 & 3 for #9)
- **PR:** #96

## Summary

End-to-end `/scrutinize` tracing of PR #90 surfaced six concrete runtime and security defects across API input validation, PostgreSQL `SECURITY DEFINER` function grants, Q&A quota accounting, OpenCode session cancellation, webhook event handling, and dashboard view state classification.

## Root Causes and Fixes

1. **Pagination SQL 500 (`apps/api/src/app.ts`, `packages/database/src/github-sync.ts`)**
   - **Root cause:** `Number.parseInt(query.page, 10)` returned `NaN` for non-numeric query values, and unbounded integers overflowed PostgreSQL `OFFSET` bigint, producing HTTP 500.
   - **Fix:** Added `parsePositiveIntParam(raw, max)` enforcing `/^\d+$/`, `Number.isSafeInteger`, `>= 1`, and upper bounds (`page <= 100_000`, `pageSize <= 100`), returning HTTP 400 on invalid input.
   - **Validation:** Added `page=abc`, `page=0`, `page=1000000000000000000`, `pageSize=0`, and `pageSize=abc` assertions in `apps/api/src/github-sync.test.ts`.
2. **`PUBLIC` execute grants on `SECURITY DEFINER` functions (`packages/database/migrations/0001, 0002, 0004, 0007`)**
   - **Root cause:** PostgreSQL grants `EXECUTE` to `PUBLIC` by default on newly created functions; none of the nine `SECURITY DEFINER` helpers revoked `PUBLIC`.
   - **Fix:** Added `REVOKE ALL ON FUNCTION ... FROM PUBLIC;` before `GRANT EXECUTE ... TO kyron_app;` for all nine `SECURITY DEFINER` functions across migrations `0001`, `0002`, `0004`, and `0007`.
   - **Validation:** Added `has_function_privilege('public', ..., 'EXECUTE') === false` and `has_function_privilege('kyron_app', ..., 'EXECUTE') === true` assertions for all nine functions in `packages/database/src/rls.test.ts`.
3. **Quota burned on unauthorized/withheld Q&A requests (`apps/api/src/kyron-qa.ts`)**
   - **Root cause:** `UsageQuotaTracker.consume` ran before project membership and shared-channel audience checks.
   - **Fix:** Moved `quota.consume` after both authorization and audience privacy checks.
   - **Validation:** Verified in `apps/api/src/kyron-qa.test.ts` that `withheld_private` responses do not decrement quota.
4. **Late-resolving `createSession` leak (`packages/opencode-client/src/runner.ts`)**
   - **Root cause:** Aborting while `createSession` was in flight left `sessionID === null` when `finally` ran, leaking any session that resolved afterward.
   - **Fix:** Attached cleanup to `createPromise` to abort and delete the late session when `combinedSignal.aborted`.
   - **Validation:** Added late-resolving `createSession` timeout test in `packages/opencode-client/src/runner.test.ts`.
5. **Unsupported GitHub webhook events returning 400 (`apps/api/src/app.ts`)**
   - **Root cause:** Non-`pull_request`/`issues` events fell through to HTTP 400 (or failed repository parsing), triggering GitHub delivery retries.
   - **Fix:** Checked the supported-event allowlist right after `ping` and returned HTTP 200 `{ status: "ignored_event", event }`.
   - **Validation:** Added signed `push` delivery assertion in `apps/api/src/github-webhooks.test.ts`.
6. **API Readiness tab coupled to GitHub staleness (`apps/web/src/lib/project-views.ts`)**
   - **Root cause:** `classifyViewStates` derived `api` state from `githubIsStale`.
   - **Fix:** Kept `api` view state independent of `githubIsStale` (`empty` or `ready`).
   - **Validation:** Updated `apps/web/src/lib/project-views.test.ts` with explicit `ready` assertions.

## How It Slipped Through

- Existing tests only sent happy-path numeric pagination and compact `pull_request` webhook payloads.
- PGlite tests run as superuser unless `has_function_privilege('public', ...)` is explicitly asserted.
