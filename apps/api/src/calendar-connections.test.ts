import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { CalendarConnectionSummary } from "@kyron/contracts";
import { applyMigrations } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-other', 'other@example.com', 'Jane Other');
  `);
  return db;
}

describe("P6-01 (#54): Connect and revoke Google Calendar with minimal scopes and encrypted tokens", () => {
  it("enforces minimal scopes, encrypts stored tokens at rest, and blocks reads immediately after revocation", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-calendar-session-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-calendar-session-secret-0123456789",
      calendarEncryptionSecret: "test-calendar-aes-key-0123456789",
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
      const leadToken = await login("lead@example.com");
      const otherToken = await login("other@example.com");

      // 1. Overly broad scopes (full calendar or calendar.readonly) are rejected (400).
      const broadRes = await app.inject({
        method: "POST",
        url: "/api/v1/calendar/google/connect",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          accountEmail: "lead@example.com",
          scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
          accessToken: "ya29.broad-token-should-not-save",
        },
      });
      expect(broadRes.statusCode).toBe(400);

      // 2. Minimal freebusy + events scopes succeed (201) and return safe summary without tokens.
      const secretAccessToken = "ya29.super-secret-access-token-xyz";
      const secretRefreshToken = "1//super-secret-refresh-token-abc";
      const connectRes = await app.inject({
        method: "POST",
        url: "/api/v1/calendar/google/connect",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          accountEmail: "lead@example.com",
          scopes: [
            "https://www.googleapis.com/auth/calendar.freebusy",
            "https://www.googleapis.com/auth/calendar.events",
          ],
          accessToken: secretAccessToken,
          refreshToken: secretRefreshToken,
          expiresAt: "2026-12-20T00:00:00.000Z",
        },
      });
      expect(connectRes.statusCode).toBe(201);
      const connectBody = connectRes.json() as { connection: CalendarConnectionSummary };
      expect(connectBody.connection.status).toBe("connected");
      expect(JSON.stringify(connectBody)).not.toContain(secretAccessToken);
      expect(JSON.stringify(connectBody)).not.toContain(secretRefreshToken);

      // 3. Raw DB row stores encrypted ciphertext, never plaintext tokens.
      const rawRow = await db.query<{ encrypted_tokens: string }>(
        `SELECT encrypted_tokens FROM calendar_connections WHERE user_id = 'user-lead'`,
      );
      const storedCiphertext = rawRow.rows[0]?.encrypted_tokens ?? "";
      expect(storedCiphertext.split(":")).toHaveLength(3);
      expect(storedCiphertext).not.toContain(secretAccessToken);
      expect(storedCiphertext).not.toContain(secretRefreshToken);

      // 4. Connected user can read free/busy credentials; another user is isolated under RLS (403).
      const readOk = await app.inject({
        method: "GET",
        url: "/api/v1/calendar/google/read-check",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(readOk.statusCode).toBe(200);
      expect((readOk.json() as { canReadFreeBusy: boolean }).canReadFreeBusy).toBe(true);

      const otherRead = await app.inject({
        method: "GET",
        url: "/api/v1/calendar/google/read-check",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(otherRead.statusCode).toBe(403);

      // 5. Revoking wipes stored ciphertext and blocks all further reads (403).
      const revokeRes = await app.inject({
        method: "POST",
        url: "/api/v1/calendar/google/revoke",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);

      const postRevokeRow = await db.query<{ encrypted_tokens: string; status: string }>(
        `SELECT encrypted_tokens, status FROM calendar_connections WHERE user_id = 'user-lead'`,
      );
      expect(postRevokeRow.rows[0]?.status).toBe("revoked");
      expect(postRevokeRow.rows[0]?.encrypted_tokens).toBe("");

      const readAfterRevoke = await app.inject({
        method: "GET",
        url: "/api/v1/calendar/google/read-check",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(readAfterRevoke.statusCode).toBe(403);

      // 6. Missing freebusy scope rejected (400) and corrupted ciphertext returns 403 (not 500).
      const missingFreeBusy = await app.inject({
        method: "POST",
        url: "/api/v1/calendar/google/connect",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          accountEmail: "lead@example.com",
          scopes: ["https://www.googleapis.com/auth/calendar.events"],
          accessToken: "tok-events-only",
        },
      });
      expect(missingFreeBusy.statusCode).toBe(400);

      await db.exec(
        `UPDATE calendar_connections
         SET status = 'connected', encrypted_tokens = 'corrupt:ciphertext:payload'
         WHERE user_id = 'user-lead'`,
      );
      const corruptRead = await app.inject({
        method: "GET",
        url: "/api/v1/calendar/google/read-check",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(corruptRead.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
