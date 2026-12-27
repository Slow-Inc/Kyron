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
let google: "works" | "loses replies" | "is slow" | "hides events" | "is down" = "works";
let createCalls = 0;
let isBusy = false;
/** Only these people are busy. */
let busyPeople: string[] = [];
/** The people whose calendar Google does not show. */
let unreadable: string[] = [];
/** The organizer deleted the event in Google, so its ID cannot be used again. */
let isDeleted = false;
/** What another API process does while this one asks Google. */
let meanwhile = async () => {};
/** What it does while Google creates the event. */
let whileCreating = async () => {};
const app = buildApp(parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET }), {
  db,
  sessionSecret: SECRET,
  calendarEncryptionSecret: SECRET,
  freeBusyProvider: {
    getBusyIntervals: async ({ userId, windowStart: start, windowEnd: end }) => {
      await meanwhile();
      return unreadable.includes(userId)
        ? { ok: false, reason: "timeout" }
        : { ok: true, busy: isBusy || busyPeople.includes(userId) ? [{ start, end }] : [] };
    },
  },
  calendarBookingProvider: {
    findEventByBookingKey: async ({ bookingKey }) => {
      await meanwhile();
      if (google === "hides events") return { found: false };
      const isLost = google === "loses replies" && events.has(bookingKey);
      if (google === "is down" || isLost) throw new Error("Google cannot be reached");
      if (google === "is slow") {
        google = "works";
        return { found: false };
      }
      if (isDeleted) return { found: false, isDeleted };
      return events.has(bookingKey) ? { found: true, eventId: "event-1" } : { found: false };
    },
    createEvent: async ({ bookingKey }) => {
      createCalls += 1;
      events.add(bookingKey);
      await whileCreating();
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
  const body = res.json() as {
    request?: SchedulingRequestRecord;
    error?: string;
    outcome?: string;
    conflictingParticipants?: string[];
    unreadableParticipants?: string[];
  };
  return { status: res.statusCode, ...body };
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
// So that a failed test does not make the next ones fail too.
afterEach(async () => {
  await db.query("UPDATE project_memberships SET revoked_at = NULL");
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
    const afterStart = { expiresAt: "2026-12-22T09:00:01.000Z" };
    expect((await create(afterStart)).status, "answers after the start").toBe(400);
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
    const afterStart = { expectedVersion: 2, expiresAt: NEW_SLOT.slotEnd };
    expect((await move(afterStart)).status, "answers after the start").toBe(400);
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

const disconnect = (userId: string) =>
  app.inject({
    method: "POST",
    url: "/api/v1/calendar/google/revoke",
    headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
  });
const connect = (userId: string, accountEmail = `${userId}@example.com`) =>
  app.inject({
    method: "POST",
    url: "/api/v1/calendar/google/connect",
    headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
    payload: {
      accountEmail,
      accessToken: "token",
      scopes: ["https://www.googleapis.com/auth/calendar.freebusy"],
    },
  });

describe("a calendar that cannot be read", () => {
  afterEach(() => {
    now = new Date("2026-12-20T10:00:00.000Z");
    unreadable = [];
    isBusy = false;
    meanwhile = async () => {};
  });
  const approve = async (participantId: string) => {
    for (const userId of ["user-org", "user-dev"]) await connect(userId);
    const id = (await create({ participantIds: [participantId] })).request?.id ?? "";
    await post(participantId, `/${id}/respond`, { action: "accept", expectedVersion: 1 });
    return id;
  };

  it("stops the booking, but keeps every answer for the next try", async () => {
    const id = await approve("user-dev");
    unreadable = ["user-dev"];
    createCalls = 0;
    expect(await post("user-org", `/${id}/book`)).toMatchObject({
      status: 409,
      outcome: "calendar_unavailable",
      unreadableParticipants: ["user-dev"],
      request: { status: "approved", version: 2 },
    });
    expect(createCalls).toBe(0);
    unreadable = [];
    expect(await post("user-org", `/${id}/book`)).toMatchObject({ status: 201 });
  });

  it("stops when another process tries in another account meanwhile", async () => {
    const id = await approve("user-dev");
    createCalls = 0;
    meanwhile = async () => {
      await db.query("UPDATE scheduling_requests SET booking_account_email = $2 WHERE id = $1", [
        id,
        "private@example.com",
      ]);
    };
    expect((await post("user-org", `/${id}/book`)).status).toBe(409);
    expect(createCalls).toBe(0);
  });

  it("is also one that was never connected", async () => {
    const id = await approve("user-lead");
    expect(await post("user-org", `/${id}/book`)).toMatchObject({
      status: 409,
      outcome: "calendar_unavailable",
      unreadableParticipants: ["user-lead"],
    });
  });

  it("does not hide that somebody else is busy", async () => {
    const id = await approve("user-dev");
    unreadable = ["user-org"];
    isBusy = true;
    expect(await post("user-org", `/${id}/book`)).toMatchObject({
      outcome: "conflict",
      conflictingParticipants: ["user-dev"],
      request: { status: "conflict" },
    });
  });

  it("does not hide that the last day to answer has passed", async () => {
    const id = await approve("user-dev");
    await disconnect("user-org");
    expect((await post("user-org", `/${id}/book`)).status).toBe(403);
    now = new Date("2026-12-22T12:00:00.000Z");
    const late = await post("user-org", `/${id}/book`);
    expect(late).toMatchObject({ status: 409, error: expect.stringContaining("expired") });
  });

  it("makes no event after the last day to answer when nobody has tried to book", async () => {
    const id = await approve("user-dev");
    now = new Date("2026-12-22T12:00:00.000Z");
    createCalls = 0;
    const late = await post("user-org", `/${id}/book`);
    expect(late).toMatchObject({ status: 409, error: expect.stringContaining("expired") });
    expect(createCalls).toBe(0);
  });

  it("does not stop a new time when nobody has tried to book", async () => {
    const id = await approve("user-dev");
    await db.query("UPDATE scheduling_requests SET organizer_id = 'user-lead' WHERE id = $1", [id]);
    now = new Date("2026-12-22T12:00:00.000Z");
    const moved = await post("user-lead", `/${id}/reschedule`, { expectedVersion: 2, ...NEW_SLOT });
    expect(moved).toMatchObject({ status: 200, request: { status: "pending" } });
  });
});

const setLeft = (userId: string, hasLeft: boolean) =>
  db.query(
    "UPDATE project_memberships SET revoked_at = CASE WHEN $2 THEN now() END WHERE user_id = $1",
    [userId, hasLeft],
  );

describe("somebody who has left the project", () => {
  it("gets no event, and no event is made in their calendar", async () => {
    for (const userId of ["user-org", "user-dev"]) await connect(userId);
    const id = await createId();
    await post("user-dev", `/${id}/respond`, { action: "accept", expectedVersion: 1 });
    createCalls = 0;
    for (const userId of ["user-org", "user-dev"]) {
      await setLeft(userId, true);
      const booked = await post("user-lead", `/${id}/book`);
      now = new Date("2026-12-22T12:00:00.000Z");
      const body = { expectedVersion: 2, ...NEW_SLOT };
      const moved = await post("user-lead", `/${id}/reschedule`, body);
      now = new Date("2026-12-20T10:00:00.000Z");
      await setLeft(userId, false);
      for (const res of [booked, moved]) {
        expect(res, userId).toMatchObject({ status: 409, error: expect.stringContaining("left") });
      }
    }
    expect(createCalls).toBe(0);
    expect((await post("user-lead", `/${id}/book`)).status).toBe(201);
  });
});

describe("a booking whose reply was lost", () => {
  const LATE = new Date("2026-12-22T12:00:00.000Z");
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
    isDeleted = false;
    meanwhile = async () => {};
    whileCreating = async () => {};
    busyPeople = [];
  });
  const statusOf = async (id: string) =>
    (await db.query("SELECT status FROM scheduling_requests WHERE id = $1", [id])).rows[0];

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
    expect(await statusOf(id)).toEqual({ status: "booked" });
  });

  it("does not stop a new time when Google has no event after all", async () => {
    const id = await loseReply();
    const read = async () =>
      (
        await db.query<{ booking_key: string; booking_account_email: string | null }>(
          "SELECT booking_key, booking_account_email FROM scheduling_requests WHERE id = $1",
          [id],
        )
      ).rows[0];
    const before = await read();
    expect(before?.booking_account_email).toBe("user-org@example.com");
    events.clear();
    const body = { expectedVersion: 2, ...NEW_SLOT };
    expect(await post("user-org", `/${id}/reschedule`, body)).toMatchObject({
      status: 200,
      request: { status: "pending", ...NEW_SLOT },
    });
    const after = await read();
    expect(after?.booking_account_email).toBeNull();
    expect(after?.booking_key).not.toBe(before?.booking_key);
  });

  it("does not become a second event when somebody seemed busy in between", async () => {
    const id = await loseReply();
    now = new Date("2026-12-20T10:00:00.000Z");
    google = "hides events";
    isBusy = true;
    expect(await post("user-org", `/${id}/book`)).toMatchObject({ outcome: "conflict" });
    google = "works";
    const body = { expectedVersion: 3, ...NEW_SLOT };
    expect(await post("user-org", `/${id}/reschedule`, body)).toMatchObject({
      status: 409,
      error: expect.stringContaining("booked"),
    });
    expect(await statusOf(id)).toEqual({ status: "booked" });
  });

  it("gets no new time while KYRON has no calendar to look in", async () => {
    const id = await loseReply();
    const config = parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET });
    const withoutCalendar = buildApp(config, { db, sessionSecret: SECRET, clock: () => now });
    const moved = await withoutCalendar.inject({
      method: "POST",
      url: `${PATH}/${id}/reschedule`,
      headers: { authorization: `Bearer ${issueSessionToken("user-org", SECRET)}` },
      payload: { expectedVersion: 2, ...NEW_SLOT },
    });
    await withoutCalendar.close();
    expect(moved.statusCode).toBe(502);
    expect(await statusOf(id)).toEqual({ status: "approved" });
  });

  it("is still found after a participant has left the project", async () => {
    for (const path of ["book", "reschedule"]) {
      const id = await loseReply();
      await setLeft("user-dev", true);
      const res = await post("user-org", `/${id}/${path}`, { expectedVersion: 2, ...NEW_SLOT });
      await setLeft("user-dev", false);
      expect(res.status, path).toBe(path === "book" ? 200 : 409);
      expect(await statusOf(id), path).toEqual({ status: "booked" });
      now = new Date("2026-12-20T10:00:00.000Z");
    }
  });

  it("is not looked for in the calendar of an organizer who has left", async () => {
    const id = await loseReply();
    await setLeft("user-org", true);
    for (const path of ["book", "reschedule"]) {
      const res = await post("user-lead", `/${id}/${path}`, { expectedVersion: 2, ...NEW_SLOT });
      expect(res).toMatchObject({
        status: 409,
        error: expect.stringContaining("may already have"),
      });
    }
    await setLeft("user-org", false);
    expect(await statusOf(id)).toEqual({ status: "approved" });
  });

  it("does not replace what another process saved while Google created the event", async () => {
    for (const userId of ["user-org", "user-dev"]) await connect(userId);
    for (const change of ["booking_key = id", "status = 'booked', external_event_id = 'other'"]) {
      const id = await createId();
      await post("user-dev", `/${id}/respond`, { action: "accept", expectedVersion: 1 });
      whileCreating = async () => {
        await db.query(`UPDATE scheduling_requests SET ${change} WHERE id = $1`, [id]);
      };
      expect((await post("user-org", `/${id}/book`)).status, change).toBe(502);
      const saved = await db.query(
        "SELECT external_event_id FROM scheduling_requests WHERE id = $1 AND external_event_id = 'event-1'",
        [id],
      );
      expect(saved.rows, change).toEqual([]);
    }
  });

  it("is not booked late when there is no event after all", async () => {
    const id = await loseReply();
    events.clear();
    createCalls = 0;
    const booked = await post("user-org", `/${id}/book`);
    expect(booked).toMatchObject({ status: 409, error: expect.stringContaining("expired") });
    expect(createCalls).toBe(0);
  });

  it("gets no new time when another process changed the request meanwhile", async () => {
    for (const change of ["version = version + 1", "booking_account_email = 'b@example.com'"]) {
      const id = await loseReply();
      events.clear();
      meanwhile = async () => {
        await db.query(`UPDATE scheduling_requests SET ${change} WHERE id = $1`, [id]);
      };
      const body = { expectedVersion: 2, ...NEW_SLOT };
      expect((await post("user-org", `/${id}/reschedule`, body)).status, change).toBe(409);
      meanwhile = async () => {};
      now = new Date("2026-12-20T10:00:00.000Z");
    }
  });

  it("does not become a second event after the organizer disconnects the calendar", async () => {
    const id = await loseReply();
    const move = () => post("user-org", `/${id}/reschedule`, { expectedVersion: 2, ...NEW_SLOT });
    await disconnect("user-org");
    expect((await post("user-org", `/${id}/book`)).status).toBe(502);
    expect((await move()).status).toBe(502);
    await connect("user-org");
    expect(await move()).toMatchObject({ status: 409, error: expect.stringContaining("booked") });
  });

  it("does not become a second event in another Google account of the organizer", async () => {
    const id = await loseReply();
    now = new Date("2026-12-20T10:00:00.000Z");
    createCalls = 0;
    await connect("user-org", "private@example.com");
    expect((await post("user-org", `/${id}/book`)).status).toBe(502);
    now = LATE;
    const body = { expectedVersion: 2, ...NEW_SLOT };
    expect((await post("user-org", `/${id}/reschedule`, body)).status).toBe(502);
    expect(createCalls).toBe(0);
    await connect("user-org");
    const booked = await post("user-org", `/${id}/book`);
    expect(booked).toMatchObject({ status: 200, request: { status: "booked" } });
  });

  it("gets a new time after the event was deleted in Google, in any account", async () => {
    const id = await loseReply();
    now = new Date("2026-12-20T10:00:00.000Z");
    isDeleted = true;
    expect(await post("user-org", `/${id}/book`)).toMatchObject({
      status: 409,
      outcome: "conflict",
      conflictingParticipants: [],
    });
    await connect("user-org", "private@example.com");
    const body = { expectedVersion: 3, ...NEW_SLOT };
    expect((await post("user-org", `/${id}/reschedule`, body)).status).toBe(200);
    await post("user-dev", `/${id}/respond`, { action: "accept", expectedVersion: 4 });
    isDeleted = false;
    expect((await post("user-org", `/${id}/book`)).status).toBe(201);
  });

  it("is not a conflict with itself when Google shows it late", async () => {
    for (const shownTo of ["user-org", "user-dev"]) {
      const id = await loseReply();
      now = new Date("2026-12-20T10:00:00.000Z");
      google = "is slow";
      busyPeople = [shownTo];
      const booked = await post("user-org", `/${id}/book`);
      expect(booked, shownTo).toMatchObject({ status: 200, request: { status: "booked" } });
      busyPeople = [];
    }
  });
});
