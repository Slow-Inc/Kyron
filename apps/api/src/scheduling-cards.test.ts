import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { SchedulingRequestRecord } from "@kyron/contracts";
import { applyMigrations } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-org', 'org@example.com', 'Mina Organizer'),
      ('user-a', 'a@example.com', 'Arun Dev'),
      ('user-b', 'b@example.com', 'Noi Viewer'),
      ('user-uninvited', 'uninvited@example.com', 'Pim Member'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-org', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-a', 'member'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-b', 'viewer'),
      ('mem-4', 'ws-1', 'proj-alpha', 'user-uninvited', 'member'),
      ('mem-5', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

describe("P6-03 (#56): Scheduling card responses bound to actor, request, version and expiry", () => {
  it("handles Accept, Discuss, and Decline-with-reason while blocking wrong actors, replays, stale versions and expired cards", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-sched-cards-secret-0123456789",
    });
    let currentNow = new Date("2026-12-20T10:00:00.000Z");
    const app = buildApp(config, {
      db,
      sessionSecret: "test-sched-cards-secret-0123456789",
      clock: () => currentNow,
    });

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
      const orgToken = await login("org@example.com");
      const aToken = await login("a@example.com");
      const bToken = await login("b@example.com");
      const uninvitedToken = await login("uninvited@example.com");
      const otherToken = await login("other@example.com");

      // 1. Create a scheduling request inviting user-a and user-b (viewer).
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Architecture Sign-Off",
          slotStart: "2026-12-22T09:00:00.000Z",
          slotEnd: "2026-12-22T10:00:00.000Z",
          participantIds: ["user-a", "user-b"],
          expiresAt: "2026-12-21T18:00:00.000Z",
        },
      });
      expect(createRes.statusCode).toBe(201);
      const { request: req1 } = createRes.json() as { request: SchedulingRequestRecord };
      expect(req1.status).toBe("pending");
      expect(req1.version).toBe(1);

      // Wrong actor (in-project uninvited member AND cross-project user) rejected (403).
      const uninvitedRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${uninvitedToken}` },
        payload: { action: "accept", expectedVersion: 1 },
      });
      expect(uninvitedRes.statusCode).toBe(403);

      const crossRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${otherToken}` },
        payload: { action: "accept", expectedVersion: 1 },
      });
      expect(crossRes.statusCode).toBe(403);

      // Expired card rejected (409) using server clock even if client tries to send an earlier `now`.
      currentNow = new Date("2026-12-22T00:00:00.000Z");
      const expiredRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: { action: "accept", expectedVersion: 1, now: "2026-12-20T09:00:00.000Z" },
      });
      expect(expiredRes.statusCode).toBe(409);
      currentNow = new Date("2026-12-20T10:00:00.000Z");

      // Participant A accepts v1 with idempotencyKey -> stays pending (waiting for B).
      const aAccept = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: { action: "accept", expectedVersion: 1, idempotencyKey: "shared-key-1" },
      });
      expect(aAccept.statusCode).toBe(200);
      expect((aAccept.json() as { request: SchedulingRequestRecord }).request.status).toBe(
        "pending",
      );

      // Reusing the same idempotencyKey by another actor on the same request is rejected (409, never 500).
      const bKeyCollision = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${bToken}` },
        payload: { action: "accept", expectedVersion: 1, idempotencyKey: "shared-key-1" },
      });
      expect(bKeyCollision.statusCode).toBe(409);

      // Replay by participant A on v1 is rejected (409).
      const aReplay = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: { action: "accept", expectedVersion: 1 },
      });
      expect(aReplay.statusCode).toBe(409);

      // Participant B (viewer) accepts v1 -> all accepted -> approved + version bumps to 2.
      const bAccept = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${bToken}` },
        payload: { action: "accept", expectedVersion: 1 },
      });
      expect(bAccept.statusCode).toBe(200);
      const approvedReq = (bAccept.json() as { request: SchedulingRequestRecord }).request;
      expect(approvedReq.status).toBe("approved");
      expect(approvedReq.version).toBe(2);

      // Stale v1 card AND current v2 card cannot regress an already-approved request (409).
      const staleRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${bToken}` },
        payload: {
          action: "decline",
          reason: "Too late",
          expectedVersion: 1,
        },
      });
      expect(staleRes.statusCode).toBe(409);

      const postApprovedRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: {
          action: "accept",
          expectedVersion: 2,
        },
      });
      expect(postApprovedRes.statusCode).toBe(409);

      // 2. Discuss flow on a second request.
      const createDiscuss = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Release Go/No-Go",
          slotStart: "2026-12-23T09:00:00.000Z",
          slotEnd: "2026-12-23T09:30:00.000Z",
          participantIds: ["user-a"],
          expiresAt: "2026-12-22T18:00:00.000Z",
        },
      });
      const { request: req2 } = createDiscuss.json() as { request: SchedulingRequestRecord };
      const discussRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req2.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: {
          action: "discuss",
          reason: "Can we move 30m later?",
          expectedVersion: 1,
        },
      });
      expect(discussRes.statusCode).toBe(200);
      expect((discussRes.json() as { request: SchedulingRequestRecord }).request.status).toBe(
        "discuss",
      );

      // 3. Decline flow: missing reason rejected (400), with reason updates status to declined.
      const createDecline = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Sprint Retro",
          slotStart: "2026-12-24T09:00:00.000Z",
          slotEnd: "2026-12-24T10:00:00.000Z",
          participantIds: ["user-a"],
          expiresAt: "2026-12-23T18:00:00.000Z",
        },
      });
      const { request: req3 } = createDecline.json() as { request: SchedulingRequestRecord };

      const declineNoReason = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req3.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: { action: "decline", expectedVersion: 1 },
      });
      expect(declineNoReason.statusCode).toBe(400);

      const declineWithReason = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req3.id}/respond`,
        headers: { authorization: `Bearer ${aToken}` },
        payload: {
          action: "decline",
          reason: "Conflict with production deploy",
          expectedVersion: 1,
        },
      });
      expect(declineWithReason.statusCode).toBe(200);
      const declinedReq = (declineWithReason.json() as { request: SchedulingRequestRecord })
        .request;
      expect(declinedReq.status).toBe("declined");
      expect(declinedReq.responses[0]?.reason).toBe("Conflict with production deploy");
    } finally {
      await app.close();
      await db.close();
    }
  });
});
