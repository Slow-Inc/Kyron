import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations, connectGoogleCalendar } from "@kyron/database";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";
import { issueSessionToken } from "./auth.ts";
import { createGoogleCalendar } from "./google-calendar.ts";

const SECRET = "test-google-secret-0123456789abcdef";
const FREE = "https://www.googleapis.com/auth/calendar.freebusy";
const EVENTS = "https://www.googleapis.com/auth/calendar.events";
let now = new Date("2026-12-20T10:00:00.000Z");
let calls: { url: URL; method: string; auth: string; body: string }[] = [];
/** `meanwhile` is what somebody else does before Google answers. */
type Reply = { status?: number; body?: unknown; meanwhile?: () => Promise<unknown> };
let replies: Record<string, Reply> = {};

const idToken = (email: string) =>
  `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString("base64url")}.x`;
const GRANTED = {
  body: {
    access_token: "access-1",
    refresh_token: "refresh-1",
    expires_in: 3600,
    scope: `openid ${FREE} ${EVENTS}`,
    id_token: idToken("Mina@example.com"),
  },
};

const send = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  calls.push({ url, method, auth, body: String(init?.body ?? "") });
  const reply = replies[`${method} ${url.pathname}`] ?? { status: 404 };
  await reply.meanwhile?.();
  return Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
}) as typeof fetch;

const google = createGoogleCalendar({
  clientId: "client",
  clientSecret: "client-secret",
  redirectUri: "http://localhost:3000/oauth/google/callback",
  fetchImpl: send,
  now: () => now.getTime(),
});
const db = new PGlite();
const app = buildApp(parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET }), {
  db,
  calendarEncryptionSecret: SECRET,
  googleCalendar: google,
  freeBusyProvider: google.freeBusyProvider,
  calendarBookingProvider: google.bookingProvider,
  clock: () => now,
});
const call = async (method: "GET" | "POST", path: string, userId: string, payload?: object) => {
  const res = await app.inject({
    method,
    url: `/api/v1${path}`,
    headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
    payload,
  });
  return { status: res.statusCode, body: res.json(), text: res.body };
};
const start = async (userId: string) =>
  new URL((await call("POST", "/calendar/google/start", userId)).body.url);
const stateOf = (url: URL) => url.searchParams.get("state") ?? "";

beforeAll(async () => {
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'team', 'Team');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Lead'), ('user-dev', 'dev@example.com', 'Dev');
    INSERT INTO projects (id, workspace_id, slug, name, summary)
      VALUES ('proj-1', 'ws-1', 'one', 'One', 'Project');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('m1', 'ws-1', 'proj-1', 'user-lead', 'owner'),
      ('m2', 'ws-1', 'proj-1', 'user-dev', 'member');
  `);
});
beforeEach(() => {
  now = new Date("2026-12-20T10:00:00.000Z");
  calls = [];
  replies = { "POST /token": GRANTED };
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("connecting a Google Calendar", () => {
  it("asks Google for the smallest permission, with PKCE and a refresh token", async () => {
    const url = await start("user-lead");
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client",
      code_challenge_method: "S256",
      access_type: "offline",
      scope: `openid email ${FREE} ${EVENTS}`,
    });
  });

  it("keeps the connection of the person who asked, and never returns a token", async () => {
    const asked = await start("user-lead");
    const state = stateOf(asked);
    const done = await call("POST", "/calendar/google/finish", "user-lead", { code: "c", state });
    expect(done.status).toBe(201);
    expect(done.body.connection).toMatchObject({
      accountEmail: "mina@example.com",
      scopes: [FREE, EVENTS],
      status: "connected",
    });
    expect(done.text).not.toMatch(/access-1|refresh-1/);
    const verifier = new URLSearchParams(calls[0]?.body).get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(asked.searchParams.get("code_challenge"), "PKCE").toBe(challenge);
    const again = await call("POST", "/calendar/google/finish", "user-lead", { code: "c", state });
    expect(again.status, "a state works once").toBe(400);
  });

  it("refuses the consent of one person in the session of another one", async () => {
    const state = stateOf(await start("user-lead"));
    const other = await call("POST", "/calendar/google/finish", "user-dev", { code: "c", state });
    expect(other.status).toBe(400);
    await start("user-dev");
    const mixed = await call("POST", "/calendar/google/finish", "user-dev", { code: "c", state });
    expect(mixed.status, "also while the other person is at Google").toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("refuses an old answer and one without the calendar permission", async () => {
    const old = stateOf(await start("user-dev"));
    now = new Date("2026-12-20T10:11:00.000Z");
    const late = { code: "c", state: old };
    expect((await call("POST", "/calendar/google/finish", "user-dev", late)).status).toBe(400);
    replies["POST /token"] = { body: { ...GRANTED.body, scope: "openid" } };
    const state = stateOf(await start("user-dev"));
    const res = await call("POST", "/calendar/google/finish", "user-dev", { code: "c", state });
    expect(res.status).toBe(400);
  });

  it("refuses an answer that Google does not accept, or that is not complete", async () => {
    for (const reply of [
      { status: 400, body: GRANTED.body },
      { body: { ...GRANTED.body, id_token: undefined } },
      { body: { ...GRANTED.body, id_token: "x.bm90IGpzb24.x" } },
      { body: { ...GRANTED.body, id_token: "x.bnVsbA.x" } },
      { body: { ...GRANTED.body, refresh_token: undefined } },
    ]) {
      const state = stateOf(await start("user-dev"));
      replies["POST /token"] = reply;
      const res = await call("POST", "/calendar/google/finish", "user-dev", { code: "c", state });
      expect(res.status).toBe(400);
    }
    const status = await call("GET", "/calendar/google/status", "user-dev");
    expect(status.body.connection).toBeNull();
  });

  it("takes no pasted token where people can ask Google", async () => {
    const pasted = { accountEmail: "dev@example.com", accessToken: "pasted", scopes: [FREE] };
    const res = await call("POST", "/calendar/google/connect", "user-dev", pasted);
    expect(res.status).toBe(409);
    const status = await call("GET", "/calendar/google/status", "user-dev");
    expect(status.body.connection).toBeNull();
  });
});

describe("using a connected calendar", () => {
  const connect = (userId: string, expiresAt = "2026-12-20T11:00:00.000Z") =>
    connectGoogleCalendar(
      db,
      userId,
      {
        accountEmail: `${userId}@example.com`,
        scopes: [FREE, EVENTS],
        accessToken: `old-${userId}`,
        refreshToken: "refresh-old",
        expiresAt,
      },
      SECRET,
    );
  const findTimes = () =>
    call("POST", "/projects/proj-1/scheduling/availability", "user-lead", {
      participantIds: ["user-lead"],
      windowStart: "2026-12-21T02:00:00.000Z",
      windowEnd: "2026-12-21T04:00:00.000Z",
      durationMinutes: 60,
    });
  const BUSY = "POST /calendar/v3/freeBusy";

  it("renews an access token that has ended, and keeps the new one", async () => {
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    replies["POST /token"] = { body: { access_token: "access-2", expires_in: 3600 } };
    replies[BUSY] = { body: { calendars: { primary: { busy: [] } } } };
    await findTimes();
    await findTimes();
    expect(calls.filter((item) => item.url.pathname === "/token")).toHaveLength(1);
    expect(calls.at(-1)?.auth).toBe("Bearer access-2");
  });

  it("closes the connection when the person took the permission away at Google", async () => {
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    replies["POST /token"] = { status: 400, body: { error: "invalid_grant" } };
    await findTimes();
    const status = await call("GET", "/calendar/google/status", "user-lead");
    expect(status.body.connection.status).toBe("revoked");
    const stored = await db.query(
      "SELECT encrypted_tokens FROM calendar_connections WHERE user_id = 'user-lead'",
    );
    expect(stored.rows).toEqual([{ encrypted_tokens: "" }]);
  });

  it("closes a connection that has ended and has no refresh token", async () => {
    const ended = { accessToken: "old", expiresAt: "2026-12-20T09:00:00.000Z" };
    const account = { accountEmail: "lead@example.com", scopes: [FREE, EVENTS] };
    await connectGoogleCalendar(db, "user-lead", { ...account, ...ended }, SECRET);
    expect((await findTimes()).body.participants[0].status).toBe("disconnected");
    expect(calls).toHaveLength(0);
    const status = await call("GET", "/calendar/google/status", "user-lead");
    expect(status.body.connection.status).toBe("revoked");
  });

  it("uses the calendar that the person connected while the old one was renewed", async () => {
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    for (const reply of [GRANTED, { status: 400, body: { error: "invalid_grant" } }]) {
      await connect("user-lead", "2026-12-20T09:00:00.000Z");
      replies["POST /token"] = { ...reply, meanwhile: () => connect("user-lead") };
      calls = [];
      await findTimes();
      const read = calls.filter((sent) => sent.url.pathname.endsWith("/freeBusy"));
      expect(read.map((sent) => sent.auth)).toEqual(["Bearer old-user-lead"]);
    }
  });

  it("asks Google once for each of several checks at the same time", async () => {
    await connect("user-lead");
    const check = () => call("GET", "/calendar/google/read-check", "user-lead");
    const checks = await Promise.all([check(), check(), check(), check()]);
    expect(checks.map((res) => res.status)).toEqual([200, 200, 200, 200]);
    expect(calls).toHaveLength(4);
  });

  it("stops when the person disconnects while the access is renewed", async () => {
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    const meanwhile = () => call("POST", "/calendar/google/revoke", "user-lead");
    replies["POST /token"] = { ...GRANTED, meanwhile };
    expect((await findTimes()).body.participants[0].status).toBe("disconnected");
  });

  it("does not blame Google for a failure of the database", async () => {
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    replies["POST /token"] = { status: 503 };
    expect((await findTimes()).body.participants[0].status).toBe("provider_error");
    await db.exec("ALTER TABLE calendar_connections RENAME TO hidden_connections");
    const answers = [
      await findTimes(),
      await call("GET", "/calendar/google/read-check", "user-lead"),
    ];
    await db.exec("ALTER TABLE hidden_connections RENAME TO calendar_connections");
    expect(answers.map((answer) => answer.status)).toEqual([500, 500]);
  });

  it("does not say that the permission is gone when Google cannot be reached", async () => {
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    replies["POST /token"] = { status: 503 };
    expect((await call("GET", "/calendar/google/read-check", "user-lead")).status).toBe(502);
    const status = await call("GET", "/calendar/google/status", "user-lead");
    expect(status.body.connection.status).toBe("connected");
  });

  it("asks Google when somebody checks the permission, also before the token ends", async () => {
    const check = () => call("GET", "/calendar/google/read-check", "user-lead");
    await connect("user-lead");
    replies["POST /token"] = { body: { access_token: "access-2", expires_in: 3600 } };
    expect((await check()).status).toBe(200);
    replies["POST /token"] = { status: 400, body: { error: "invalid_grant" } };
    expect((await check()).status).toBe(403);
    const status = await call("GET", "/calendar/google/status", "user-lead");
    expect(status.body.connection.status).toBe("revoked");
  });

  it("also asks Google about a connection that was saved without an end time", async () => {
    const account = { accountEmail: "lead@example.com", scopes: [FREE, EVENTS] };
    const tokens = { accessToken: "old", refreshToken: "refresh-1" };
    await connectGoogleCalendar(db, "user-lead", { ...account, ...tokens }, SECRET);
    const status = async () =>
      (await call("GET", "/calendar/google/status", "user-lead")).body.connection.status;
    let whileAsking = "";
    const meanwhile = async () => {
      whileAsking = await status();
    };
    replies["POST /token"] = { status: 400, body: { error: "invalid_grant" }, meanwhile };
    expect((await call("GET", "/calendar/google/read-check", "user-lead")).status).toBe(403);
    expect(calls.map(({ url }) => url.pathname)).toEqual(["/token"]);
    expect([whileAsking, await status()]).toEqual(["connected", "revoked"]);
  });

  it("closes no connection that may still work when Google cannot be asked", async () => {
    const account = { accountEmail: "lead@example.com", scopes: [FREE, EVENTS] };
    const status = async () =>
      (await call("GET", "/calendar/google/status", "user-lead")).body.connection.status;
    // Neither can be renewed, and nobody knows whether the permission has ended.
    for (const expiresAt of [undefined, "2026-12-20T11:00:00.000Z"]) {
      const tokens = { accessToken: "old", ...(expiresAt && { expiresAt }) };
      await connectGoogleCalendar(db, "user-lead", { ...account, ...tokens }, SECRET);
      expect((await call("GET", "/calendar/google/read-check", "user-lead")).status).toBe(502);
      expect(await status()).toBe("connected");
    }
    await connectGoogleCalendar(db, "user-lead", { ...account, accessToken: "old" }, SECRET);
    expect((await findTimes()).body.participants[0].status).toBe("provider_error");
    expect(await status()).toBe("connected");
    expect(calls).toHaveLength(0);
  });

  it("books nothing while the access cannot be renewed, and keeps the request", async () => {
    await connect("user-dev");
    await connect("user-lead", "2026-12-20T09:00:00.000Z");
    const path = "/projects/proj-1/scheduling/requests";
    const made = await call("POST", path, "user-lead", {
      title: "Review",
      participantIds: ["user-dev"],
      slotStart: "2026-12-22T09:00:00.000Z",
      slotEnd: "2026-12-22T10:00:00.000Z",
      expiresAt: "2026-12-22T09:00:00.000Z",
    });
    const { id } = made.body.request;
    const answer = { action: "accept", expectedVersion: 1 };
    await call("POST", `${path}/${id}/respond`, "user-dev", answer);
    calls = [];
    replies["POST /token"] = { status: 503 };
    expect((await call("POST", `${path}/${id}/book`, "user-lead", {})).status).toBe(502);
    expect(calls.map(({ url }) => url.pathname)).toEqual(["/token"]);
    const saved = await db.query("SELECT status FROM scheduling_requests WHERE id = $1", [id]);
    expect(saved.rows).toEqual([{ status: "approved" }]);
  });

  it("does not call a calendar that it cannot read free", async () => {
    const params = {
      userId: "u",
      accountEmail: "u@example.com",
      accessToken: "t",
      windowStart: "2026-12-21T02:00:00.000Z",
      windowEnd: "2026-12-21T04:00:00.000Z",
    };
    replies[BUSY] = { body: { calendars: { primary: { errors: [{ reason: "notFound" }] } } } };
    expect(await google.freeBusyProvider.getBusyIntervals(params)).toMatchObject({ ok: false });
    replies[BUSY] = { status: 500 };
    expect(await google.freeBusyProvider.getBusyIntervals(params)).toMatchObject({ ok: false });
  });

  it("books one event whose ID comes from the booking key", async () => {
    const key = { organizerEmail: "o@example.com", accessToken: "t", bookingKey: "book-1" };
    expect(await google.bookingProvider.findEventByBookingKey(key)).toEqual({ found: false });
    const path = calls.at(-1)?.url.pathname ?? "";
    const id = path.split("/").at(-1) ?? "";
    expect(id).toMatch(/^[0-9a-f]{32,}$/);
    replies["POST /calendar/v3/calendars/primary/events"] = { body: { id } };
    const created = await google.bookingProvider.createEvent({
      ...key,
      title: "Review",
      slotStart: "2026-12-21T02:00:00.000Z",
      slotEnd: "2026-12-21T03:00:00.000Z",
      attendeeEmails: ["a@example.com"],
    });
    expect(created).toEqual({ eventId: id });
    expect(JSON.parse(calls.at(-1)?.body ?? "")).toMatchObject({
      id,
      summary: "Review",
      attendees: [{ email: "a@example.com" }],
    });
    replies[`GET ${path}`] = { body: { id, status: "confirmed" } };
    expect(await google.bookingProvider.findEventByBookingKey(key)).toMatchObject({ eventId: id });
    for (const deleted of [{ body: { id, status: "cancelled" } }, { status: 410 }]) {
      replies[`GET ${path}`] = deleted;
      expect(await google.bookingProvider.findEventByBookingKey(key)).toEqual({
        found: false,
        isDeleted: true,
      });
    }
    replies[`GET ${path}`] = { status: 503 };
    await expect(google.bookingProvider.findEventByBookingKey(key)).rejects.toThrow("Google");
  });

  it("does not call an event booked when Google refuses it", async () => {
    // The body has an ID, so that only the status can tell.
    for (const status of [409, 500]) {
      replies["POST /calendar/v3/calendars/primary/events"] = { status, body: { id: "event-1" } };
      const created = google.bookingProvider.createEvent({
        organizerEmail: "o@example.com",
        accessToken: "t",
        bookingKey: "book-1",
        title: "Review",
        slotStart: "2026-12-21T02:00:00.000Z",
        slotEnd: "2026-12-21T03:00:00.000Z",
        attendeeEmails: [],
      });
      await expect(created, String(status)).rejects.toThrow(`HTTP ${status}`);
    }
  });

  it("gives the permission back to Google when the person disconnects", async () => {
    await connect("user-dev");
    replies["POST /revoke"] = {};
    const first = await call("POST", "/calendar/google/revoke", "user-dev");
    expect(first.body).toEqual({ revoked: true, revokedAtGoogle: true });
    expect(calls.at(-1)?.body).toBe("token=refresh-old");
    await connect("user-dev");
    replies["POST /revoke"] = { status: 503 };
    const second = await call("POST", "/calendar/google/revoke", "user-dev");
    expect(second.body).toEqual({ revoked: true, revokedAtGoogle: false });
  });

  const withdrawn = () => calls.filter(({ url }) => url.pathname === "/revoke");
  const connectAtGoogle = async () => {
    const state = stateOf(await start("user-dev"));
    return call("POST", "/calendar/google/finish", "user-dev", { code: "c", state });
  };

  it("gives back the permission that a new connection replaces, but only of another account", async () => {
    for (const reply of [{}, { status: 503 }]) {
      await connect("user-dev");
      replies["POST /revoke"] = reply;
      calls = [];
      const done = await connectAtGoogle();
      expect(done.status).toBe(201);
      expect(done.body.connection).toMatchObject({
        accountEmail: "mina@example.com",
        status: "connected",
      });
      expect(done.text).not.toMatch(/refresh-(1|old)/);
      expect(withdrawn().map(({ body }) => body)).toEqual(["token=refresh-old"]);
    }

    // A connection from before the Google setup has only this token.
    const old = { accountEmail: "old@example.com", scopes: [FREE, EVENTS], accessToken: "only" };
    await connectGoogleCalendar(db, "user-dev", old, SECRET);
    calls = [];
    expect((await connectAtGoogle()).status).toBe(201);
    expect(withdrawn().map(({ body }) => body)).toEqual(["token=only"]);

    // Google withdraws every permission of the account, which would end the new one too.
    calls = [];
    expect((await connectAtGoogle()).status).toBe(201);
    expect(withdrawn()).toEqual([]);
    replies[BUSY] = { body: { calendars: { primary: { busy: [] } } } };
    const readCheck = await call("GET", "/calendar/google/read-check", "user-dev");
    expect(readCheck.status).toBe(200);
    expect(readCheck.body).toMatchObject({
      canReadFreeBusy: true,
      accountEmail: "mina@example.com",
    });

    await call("POST", "/calendar/google/revoke", "user-dev");
    calls = [];
    expect((await connectAtGoogle()).status).toBe(201);
    expect(withdrawn(), "nothing is left to give back").toEqual([]);
  });

  it("gives back the permission of another account that was connected a moment before", async () => {
    replies["POST /revoke"] = {};
    await connect("user-dev");
    const other = await db.query<{ encrypted_tokens: string }>(
      "SELECT encrypted_tokens FROM calendar_connections WHERE user_id = 'user-dev'",
    );
    // The account that the person now chooses again.
    await connectAtGoogle();
    const query = db.query.bind(db);
    const spy = vi.spyOn(db, "query").mockImplementation(async (sql, ...rest) => {
      const result = await query(sql, ...rest);
      if (sql.includes("pg_advisory")) {
        // Stands in for the other request, which held the lock first and has committed.
        await query(
          `UPDATE calendar_connections SET account_email = 'other@example.com', encrypted_tokens = $1
           WHERE user_id = 'user-dev'`,
          [other.rows[0]?.encrypted_tokens],
        );
      }
      return result;
    });
    calls = [];
    const done = await connectAtGoogle().finally(() => spy.mockRestore());
    expect(done.body.connection.accountEmail).toBe("mina@example.com");
    expect(withdrawn().map(({ body }) => body)).toEqual(["token=refresh-old"]);
  });

  it("connects over tokens that were stored with another secret", async () => {
    const old = { accountEmail: "old@example.com", scopes: [FREE, EVENTS], accessToken: "old" };
    await connectGoogleCalendar(db, "user-dev", old, "another-google-secret-0123456789abcdef");
    expect((await connectAtGoogle()).status).toBe(201);
    expect(withdrawn(), "nobody can read what to give back").toEqual([]);
  });
});
