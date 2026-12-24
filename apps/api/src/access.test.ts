import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations, redeemDiscordLinkCode } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { signProviderIdentity } from "./auth.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

describe("P1-03 (#27): Auth, multi-provider identity linking, integrations, and revocation", () => {
  it("reveals granted projects after login + Discord link, manages integrations, and blocks both channels immediately on revoke", async () => {
    const db = await createSeededDb();
    const sessionSecret = "test-session-secret-0123456789abcdef";
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: sessionSecret,
      DISCORD_BOT_TOKEN: "synthetic-token",
    });
    const app = buildApp(config, { db });
    const discordHeaders = {
      "x-kyron-provider": "discord",
      "x-kyron-external-id": "discord-arun-123",
      "x-kyron-provider-signature": signProviderIdentity(
        "discord",
        "discord-arun-123",
        sessionSecret,
      ),
    };

    try {
      // 1. Provider catalog exposes available & coming_soon apps for standalone UI.
      const catalogRes = await app.inject({ method: "GET", url: "/api/v1/providers" });
      expect(catalogRes.statusCode).toBe(200);
      const catalog = catalogRes.json() as { providers: Array<{ provider: string }> };
      expect(catalog.providers.map((p) => p.provider)).toContain("discord");
      expect(catalog.providers.map((p) => p.provider)).toContain("teams");

      // 2. Standalone login for Arun Dev and Mina Lead.
      const devLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "dev@example.com" },
      });
      expect(devLogin.statusCode).toBe(200);
      const { token: devToken } = devLogin.json() as { token: string };

      const leadLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      expect(leadLogin.statusCode).toBe(200);
      const { token: leadToken } = leadLogin.json() as { token: string };

      // 3. Before linking Discord, signed Discord channel request is denied (401).
      const unlinkedDiscord = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: discordHeaders,
      });
      expect(unlinkedDiscord.statusCode).toBe(401);

      // 4. Arun links Discord identity via authenticated Web session.
      const linkRes = await app.inject({
        method: "POST",
        url: "/api/v1/identities/discord/code",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(linkRes.statusCode).toBe(201);
      expect(await redeemDiscordLinkCode(db, linkRes.json().code, "discord-arun-123")).toBe(
        "Arun Dev",
      );

      // Linking an already-linked external identity to another user returns 409.
      const linkStatuses = [];
      for (const token of [devToken, leadToken]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/identities/link",
          headers: { authorization: `Bearer ${token}` },
          payload: { provider: "github", externalId: "arun" },
        });
        linkStatuses.push(res.statusCode);
      }
      expect(linkStatuses).toEqual([201, 409]);

      // 5. Lead connects and updates Discord integration on proj-alpha; Dev (member) cannot mutate.
      const leadConnect = await app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj-alpha/integrations",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          provider: "discord",
          capabilities: ["chat_qa"],
          status: "connected",
          config: { guildId: "guild-1" },
        },
      });
      expect(leadConnect.statusCode).toBe(200);

      // Updating an existing integration (ON CONFLICT DO UPDATE) preserves project scope and updates config/status.
      const leadUpdate = await app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj-alpha/integrations",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          provider: "discord",
          capabilities: ["chat_qa"],
          status: "disconnected",
          config: { guildId: "guild-2" },
        },
      });
      expect(leadUpdate.statusCode).toBe(200);
      expect(leadUpdate.json()).toMatchObject({
        integration: {
          provider: "discord",
          status: "disconnected",
          config: { guildId: "guild-2" },
        },
      });

      const leadReconnect = await app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj-alpha/integrations",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          provider: "discord",
          capabilities: ["chat_qa"],
          status: "connected",
          config: { guildId: "guild-1" },
        },
      });
      expect(leadReconnect.statusCode).toBe(200);

      const devMutate = await app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj-alpha/integrations",
        headers: { authorization: `Bearer ${devToken}` },
        payload: { provider: "github", capabilities: ["repo_sync"] },
      });
      expect(devMutate.statusCode).toBe(403);

      // Invalid capability for provider is rejected (400).
      const badCap = await app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj-alpha/integrations",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { provider: "github", capabilities: ["chat_qa"] },
      });
      expect(badCap.statusCode).toBe(400);

      // ADR 0002: coming_soon provider without an adapter cannot be enabled (400).
      const comingSoon = await app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj-alpha/integrations",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { provider: "teams", capabilities: ["chat_qa"] },
      });
      expect(comingSoon.statusCode).toBe(400);

      // 6. Both Web and Discord now see proj-alpha (with connected Discord integration) and NOT proj-beta.
      const ownSingle = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(ownSingle.statusCode).toBe(200);

      const foreignSingle = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-beta",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(foreignSingle.statusCode).toBe(403);

      const webBefore = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(webBefore.statusCode).toBe(200);
      expect(webBefore.json()).toMatchObject({
        channel: "web",
        projects: [{ id: "proj-alpha", integrations: [{ provider: "discord" }] }],
      });

      // Unsigned provider headers are rejected even after linking (401).
      const unsignedDiscord = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { "x-kyron-provider": "discord", "x-kyron-external-id": "discord-arun-123" },
      });
      expect(unsignedDiscord.statusCode).toBe(401);

      const discordBefore = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: discordHeaders,
      });
      expect(discordBefore.statusCode).toBe(200);
      expect(discordBefore.json()).toMatchObject({
        channel: "discord",
        projects: [{ id: "proj-alpha", integrations: [{ provider: "discord" }] }],
      });

      // 7. Lead revokes Arun's membership on proj-alpha.
      const revokeRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/members/user-dev/revoke",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);

      // 8. Very next request from BOTH Web and Discord no longer sees proj-alpha.
      const webAfter = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(webAfter.statusCode).toBe(200);
      expect(webAfter.json()).toEqual({ channel: "web", projects: [] });

      const discordAfter = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: discordHeaders,
      });
      expect(discordAfter.statusCode).toBe(200);
      expect(discordAfter.json()).toEqual({ channel: "discord", projects: [] });

      // 9. Unlinking Discord immediately denies Discord auth (401).
      const unlinkRes = await app.inject({
        method: "DELETE",
        url: "/api/v1/identities/discord/discord-arun-123",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(unlinkRes.statusCode).toBe(200);

      const discordAfterUnlink = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: discordHeaders,
      });
      expect(discordAfterUnlink.statusCode).toBe(401);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("blocks seeded email-only login by default when KYRON_ENV is omitted or set to production (403)", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_SESSION_SECRET: "prod-session-secret-0123456789abcdef",
    });
    expect(config.KYRON_ENV).toBe("production");
    const app = buildApp(config, { db });

    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      expect(res.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
