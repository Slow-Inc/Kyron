import { createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

const WEBHOOK_SECRET = "test-github-webhook-secret-987654";

function signPayload(body: string, secret = WEBHOOK_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member');
  `);
  return db;
}

describe("P2-03 (#34): Signed GitHub webhook inbox and out-of-order reconciliation", () => {
  it("applies verified updates once and blocks forged, duplicate, unbound, and late/reordered regressions", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-gh-webhooks-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-webhook-session-secret-0123",
      githubWebhookSecret: WEBHOOK_SECRET,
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

      // Bind approved repository.
      const bindRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          installationId: "1001",
          repositoryId: "repo-1",
          fullName: "Slow-Inc/Kyron",
        },
      });
      expect(bindRes.statusCode).toBe(201);

      const mergedBody = JSON.stringify({
        installation: { id: "1001" },
        repository: { id: "repo-1" },
        pull_request: {
          id: 5001,
          number: 101,
          title: "Add RLS policies",
          state: "closed",
          merged: true,
          draft: false,
          html_url: "https://github.com/Slow-Inc/Kyron/pull/101",
          updated_at: "2026-12-19T02:00:00.000Z",
          user: { login: "mina" },
        },
      });

      // 1. Forged signature -> 401 and activity stays empty.
      const forgedRes = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": "deliv-forged",
          "x-hub-signature-256": signPayload(mergedBody, "wrong-secret"),
        },
        payload: mergedBody,
      });
      expect(forgedRes.statusCode).toBe(401);

      // 2. Unbound repository -> ignored_unbound and activity stays empty.
      const unboundBody = JSON.stringify({
        installation: { id: "1001" },
        repository: { id: "repo-other-999" },
        pull_request: {
          id: 9001,
          number: 9,
          title: "Unapproved PR",
          state: "open",
          merged: false,
          html_url: "https://github.com/Slow-Inc/Other/pull/9",
          updated_at: "2026-12-19T02:00:00.000Z",
          user: { login: "outsider" },
        },
      });
      const unboundRes = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": "deliv-unbound",
          "x-hub-signature-256": signPayload(unboundBody),
        },
        payload: unboundBody,
      });
      expect(unboundRes.statusCode).toBe(200);
      expect(unboundRes.json()).toEqual({ status: "ignored_unbound" });

      // 3. Verified delivery applies merged PR once.
      const validRes = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": "deliv-001",
          "x-hub-signature-256": signPayload(mergedBody),
        },
        payload: mergedBody,
      });
      expect(validRes.statusCode).toBe(200);
      expect(validRes.json()).toEqual({ status: "applied" });

      // 4. Duplicate replay with same delivery ID -> duplicate, no duplicate row.
      const replayRes = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": "deliv-001",
          "x-hub-signature-256": signPayload(mergedBody),
        },
        payload: mergedBody,
      });
      expect(replayRes.statusCode).toBe(200);
      expect(replayRes.json()).toEqual({ status: "duplicate" });

      // 5. Late / out-of-order delivery (older timestamp 01:00Z, state=open) cannot regress merged state!
      const staleOpenBody = JSON.stringify({
        installation: { id: "1001" },
        repository: { id: "repo-1" },
        pull_request: {
          id: 5001,
          number: 101,
          title: "Add RLS policies (old draft)",
          state: "open",
          merged: false,
          draft: true,
          html_url: "https://github.com/Slow-Inc/Kyron/pull/101",
          updated_at: "2026-12-19T01:00:00.000Z",
          user: { login: "mina" },
        },
      });
      const staleRes = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": "deliv-002-late",
          "x-hub-signature-256": signPayload(staleOpenBody),
        },
        payload: staleOpenBody,
      });
      expect(staleRes.statusCode).toBe(200);
      expect(staleRes.json()).toEqual({ status: "ignored_stale" });

      // Verify activity contains exactly 1 item and state stayed "merged".
      const feedRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(feedRes.statusCode).toBe(200);
      const feed = feedRes.json() as {
        total: number;
        items: Array<{ externalId: string; state: string; title: string }>;
      };
      expect(feed.total).toBe(1);
      expect(feed.items[0]).toMatchObject({
        externalId: "pr-101",
        state: "merged",
        title: "Add RLS policies",
      });
    } finally {
      await app.close();
      await db.close();
    }
  });
});
