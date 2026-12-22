import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { MutualAvailabilityResponse } from "@kyron/contracts";
import { applyMigrations, type FreeBusyProvider } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-bkk', 'bkk@example.com', 'Mina Bangkok'),
      ('user-ny', 'ny@example.com', 'Sam NewYork'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-bkk', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-ny', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

describe("P6-02 (#55): Mutual availability across time zones & DST without titles or false availability", () => {
  it("intersects slots across Bangkok and New York DST spring-forward without leaking titles, and never treats unavailable access as free", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-availability-secret-0123456789",
    });

    let simulateNyProviderError = false;
    const freeBusyProvider: FreeBusyProvider = {
      async getBusyIntervals({ userId }) {
        if (userId === "user-ny" && simulateNyProviderError) {
          return { ok: false, reason: "google_403_insufficient_scope" };
        }
        if (userId === "user-ny") {
          // Include an extra private title field to prove it is strictly stripped and never leaked.
          const busyWithHiddenTitle = [
            {
              start: "2026-03-07T14:00:00.000Z", // 09:00-10:00 EST (pre-DST)
              end: "2026-03-07T15:00:00.000Z",
              title: "SECRET_MEDICAL_APPOINTMENT",
            },
          ] as unknown as Array<{ start: string; end: string }>;
          return { ok: true, busy: busyWithHiddenTitle };
        }
        return { ok: true, busy: [] };
      },
    };

    const app = buildApp(config, {
      db,
      sessionSecret: "test-avail-session-secret-0123456789",
      calendarEncryptionSecret: "test-avail-aes-secret-0123456789",
      freeBusyProvider,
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

    async function connect(token: string, accountEmail: string) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/calendar/google/connect",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          accountEmail,
          scopes: ["https://www.googleapis.com/auth/calendar.freebusy"],
          accessToken: `tok-${accountEmail}`,
        },
      });
      expect(res.statusCode).toBe(201);
    }

    try {
      const bkkToken = await login("bkk@example.com");
      const nyToken = await login("ny@example.com");
      const otherToken = await login("other@example.com");

      // Connect ONLY user-bkk first; user-ny is NOT connected yet.
      await connect(bkkToken, "bkk@example.com");

      // 1. Unavailable access (user-ny disconnected) MUST return complete=false and 0 slots.
      const disconnectedRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-bkk", "user-ny"],
          windowStart: "2026-03-07T13:00:00.000Z",
          windowEnd: "2026-03-07T16:00:00.000Z",
          durationMinutes: 60,
          stepMinutes: 60,
          participantTimeZones: {
            "user-bkk": "Asia/Bangkok",
            "user-ny": "America/New_York",
          },
          workStartHour: 9,
          workEndHour: 23,
        },
      });
      expect(disconnectedRes.statusCode).toBe(200);
      const disconnectedBody = disconnectedRes.json() as MutualAvailabilityResponse;
      expect(disconnectedBody.complete).toBe(false);
      expect(disconnectedBody.unavailableParticipants).toEqual(["user-ny"]);
      expect(disconnectedBody.slots).toEqual([]);

      // 2. Connect user-ny and query across the 2026-03-08 US DST spring-forward transition.
      await connect(nyToken, "ny@example.com");

      // Pre-DST (2026-03-07, NY is EST = UTC-5):
      // 13:00Z = 08:00 EST (outside 09:00 workStart)
      // 14:00Z = 09:00 EST (busy for user-ny)
      // 15:00Z = 10:00 EST = 22:00 BKK (FREE for both!)
      const preDstRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-bkk", "user-ny"],
          windowStart: "2026-03-07T13:00:00.000Z",
          windowEnd: "2026-03-07T16:00:00.000Z",
          durationMinutes: 60,
          stepMinutes: 60,
          participantTimeZones: {
            "user-bkk": "Asia/Bangkok",
            "user-ny": "America/New_York",
          },
          workStartHour: 9,
          workEndHour: 23,
        },
      });
      expect(preDstRes.statusCode).toBe(200);
      const preDstBody = preDstRes.json() as MutualAvailabilityResponse;
      expect(preDstBody.complete).toBe(true);
      expect(preDstBody.slots).toHaveLength(1);
      expect(preDstBody.slots[0]?.start).toBe("2026-03-07T15:00:00.000Z");
      expect(preDstBody.slots[0]?.localViews["user-ny"]).toEqual({
        timeZone: "America/New_York",
        startLocal: "2026-03-07 10:00",
        endLocal: "2026-03-07 11:00",
      });
      expect(preDstBody.slots[0]?.localViews["user-bkk"]).toEqual({
        timeZone: "Asia/Bangkok",
        startLocal: "2026-03-07 22:00",
        endLocal: "2026-03-07 23:00",
      });
      // Private event title MUST NEVER appear in the response.
      expect(JSON.stringify(preDstBody)).not.toContain("SECRET_MEDICAL_APPOINTMENT");
      expect(JSON.stringify(preDstBody)).not.toContain("title");

      // Post-DST (2026-03-08, NY springs forward to EDT = UTC-4):
      // 13:00Z is NOW 09:00 EDT = 20:00 BKK (FREE for both!)
      const postDstRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-bkk", "user-ny"],
          windowStart: "2026-03-08T13:00:00.000Z",
          windowEnd: "2026-03-08T14:00:00.000Z",
          durationMinutes: 60,
          stepMinutes: 60,
          participantTimeZones: {
            "user-bkk": "Asia/Bangkok",
            "user-ny": "America/New_York",
          },
          workStartHour: 9,
          workEndHour: 23,
        },
      });
      expect(postDstRes.statusCode).toBe(200);
      const postDstBody = postDstRes.json() as MutualAvailabilityResponse;
      expect(postDstBody.complete).toBe(true);
      expect(postDstBody.slots).toHaveLength(1);
      expect(postDstBody.slots[0]?.localViews["user-ny"]?.startLocal).toBe("2026-03-08 09:00");
      expect(postDstBody.slots[0]?.localViews["user-bkk"]?.startLocal).toBe("2026-03-08 20:00");

      // 3. Provider lookup failure for user-ny MUST return complete=false and 0 slots.
      simulateNyProviderError = true;
      const errorRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-bkk", "user-ny"],
          windowStart: "2026-03-08T13:00:00.000Z",
          windowEnd: "2026-03-08T14:00:00.000Z",
          durationMinutes: 60,
          stepMinutes: 60,
          participantTimeZones: {
            "user-bkk": "Asia/Bangkok",
            "user-ny": "America/New_York",
          },
          workStartHour: 9,
          workEndHour: 23,
        },
      });
      expect(errorRes.statusCode).toBe(200);
      const errorBody = errorRes.json() as MutualAvailabilityResponse;
      expect(errorBody.complete).toBe(false);
      expect(errorBody.unavailableParticipants).toEqual(["user-ny"]);
      expect(errorBody.slots).toEqual([]);

      // 4. Foreign participant rejected (400), cross-project actor rejected (403).
      const foreignParticipantRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-bkk", "user-other"],
          windowStart: "2026-03-08T13:00:00.000Z",
          windowEnd: "2026-03-08T14:00:00.000Z",
          durationMinutes: 60,
        },
      });
      expect(foreignParticipantRes.statusCode).toBe(400);

      const crossProjectRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${otherToken}` },
        payload: {
          participantIds: ["user-bkk"],
          windowStart: "2026-03-08T13:00:00.000Z",
          windowEnd: "2026-03-08T14:00:00.000Z",
          durationMinutes: 60,
        },
      });
      expect(crossProjectRes.statusCode).toBe(403);

      // 5. Oversized window (>31 days) rejected with 400 to prevent CPU stalls.
      const hugeWindowRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-bkk"],
          windowStart: "2026-01-01T00:00:00.000Z",
          windowEnd: "2027-01-01T00:00:00.000Z",
          durationMinutes: 30,
          stepMinutes: 15,
        },
      });
      expect(hugeWindowRes.statusCode).toBe(400);

      // 6. DST fall-back repeated local hour (America/New_York 2026-11-01 05:30Z-06:30Z = 01:30 EDT -> 01:30 EST)
      // MUST be accepted as a valid 60-minute slot.
      simulateNyProviderError = false;
      const fallBackRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/availability",
        headers: { authorization: `Bearer ${bkkToken}` },
        payload: {
          participantIds: ["user-ny"],
          windowStart: "2026-11-01T05:30:00.000Z",
          windowEnd: "2026-11-01T06:30:00.000Z",
          durationMinutes: 60,
          stepMinutes: 60,
          participantTimeZones: { "user-ny": "America/New_York" },
          workStartHour: 0,
          workEndHour: 24,
        },
      });
      expect(fallBackRes.statusCode).toBe(200);
      const fallBackBody = fallBackRes.json() as MutualAvailabilityResponse;
      expect(fallBackBody.slots).toHaveLength(1);
      expect(fallBackBody.slots[0]?.start).toBe("2026-11-01T05:30:00.000Z");
    } finally {
      await app.close();
      await db.close();
    }
  });
});
