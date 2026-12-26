import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations, deliverPendingOutbox } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');

    INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
      ('feat-alpha', 'ws-1', 'proj-alpha', 'Alpha Feature', 'user-dev', 'in_progress');

    INSERT INTO tasks (id, workspace_id, project_id, feature_id, title, owner_id, status) VALUES
      ('task-1', 'ws-1', 'proj-alpha', 'feat-alpha', 'Implement OAuth', 'user-dev', 'in_progress');
  `);
  return db;
}

describe("P1-05 (#31): Audit trail and transactional outbox deduplication", () => {
  it("records one visible audit event per valid assignment edit, none on invalid edits, and deduplicates across retries and restarts", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-audit-secret-0123456789abcdef",
    });
    const app = buildApp(config, { db });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { token: string }).token;
    }

    try {
      const leadToken = await login("lead@example.com");
      const otherToken = await login("other@example.com");

      // 1. Invalid edits (foreign owner 400, bad status 400, stale version 409) must produce ZERO audit/outbox events.
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: "/api/v1/projects/proj-alpha/tasks/task-1",
            headers: { authorization: `Bearer ${leadToken}` },
            payload: { version: 1, ownerId: "user-other" },
          })
        ).statusCode,
      ).toBe(400);

      expect(
        (
          await app.inject({
            method: "PATCH",
            url: "/api/v1/projects/proj-alpha/tasks/task-1",
            headers: { authorization: `Bearer ${leadToken}` },
            payload: { version: 99, ownerId: "user-lead" },
          })
        ).statusCode,
      ).toBe(409);

      const auditBefore = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/audit",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(auditBefore.statusCode).toBe(200);
      expect(auditBefore.json()).toEqual({ events: [] });

      // 2. One valid assignment edit produces exactly ONE visible audit event.
      const editRes = await app.inject({
        method: "PATCH",
        url: "/api/v1/projects/proj-alpha/tasks/task-1",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, ownerId: "user-lead" },
      });
      expect(editRes.statusCode).toBe(200);

      const auditAfter = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/audit",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(auditAfter.statusCode).toBe(200);
      const { events } = auditAfter.json() as {
        events: Array<{
          eventId: string;
          entityType: string;
          entityId: string;
          action: string;
          payload: { previousOwnerId: string; ownerId: string };
        }>;
      };
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventId: "task:task-1:v2:updated",
        entityType: "task",
        entityId: "task-1",
        action: "updated",
        payload: { previousOwnerId: "user-dev", ownerId: "user-lead" },
      });

      // Cross-project user cannot view audit events (403).
      const crossAudit = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/audit",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossAudit.statusCode).toBe(403);

      // 3. Outbox delivery: two transient failures increment attempts to 2 while staying pending,
      //    retry after simulated restart delivers ONCE, and subsequent retries deliver ZERO duplicates.
      const deliveredIds: string[] = [];
      let remainingFailures = 2;

      const firstAttempt = await deliverPendingOutbox(db, async (event) => {
        if (remainingFailures > 0) {
          remainingFailures -= 1;
          throw new Error("Transient transport outage");
        }
        deliveredIds.push(event.eventId);
      });
      expect(firstAttempt).toEqual({ delivered: 0, failed: 1 });
      expect(deliveredIds).toEqual([]);

      // It waits before the next attempt.
      const tooEarly = await deliverPendingOutbox(db, async () => {});
      expect(tooEarly).toEqual({ delivered: 0, failed: 0 });
      const waitIsOver = () => db.query("UPDATE outbox_events SET next_attempt_at = now()");
      await waitIsOver();
      const secondFailure = await deliverPendingOutbox(db, async (event) => {
        if (remainingFailures > 0) {
          remainingFailures -= 1;
          throw new Error("Transient transport outage 2");
        }
        deliveredIds.push(event.eventId);
      });
      expect(secondFailure).toEqual({ delivered: 0, failed: 1 });

      const outboxState = await db.query<{ status: string; attempts: number }>(
        `SELECT status, attempts FROM outbox_events WHERE event_id = $1`,
        ["task:task-1:v2:updated"],
      );
      expect(outboxState.rows[0]).toEqual({ status: "pending", attempts: 2 });
      await waitIsOver();

      // Simulated overlapping concurrent workers must claim atomically and invoke deliver ONLY ONCE.
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let callbackCalls = 0;

      const workerA = deliverPendingOutbox(db, async (event) => {
        callbackCalls += 1;
        releaseFirst();
        await new Promise((resolve) => setTimeout(resolve, 25));
        deliveredIds.push(event.eventId);
      });
      await firstStarted;
      const workerB = deliverPendingOutbox(db, async (event) => {
        callbackCalls += 1;
        deliveredIds.push(event.eventId);
      });

      const [resA, resB] = await Promise.all([workerA, workerB]);
      expect(resA.delivered + resB.delivered).toBe(1);
      expect(resA.failed + resB.failed).toBe(0);
      expect(callbackCalls).toBe(1);
      expect(deliveredIds).toEqual(["task:task-1:v2:updated"]);

      // Another retry / restart finds zero pending events and never duplicates delivery.
      const secondRestart = await deliverPendingOutbox(db, async (event) => {
        deliveredIds.push(event.eventId);
      });
      expect(secondRestart).toEqual({ delivered: 0, failed: 0 });
      expect(deliveredIds).toEqual(["task:task-1:v2:updated"]);

      // 4. Crash-after-claim recovery: if a worker crashes while holding a 'processing' lease,
      //    active leases are not stolen, and expired leases are reclaimed and delivered once.
      const secondEditRes = await app.inject({
        method: "PATCH",
        url: "/api/v1/projects/proj-alpha/tasks/task-1",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 2, status: "done" },
      });
      expect(secondEditRes.statusCode).toBe(200);

      // Simulate worker claiming the row and crashing before mark/record.
      const crashedClaim = await db.query<{ event_id: string }>(
        `SELECT event_id FROM kyron_claim_pending_outbox(60)`,
      );
      expect(crashedClaim.rows.map((r) => r.event_id)).toEqual(["task:task-1:v3:updated"]);

      // While lease is still fresh (<60s), another worker must not steal it.
      const beforeLeaseExpiry = await deliverPendingOutbox(
        db,
        async (event) => {
          deliveredIds.push(event.eventId);
        },
        { leaseSeconds: 60 },
      );
      expect(beforeLeaseExpiry).toEqual({ delivered: 0, failed: 0 });

      // Once claimed_at ages past the lease window, a restarted worker reclaims and delivers once.
      await db.query(
        `UPDATE outbox_events
         SET claimed_at = now() - interval '120 seconds'
         WHERE event_id = $1`,
        ["task:task-1:v3:updated"],
      );
      const afterLeaseExpiry = await deliverPendingOutbox(
        db,
        async (event) => {
          deliveredIds.push(event.eventId);
        },
        { leaseSeconds: 60 },
      );
      expect(afterLeaseExpiry).toEqual({ delivered: 1, failed: 0 });
      expect(deliveredIds).toEqual(["task:task-1:v2:updated", "task:task-1:v3:updated"]);

      const reclaimedRow = await db.query<{ status: string; claimed_at: string | null }>(
        `SELECT status, claimed_at FROM outbox_events WHERE event_id = $1`,
        ["task:task-1:v3:updated"],
      );
      expect(reclaimedRow.rows[0]).toEqual({ status: "delivered", claimed_at: null });
    } finally {
      await app.close();
      await db.close();
    }
  });
});
