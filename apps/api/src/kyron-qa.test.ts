import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations } from "@kyron/database";
import { type OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { handleDiscordMessage, handleDiscordSlashCommand } from "./discord-handler.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO user_identities (id, user_id, provider, external_id, verified_at) VALUES
      ('id-1', 'user-lead', 'discord', 'disc-lead-1', now()),
      ('id-2', 'user-dev', 'discord', 'disc-dev-2', now()),
      ('id-3', 'user-other', 'discord', 'disc-other-3', now());

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');

    INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
      ('feat-1', 'ws-1', 'proj-alpha', 'Login Isolation', 'user-lead', 'in_progress');

    INSERT INTO tasks (id, workspace_id, project_id, feature_id, title, owner_id, status) VALUES
      ('t-1', 'ws-1', 'proj-alpha', 'feat-1', 'Add RLS', 'user-lead', 'done'),
      ('t-2', 'ws-1', 'proj-alpha', 'feat-1', 'Add Audit', 'user-dev', 'todo');

    INSERT INTO github_repo_bindings
      (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status) VALUES
      ('ghb-1', 'ws-1', 'proj-alpha', '1001', 'repo-1', 'Slow-Inc/Kyron', 'read_only', 'active');

    INSERT INTO github_activity_items
      (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author, url, source_updated_at) VALUES
      ('gha-1', 'ws-1', 'proj-alpha', 'repo-1', 'pr', 'pr-101', 101, 'Add RLS policies', 'merged', 'mina', 'https://github.com/Slow-Inc/Kyron/pull/101', '2026-12-19T02:00:00.000Z');
  `);
  return db;
}

describe("P3-03 (#40): Discord & Web KYRON Q&A with dated citations, audience checks & ignore rules", () => {
  it("ignores unrelated chat, returns dated cited replies on mention/command, and withholds private or unknown facts", async () => {
    const db = await createSeededDb();
    let promptCalls = 0;

    const transport: OpenCodeSessionTransport = {
      async createSession() {
        return { id: `sess-${promptCalls + 1}` };
      },
      async prompt({ text }) {
        promptCalls += 1;
        if (text.includes("production ready")) {
          return { text: "UNKNOWN" };
        }
        return { text: "PR 101 ถูก merge แล้ว [github:pr-101]" };
      },
      async abortSession() {
        return true;
      },
      async deleteSession() {},
    };

    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-kyron-qa-secret-0123456789abc",
    });
    const app = buildApp(config, {
      db,
      assistantTransport: transport,
    });

    try {
      // 1. Unrelated Discord chat without bot mention is ignored (0 LLM calls).
      const ignored = await handleDiscordMessage(
        {
          botUserId: "bot-kyron",
          authorExternalId: "disc-lead-1",
          channelId: "ch-1",
          projectId: "proj-alpha",
          content: "เที่ยงนี้กินอะไรกันดี",
        },
        { db, transport },
      );
      expect(ignored).toEqual({ ignored: true });
      expect(promptCalls).toBe(0);

      // 2. Direct mention from permitted member returns dated cited reply.
      const mentioned = await handleDiscordMessage(
        {
          botUserId: "bot-kyron",
          authorExternalId: "disc-lead-1",
          channelId: "ch-1",
          projectId: "proj-alpha",
          content: "<@bot-kyron> สถานะ PR 101 เป็นอย่างไร",
          audienceExternalIds: ["disc-lead-1", "disc-dev-2"],
        },
        { db, transport },
      );
      expect(mentioned.ignored).toBe(false);
      if (!mentioned.ignored) {
        expect(mentioned.result.status).toBe("answered");
        expect(mentioned.reply).toContain("https://github.com/Slow-Inc/Kyron/pull/101");
        expect(mentioned.reply).toContain("Observed:");
      }

      // 3. Slash command /kyron returns identical dated cited reply.
      const slashed = await handleDiscordSlashCommand(
        {
          commandName: "kyron",
          authorExternalId: "disc-dev-2",
          channelId: "ch-1",
          projectId: "proj-alpha",
          question: "สถานะ PR 101",
          audienceExternalIds: ["disc-lead-1", "disc-dev-2"],
        },
        { db, transport },
      );
      expect(slashed.ignored).toBe(false);
      if (!slashed.ignored) {
        expect(slashed.result.status).toBe("answered");
        expect(slashed.reply).toContain("https://github.com/Slow-Inc/Kyron/pull/101");
      }

      // 4. Shared channel containing an unauthorized viewer (disc-other-3) withholds private facts!
      const leakedChannel = await handleDiscordMessage(
        {
          botUserId: "bot-kyron",
          authorExternalId: "disc-lead-1",
          channelId: "ch-public",
          projectId: "proj-alpha",
          content: "<@bot-kyron> สถานะ PR 101",
          audienceExternalIds: ["disc-lead-1", "disc-other-3"],
        },
        { db, transport },
      );
      expect(leakedChannel.ignored).toBe(false);
      if (!leakedChannel.ignored) {
        expect(leakedChannel.result.status).toBe("withheld_private");
        expect(leakedChannel.reply).not.toContain("pr-101");
      }

      // 5. Unknown fact returns UNKNOWN cleanly without fabrication.
      const unknownRes = await handleDiscordSlashCommand(
        {
          commandName: "kyron",
          authorExternalId: "disc-lead-1",
          channelId: "ch-1",
          projectId: "proj-alpha",
          question: "Is it production ready?",
          audienceExternalIds: ["disc-lead-1"],
        },
        { db, transport },
      );
      expect(unknownRes.ignored).toBe(false);
      if (!unknownRes.ignored) {
        expect(unknownRes.result.status).toBe("unknown");
        expect(unknownRes.reply).toContain("UNKNOWN");
      }

      // 5b. Shared Discord channel with omitted audience fails closed (withheld_private).
      const missingAudience = await handleDiscordSlashCommand(
        {
          commandName: "kyron",
          authorExternalId: "disc-lead-1",
          channelId: "ch-unknown",
          projectId: "proj-alpha",
          question: "สถานะ PR 101",
        },
        { db, transport },
      );
      expect(missingAudience.ignored).toBe(false);
      if (!missingAudience.ignored) {
        expect(missingAudience.result.status).toBe("withheld_private");
        expect(missingAudience.reply).not.toContain("pr-101");
      }

      // 6. Web API /kyron/ask shares the exact same facts & citations as Discord!
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const { token } = loginRes.json() as { token: string };

      const webAsk = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: { question: "สถานะ PR 101" },
      });
      expect(webAsk.statusCode).toBe(200);
      expect(webAsk.json()).toMatchObject({
        status: "answered",
        citations: [{ id: "github:pr-101", url: "https://github.com/Slow-Inc/Kyron/pull/101" }],
      });

      // 7. Enforced UsageQuotaTracker returns HTTP 429 quota_exceeded when limit is reached,
      //    and withheld_private requests do not burn quota before authorization checks.
      const sharedQuota = new UsageQuotaTracker({ maxRuns: 1, windowMs: 60_000 });
      const withheldBeforeQuota = await handleDiscordMessage(
        {
          botUserId: "bot-kyron",
          authorExternalId: "disc-lead-1",
          channelId: "ch-public",
          projectId: "proj-alpha",
          content: "<@bot-kyron> สถานะ PR 101",
          audienceExternalIds: ["disc-lead-1", "disc-other-3"],
        },
        { db, transport, quota: sharedQuota },
      );
      expect(withheldBeforeQuota.ignored).toBe(false);
      if (!withheldBeforeQuota.ignored) {
        expect(withheldBeforeQuota.result.status).toBe("withheld_private");
      }

      const tightApp = buildApp(config, {
        db,
        assistantTransport: transport,
        assistantQuota: sharedQuota,
      });
      try {
        const first = await tightApp.inject({
          method: "POST",
          url: "/api/v1/projects/proj-alpha/kyron/ask",
          headers: { authorization: `Bearer ${token}` },
          payload: { question: "สถานะ PR 101" },
        });
        expect(first.statusCode).toBe(200);

        const second = await tightApp.inject({
          method: "POST",
          url: "/api/v1/projects/proj-alpha/kyron/ask",
          headers: { authorization: `Bearer ${token}` },
          payload: { question: "สถานะ PR 101" },
        });
        expect(second.statusCode).toBe(429);
        expect(second.json()).toMatchObject({ status: "rejected", code: "quota_exceeded" });
      } finally {
        await tightApp.close();
      }
    } finally {
      await app.close();
      await db.close();
    }
  });
});

describe("#104: asking KYRON stops when the reader leaves", () => {
  it("cancels the assistant run when the browser closes the request", async () => {
    const db = await createSeededDb();
    const aborted: string[] = [];
    let markDeleted = () => {};
    let markPrompted = () => {};
    const deleted = new Promise<void>((resolve) => {
      markDeleted = resolve;
    });
    const prompted = new Promise<void>((resolve) => {
      markPrompted = resolve;
    });
    const app = buildApp(
      parseApiConfig({
        KYRON_ENV: "test",
        KYRON_SESSION_SECRET: "test-kyron-qa-secret-0123456789abc",
      }),
      {
        db,
        assistantTransport: {
          async createSession() {
            return { id: "sess-left" };
          },
          prompt() {
            markPrompted();
            return new Promise(() => {});
          },
          async abortSession(sessionID) {
            aborted.push(sessionID);
            return true;
          },
          async deleteSession() {
            markDeleted();
          },
        },
      },
    );
    try {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const { token } = login.json() as { token: string };
      const reader = new AbortController();
      const asking = fetch(`${address}/api/v1/projects/proj-alpha/kyron/ask`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ question: "สถานะ PR 101" }),
        signal: reader.signal,
      });
      await prompted;
      reader.abort();

      await expect(asking).rejects.toThrow();
      await deleted;
      expect(aborted).toEqual(["sess-left"]);
    } finally {
      await app.close();
      await db.close();
    }
  }, 10_000);
});

describe("#104: a reader who leaves while the sign-in is checked", () => {
  it("uses no quota and starts no assistant run", async () => {
    const db = await createSeededDb();
    const reader = new AbortController();
    let sessions = 0;
    let quotaUsed = 0;
    const quota = new UsageQuotaTracker({ maxRuns: 5, windowMs: 60_000 });
    const consume = quota.consume.bind(quota);
    quota.consume = (key) => {
      quotaUsed += 1;
      return consume(key);
    };
    let markGone = () => {};
    const gone = new Promise<void>((resolve) => {
      markGone = resolve;
    });
    let markAnswered = () => {};
    const answered = new Promise<void>((resolve) => {
      markAnswered = resolve;
    });
    const app = buildApp(
      parseApiConfig({
        KYRON_ENV: "test",
        KYRON_SESSION_SECRET: "test-kyron-qa-secret-0123456789abc",
      }),
      {
        db,
        assistantQuota: quota,
        assistantTransport: {
          async createSession() {
            sessions += 1;
            return { id: "sess-unwanted" };
          },
          prompt: async () => ({ text: "UNKNOWN" }),
          abortSession: async () => true,
          deleteSession: async () => {},
        },
        supabaseAuthVerifier: {
          async verifyAccessToken() {
            reader.abort();
            await gone;
            return { id: "supabase-lead", email: "lead@example.com" };
          },
        },
      },
    );
    app.server.on("connection", (socket) => socket.once("close", markGone));
    app.addHook("onSend", async () => markAnswered());
    try {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const asking = fetch(`${address}/api/v1/projects/proj-alpha/kyron/ask`, {
        method: "POST",
        headers: {
          authorization: "Bearer header.payload.signature",
          "content-type": "application/json",
        },
        body: JSON.stringify({ question: "สถานะ PR 101" }),
        signal: reader.signal,
      });

      await expect(asking).rejects.toThrow();
      await answered;
      expect(quotaUsed).toBe(0);
      expect(sessions).toBe(0);
    } finally {
      await app.close();
      await db.close();
    }
  }, 10_000);
});

describe("#104: asking KYRON without an AI runtime", () => {
  it("returns 503 instead of a made-up answer", async () => {
    const db = await createSeededDb();
    const app = buildApp(
      parseApiConfig({
        KYRON_ENV: "test",
        KYRON_SESSION_SECRET: "test-kyron-qa-secret-0123456789abc",
      }),
      { db },
    );
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const { token } = login.json() as { token: string };

      const asked = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: { question: "สถานะ PR 101" },
      });

      expect(asked.statusCode).toBe(503);
      expect(asked.json()).toEqual({ error: "KYRON assistant transport not configured" });
    } finally {
      await app.close();
      await db.close();
    }
  });
});
