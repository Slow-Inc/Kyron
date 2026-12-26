import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { SchedulingRequestRecord } from "@kyron/contracts";
import { applyMigrations } from "@kyron/database";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { issueSessionToken } from "./auth.ts";

const SECRET = "test-reschedule-secret-0123456789abc";
const PATH = "/api/v1/projects/proj-1/scheduling/requests";
let now = new Date("2026-12-20T10:00:00.000Z");
const db = new PGlite();
/** Google's side: the booking key of every event that it has. */
const events = new Set<string>();
let google: "works" | "loses replies" | "is slow" | "is down" = "works";
let isBusy = false;
const app = buildApp(parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET }), {
  db,
  sessionSecret: SECRET,
  calendarEncryptionSecret: SECRET,
  freeBusyProvider: {
    getBusyIntervals: async ({ windowStart: start, windowEnd: end }) => ({
      ok: true,
      busy: isBusy ? [{ start, end }] : [],
    }),
  },
  calendarBookingProvider: {
    findEventByBookingKey: async ({ bookingKey }) => {
      const isLost = google === "loses replies" && events.has(bookingKey);
      if (google === "is down" || isLost) throw new Error("Google cannot be reached");
      if (google === "is slow") {
        google = "works";
        return { found: false };
      }
      return events.has(bookingKey) ? { found: true, eventId: "event-1" } : { found: false };
    },
    createEvent: async ({ bookingKey }) => {
      events.add(bookingKey);
      if (google === "loses replies") throw new Error("Google's reply was lost");
      return { eventId: "event-1" };
    },
  },
  clock: () => now,
});

const post = async (userId: string, path: string, payload: object = {}) => {
  const res = await app.inject({
    method: "POST",
    url: `${PATH}${path}`,
    headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
    payload,
  });
  const body = res.json() as { request?: SchedulingRequestRecord; error?: string };
  return { status: res.statusCode, request: body.request, error: body.error };
};
const SLOT = {
  slotStart: "2026-12-22T09:00:00.000Z",
  slotEnd: "2026-12-22T10:00:00.000Z",
  expiresAt: "2026-12-22T09:00:00.000Z",
};
const NEW_SLOT = {
  slotStart: "2026-12-23T09:00:00.000Z",
  slotEnd: "2026-12-23T10:00:00.000Z",
  expiresAt: "2026-12-23T09:00:00.000Z",
};
const create = async (slot: object = {}) => {
  const participantIds = ["user-dev"];
  return post("user-org", "", { title: "Review", participantIds, ...SLOT, ...slot });
};
const createId = async () => (await create()).request?.id ?? "";

beforeAll(async () => {
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'team', 'Team');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Lead'),
      ('user-org', 'org@example.com', 'Organizer'),
      ('user-dev', 'dev@example.com', 'Dev');
    INSERT INTO projects (id, workspace_id, slug, name, summary)
      VALUES ('proj-1', 'ws-1', 'one', 'One', 'Project');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('m1', 'ws-1', 'proj-1', 'user-lead', 'owner'),
      ('m2', 'ws-1', 'proj-1', 'user-org', 'member'),
      ('m3', 'ws-1', 'proj-1', 'user-dev', 'member');
  `);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("a meeting time", () => {
  it("must still be ahead, and so must the deadline to answer", async () => {
    expect((await create()).status).toBe(201);
    const past = "2026-12-20T09:59:00.000Z";
    expect((await create({ slotStart: past })).status).toBe(400);
    expect((await create({ expiresAt: past })).status).toBe(400);
  });

  it("is not booked once it has begun", async () => {
    const id = await createId();
    await db.query(
      "UPDATE scheduling_requests SET status = 'approved', expires_at = $2 WHERE id = $1",
      [id, "2026-12-30T00:00:00.000Z"],
    );
    await app.inject({
      method: "POST",
      url: "/api/v1/calendar/google/connect",
      headers: { authorization: `Bearer ${issueSessionToken("user-org", SECRET)}` },
      payload: {
        accountEmail: "org@example.com",
        accessToken: "token",
        scopes: ["https://www.googleapis.com/auth/calendar.freebusy"],
      },
    });
    now = new Date("2026-12-22T09:30:00.000Z");
    const booked = await post("user-org", `/${id}/book`);
    now = new Date("2026-12-20T10:00:00.000Z");
    expect(booked).toMatchObject({ status: 409, error: expect.stringContaining("already begun") });
  });
});

describe("a new time for a request that needs one", () => {
  it("asks everyone again after somebody wanted to discuss or declined", async () => {
    for (const action of ["discuss", "decline"]) {
      const id = await createId();
      await post("user-dev", `/${id}/respond`, { action, expectedVersion: 1, reason: "Busy" });
      const moved = await post("user-org", `/${id}/reschedule`, {
        expectedVersion: 2,
        ...NEW_SLOT,
      });
      expect(moved.status).toBe(200);
      expect(moved.request).toMatchObject({ status: "pending", version: 3, ...NEW_SLOT });
      const accepted = await post("user-dev", `/${id}/respond`, {
        action: "accept",
        expectedVersion: 3,
      });
      expect(accepted.request?.status).toBe("approved");
    }
  });

  it("comes from the organizer or a manager only", async () => {
    const id = await createId();
    await post("user-dev", `/${id}/respond`, { action: "discuss", expectedVersion: 1 });
    const body = { expectedVersion: 2, ...NEW_SLOT };
    expect((await post("user-dev", `/${id}/reschedule`, body)).status).toBe(403);
    expect((await post("user-lead", `/${id}/reschedule`, body)).status).toBe(200);
  });

  it("is refused for a past time, an old version and a request that is still open", async () => {
    const id = await createId();
    const move = (change: object) =>
      post("user-org", `/${id}/reschedule`, { expectedVersion: 1, ...NEW_SLOT, ...change });
    expect((await move({})).status, "still waiting for answers").toBe(409);
    await post("user-dev", `/${id}/respond`, { action: "discuss", expectedVersion: 1 });
    expect((await move({})).status, "old version").toBe(409);
    const past = { expectedVersion: 2, slotStart: "2026-12-19T09:00:00.000Z" };
    expect((await move(past)).status).toBe(400);
    expect((await move({ expectedVersion: 2, slotEnd: NEW_SLOT.slotStart })).status).toBe(400);
  });

  it("may follow a request that nobody answered in time", async () => {
    const id = await createId();
    now = new Date("2026-12-22T12:00:00.000Z");
    const moved = await post("user-org", `/${id}/reschedule`, { expectedVersion: 1, ...NEW_SLOT });
    now = new Date("2026-12-20T10:00:00.000Z");
    expect(moved.request).toMatchObject({ status: "pending", version: 2 });
  });
});

describe("a booking whose reply was lost", () => {
  const LATE = new Date("2026-12-22T12:00:00.000Z");
  const connect = (userId: string) =>
    app.inject({
      method: "POST",
      url: "/api/v1/calendar/google/connect",
      headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
      payload: {
        accountEmail: `${userId}@example.com`,
        accessToken: "token",
        scopes: ["https://www.googleapis.com/auth/calendar.freebusy"],
      },
    });
  /** Google has the event, but KYRON was not told. Then the last day to answer passes. */
  const loseReply = async () => {
    for (const userId of ["user-org", "user-dev"]) await connect(userId);
    const id = await createId();
    await post("user-dev", `/${id}/respond`, { action: "accept", expectedVersion: 1 });
    events.clear();
    google = "loses replies";
    expect((await post("user-org", `/${id}/book`)).status).toBe(502);
    google = "works";
    expect(events.size).toBe(1);
    now = LATE;
    return id;
  };
  afterEach(() => {
    now = new Date("2026-12-20T10:00:00.000Z");
    google = "works";
    isBusy = false;
  });

  it("is found again by booking, even after the last day to answer", async () => {
    const id = await loseReply();
    const booked = await post("user-org", `/${id}/book`);
    expect(booked).toMatchObject({ status: 200, request: { status: "booked" } });
  });

  it("does not become a second event through a new time", async () => {
    const id = await loseReply();
    const move = () => post("user-org", `/${id}/reschedule`, { expectedVersion: 2, ...NEW_SLOT });
    google = "is down";
    expect((await move()).status, "nobody knows whether there is an event").toBe(502);
    google = "works";
    expect(await move()).toMatchObject({ status: 409, error: expect.stringContaining("booked") });
    const saved = await db.query("SELECT status FROM scheduling_requests WHERE id = $1", [id]);
    expect(saved.rows).toEqual([{ status: "booked" }]);
  });

  it("does not become a second event after the organizer disconnects the calendar", async () => {
    const id = await loseReply();
    const move = () => post("user-org", `/${id}/reschedule`, { expectedVersion: 2, ...NEW_SLOT });
    await app.inject({
      method: "POST",
      url: "/api/v1/calendar/google/revoke",
      headers: { authorization: `Bearer ${issueSessionToken("user-org", SECRET)}` },
    });
    expect((await move()).status).toBe(502);
    await connect("user-org");
    expect(await move()).toMatchObject({ status: 409, error: expect.stringContaining("booked") });
  });

  it("is not a conflict with itself when Google shows it late", async () => {
    const id = await loseReply();
    now = new Date("2026-12-20T10:00:00.000Z");
    google = "is slow";
    isBusy = true;
    const booked = await post("user-org", `/${id}/book`);
    expect(booked).toMatchObject({ status: 200, request: { status: "booked" } });
  });
});
