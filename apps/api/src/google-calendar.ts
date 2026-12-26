import { createHash, randomBytes } from "node:crypto";
import { ALLOWED_GOOGLE_CALENDAR_SCOPES } from "@kyron/contracts";
import type {
  CalendarBookingProvider,
  CalendarTokenRefresher,
  FreeBusyProvider,
  StoredCalendarTokens,
} from "@kyron/database";

const OAUTH = "https://oauth2.googleapis.com";
const CALENDAR = "https://www.googleapis.com/calendar/v3";
const CONSENT_LIFETIME_MS = 10 * 60_000;

interface GoogleCalendarOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface TokenReply {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  id_token?: string;
}

/** The person did not give the permission, or the answer does not belong to their request. */
export class ConsentError extends Error {}

export interface GoogleCalendar {
  /** The Google page where this person gives permission. */
  begin(userId: string): string;
  finish(
    userId: string,
    answer: { code: string; state: string },
  ): Promise<StoredCalendarTokens & { accountEmail: string; scopes: string[] }>;
  refresh: CalendarTokenRefresher;
  /** Returns false when Google could not be told. */
  revoke(tokens: StoredCalendarTokens): Promise<boolean>;
  freeBusyProvider: FreeBusyProvider;
  bookingProvider: CalendarBookingProvider;
}

function readEmail(idToken = ""): string | undefined {
  try {
    const claims = Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString();
    return (JSON.parse(claims) as { email?: string } | null)?.email;
  } catch {
    return undefined;
  }
}

export function createGoogleCalendar({
  clientId,
  clientSecret,
  redirectUri,
  fetchImpl = fetch,
  now = Date.now,
}: GoogleCalendarOptions): GoogleCalendar {
  // One open request for each person, so the list cannot grow without end.
  const pending = new Map<string, { state: string; verifier: string; expiresAt: number }>();

  const send = (url: string, init: RequestInit = {}) =>
    fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });

  const askForTokens = (grant: Record<string, string>) =>
    send(`${OAUTH}/token`, {
      method: "POST",
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        ...grant,
      }),
    });

  const toTokens = (reply: TokenReply, refreshToken?: string): StoredCalendarTokens => ({
    accessToken: reply.access_token,
    refreshToken: reply.refresh_token ?? refreshToken,
    expiresAt: new Date(now() + reply.expires_in * 1000).toISOString(),
  });

  const calendar = (accessToken: string, path: string, body?: object) =>
    send(`${CALENDAR}/${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  // The same key always gives the same event, so a repeated booking cannot make a second one.
  const eventId = (bookingKey: string) => createHash("sha256").update(bookingKey).digest("hex");

  return {
    begin(userId) {
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(48).toString("base64url");
      pending.set(userId, { state, verifier, expiresAt: now() + CONSENT_LIFETIME_MS });
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: ["openid", "email", ...ALLOWED_GOOGLE_CALENDAR_SCOPES].join(" "),
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        access_type: "offline",
        // Google gives a refresh token only when it asks for consent again.
        prompt: "select_account consent",
      }).toString();
      return url.href;
    },

    async finish(userId, { code, state }) {
      const asked = pending.get(userId);
      if (!asked || asked.state !== state || now() >= asked.expiresAt) {
        throw new ConsentError("This Google permission request is not valid any more");
      }
      pending.delete(userId);
      const res = await askForTokens({
        grant_type: "authorization_code",
        code,
        code_verifier: asked.verifier,
        redirect_uri: redirectUri,
      });
      if (!res.ok) throw new ConsentError("Google did not accept the permission request");
      const reply = (await res.json()) as TokenReply;
      const granted = reply.scope?.split(" ") ?? [];
      const scopes = ALLOWED_GOOGLE_CALENDAR_SCOPES.filter((scope) => granted.includes(scope));
      if (scopes.length < ALLOWED_GOOGLE_CALENDAR_SCOPES.length) {
        throw new ConsentError("KYRON needs permission to read free time and to add events");
      }
      if (!reply.refresh_token) {
        throw new ConsentError("Google did not give lasting access, so allow it again");
      }
      // It came straight from Google over TLS, so its signature does not need another check.
      const accountEmail = readEmail(reply.id_token);
      if (!accountEmail) throw new ConsentError("Google did not say which account this is");
      return { ...toTokens(reply), accountEmail, scopes };
    },

    async refresh(tokens) {
      if (!tokens.refreshToken) return null;
      const res = await askForTokens({
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
      });
      if (res.ok) return toTokens((await res.json()) as TokenReply, tokens.refreshToken);
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      if (error === "invalid_grant") return null;
      throw new Error(`Google could not renew the access (HTTP ${res.status})`);
    },

    async revoke(tokens) {
      const body = new URLSearchParams({ token: tokens.refreshToken ?? tokens.accessToken });
      return send(`${OAUTH}/revoke`, { method: "POST", body }).then(
        (res) => res.ok,
        () => false,
      );
    },

    freeBusyProvider: {
      async getBusyIntervals({ accessToken, windowStart, windowEnd }) {
        const res = await calendar(accessToken, "freeBusy", {
          timeMin: windowStart,
          timeMax: windowEnd,
          items: [{ id: "primary" }],
        });
        if (!res.ok) return { ok: false, reason: `Google Calendar HTTP ${res.status}` };
        const data = (await res.json()) as {
          calendars?: { primary?: { busy?: { start: string; end: string }[]; errors?: unknown[] } };
        };
        const primary = data.calendars?.primary;
        if (!primary?.busy || primary.errors?.length) {
          return { ok: false, reason: "Google Calendar could not be read" };
        }
        return { ok: true, busy: primary.busy };
      },
    },

    bookingProvider: {
      async findEventByBookingKey({ accessToken, bookingKey }) {
        const id = eventId(bookingKey);
        const res = await calendar(accessToken, `calendars/primary/events/${id}`);
        if (res.status === 404) return { found: false };
        if (res.status === 410) return { found: false, isDeleted: true };
        if (!res.ok) throw new Error(`Google Calendar HTTP ${res.status}`);
        const event = (await res.json()) as { status?: string };
        if (event.status === "cancelled") return { found: false, isDeleted: true };
        return { found: true, eventId: id };
      },
      async createEvent({ accessToken, bookingKey, title, slotStart, slotEnd, attendeeEmails }) {
        const res = await calendar(accessToken, "calendars/primary/events?sendUpdates=all", {
          id: eventId(bookingKey),
          summary: title,
          start: { dateTime: slotStart },
          end: { dateTime: slotEnd },
          attendees: attendeeEmails.map((email) => ({ email })),
        });
        if (!res.ok) throw new Error(`Google Calendar HTTP ${res.status}`);
        return { eventId: ((await res.json()) as { id: string }).id };
      },
    },
  };
}
