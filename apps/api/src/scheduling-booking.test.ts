import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { SchedulingRequestRecord } from "@kyron/contracts";
import {
  applyMigrations,
  type CalendarBookingProvider,
  type FreeBusyProvider,
} from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-org', 'org@example.com', 'Mina Organizer'),
      ('user-dev', 'dev@example.com', 'Arun Dev');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-org', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member');
  `);
  return db;
}

describe("P6-04 (#57): Rechecked single booking, conflict blocking & uncertain-retry reconciliation", () => {
  it("books once after approval, blocks on conflict, and reconciles uncertain timeouts via bookingKey without duplicates", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-sched-booking-secret-0123456789",
    });

    let devBusySlots: Array<{ start: string; end: string }> = [];
    const createdByKey = new Map<string, string>();
    let createCalls = 0;
    let simulateTimeoutAfterCreate = false;
    let failImmediatePostErrorLookup = false;

    const freeBusyProvider: FreeBusyProvider = {
      async getBusyIntervals({ userId }) {
        if (userId === "user-dev") return { ok: true, busy: devBusySlots };
        return { ok: true, busy: [] };
      },
    };

    const calendarBookingProvider: CalendarBookingProvider = {
      async findEventByBookingKey({ bookingKey }) {
        if (failImmediatePostErrorLookup) {
          failImmediatePostErrorLookup = false;
          throw new Error("Simulated transient 503 during post-error reconcile");
        }
        const eventId = createdByKey.get(bookingKey);
        return eventId ? { found: true, eventId } : { found: false };
      },
      async createEvent({ bookingKey }) {
        createCalls += 1;
        const eventId = `gcal-evt-${createCalls}`;
        createdByKey.set(bookingKey, eventId);
        if (simulateTimeoutAfterCreate) {
          simulateTimeoutAfterCreate = false;
          failImmediatePostErrorLookup = true;
          throw new Error("Simulated network timeout after Google created the event");
        }
        return { eventId };
      },
    };

    let currentNow = new Date("2026-12-20T10:00:00.000Z");
    const app = buildApp(config, {
      db,
      sessionSecret: "test-booking-secret-0123456789",
      calendarEncryptionSecret: "test-booking-aes-secret-0123456789",
      freeBusyProvider,
      calendarBookingProvider,
      clock: () => currentNow,
    });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      return (res.json() as { token: string }).token;
    }

    async function connect(token: string, accountEmail: string) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/calendar/google/connect",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          accountEmail,
          scopes: [
            "https://www.googleapis.com/auth/calendar.freebusy",
            "https://www.googleapis.com/auth/calendar.events",
          ],
          accessToken: `tok-${accountEmail}`,
        },
      });
      expect(res.statusCode).toBe(201);
    }

    try {
      const orgToken = await login("org@example.com");
      const devToken = await login("dev@example.com");
      await connect(orgToken, "org@example.com");
      await connect(devToken, "dev@example.com");

      // --- Scenario A: Pending blocked -> Approved -> Booked once -> Retry idempotent ---
      const req1Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Design Review",
          slotStart: "2026-12-22T09:00:00.000Z",
          slotEnd: "2026-12-22T10:00:00.000Z",
          participantIds: ["user-dev"],
          expiresAt: "2026-12-21T18:00:00.000Z",
        },
      });
      const { request: req1 } = req1Res.json() as { request: SchedulingRequestRecord };

      // Booking before approval MUST be blocked (409) with 0 provider calls.
      const unapprovedBook = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(unapprovedBook.statusCode).toBe(409);
      expect(createCalls).toBe(0);

      // Participant accepts -> status becomes approved.
      const accept1 = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/respond`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "accept", expectedVersion: 1, now: "2026-12-20T10:00:00.000Z" },
      });
      expect(accept1.statusCode).toBe(200);

      // Non-organizer member cannot trigger booking (403).
      const devBookAttempt = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/book`,
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(devBookAttempt.statusCode).toBe(403);

      // Organizer books -> creates 1 event (201).
      const book1 = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(book1.statusCode).toBe(201);
      const book1Body = book1.json() as {
        outcome: string;
        externalEventId: string;
        request: SchedulingRequestRecord;
      };
      expect(book1Body.outcome).toBe("booked");
      expect(book1Body.externalEventId).toBe("gcal-evt-1");
      expect(book1Body.request.status).toBe("booked");
      expect(createCalls).toBe(1);

      // Retrying /book returns already_booked (200) without creating a duplicate.
      const book1Retry = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req1.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(book1Retry.statusCode).toBe(200);
      expect((book1Retry.json() as { outcome: string }).outcome).toBe("already_booked");
      expect(createCalls).toBe(1);

      // --- Scenario B: Uncertain timeout after remote create -> Retry reconciles with ZERO duplicates ---
      const req2Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Release Sync",
          slotStart: "2026-12-23T09:00:00.000Z",
          slotEnd: "2026-12-23T10:00:00.000Z",
          participantIds: ["user-dev"],
          expiresAt: "2026-12-22T18:00:00.000Z",
        },
      });
      const { request: req2 } = req2Res.json() as { request: SchedulingRequestRecord };
      await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req2.id}/respond`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "accept", expectedVersion: 1, now: "2026-12-20T10:00:00.000Z" },
      });

      simulateTimeoutAfterCreate = true;
      const uncertainAttempt = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req2.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(uncertainAttempt.statusCode).toBe(502);
      expect(createCalls).toBe(2);

      // Retry reconciles by bookingKey -> status becomes booked with gcal-evt-2 and NO third create call!
      const reconciledRetry = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req2.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(reconciledRetry.statusCode).toBe(200);
      const reconciledBody = reconciledRetry.json() as {
        outcome: string;
        externalEventId: string;
        request: SchedulingRequestRecord;
      };
      expect(reconciledBody.outcome).toBe("reconciled");
      expect(reconciledBody.externalEventId).toBe("gcal-evt-2");
      expect(reconciledBody.request.status).toBe("booked");
      expect(createCalls).toBe(2);

      // --- Scenario C: Last-minute conflict blocks booking (409) with 0 create calls ---
      const req3Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Incident Postmortem",
          slotStart: "2026-12-24T09:00:00.000Z",
          slotEnd: "2026-12-24T10:00:00.000Z",
          participantIds: ["user-dev"],
          expiresAt: "2026-12-23T18:00:00.000Z",
        },
      });
      const { request: req3 } = req3Res.json() as { request: SchedulingRequestRecord };
      await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req3.id}/respond`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "accept", expectedVersion: 1, now: "2026-12-20T10:00:00.000Z" },
      });

      // Dev becomes busy during that exact slot right before booking!
      devBusySlots = [{ start: "2026-12-24T09:15:00.000Z", end: "2026-12-24T09:45:00.000Z" }];
      const conflictBook = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req3.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(conflictBook.statusCode).toBe(409);
      const conflictBody = conflictBook.json() as {
        outcome: string;
        conflictingParticipants: string[];
        request: SchedulingRequestRecord;
      };
      expect(conflictBody.outcome).toBe("conflict");
      expect(conflictBody.conflictingParticipants).toEqual(["user-dev"]);
      expect(conflictBody.request.status).toBe("conflict");
      expect(createCalls).toBe(2);

      // --- Scenario D: Booking an approved request after expiresAt is rejected (409) ---
      devBusySlots = [];
      const req4Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Expired Approved Booking",
          slotStart: "2026-12-25T09:00:00.000Z",
          slotEnd: "2026-12-25T10:00:00.000Z",
          participantIds: ["user-dev"],
          expiresAt: "2026-12-21T18:00:00.000Z",
        },
      });
      const { request: req4 } = req4Res.json() as { request: SchedulingRequestRecord };
      await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req4.id}/respond`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "accept", expectedVersion: 1 },
      });

      currentNow = new Date("2026-12-22T00:00:00.000Z");
      const expiredBook = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${req4.id}/book`,
        headers: { authorization: `Bearer ${orgToken}` },
      });
      expect(expiredBook.statusCode).toBe(409);
      expect(createCalls).toBe(2);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
