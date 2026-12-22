import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { TeamAdminOverview } from "@kyron/contracts";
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
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-viewer', 'viewer@example.com', 'Noi Viewer'),
      ('user-new', 'new@example.com', 'Pim New');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-viewer', 'viewer');

    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', ARRAY['chat_qa'], 'connected', '{}'),
      ('int-2', 'ws-1', 'proj-alpha', 'github', ARRAY['repo_sync'], 'connected', '{}');

    INSERT INTO github_repo_bindings (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status) VALUES
      ('ghb-1', 'ws-1', 'proj-alpha', '1001', 'repo-1', 'Slow-Inc/Kyron', 'read_only', 'active');

    INSERT INTO github_sync_cursors (project_id, workspace_id, repository_id, kind, next_page, status, last_synced_at) VALUES
      ('proj-alpha', 'ws-1', 'repo-1', 'pr', 2, 'stale', '2026-12-19T01:00:00.000Z');
  `);
  return db;
}

describe("P7-02 (#60): Team administration & integration health restricted to leads", () => {
  it("allows lead to assign/revoke members and inspect integration health while blocking ordinary members", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-team-admin-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-team-admin-secret-0123456789",
    });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      return (res.json() as { token: string }).token;
    }

    try {
      const leadToken = await login("lead@example.com");
      const devToken = await login("dev@example.com");
      const viewerToken = await login("viewer@example.com");
      const newToken = await login("new@example.com");

      // 1. Ordinary member and viewer CANNOT inspect team admin or assign/revoke members (403).
      for (const token of [devToken, viewerToken]) {
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/v1/projects/proj-alpha/team/admin",
              headers: { authorization: `Bearer ${token}` },
            })
          ).statusCode,
        ).toBe(403);

        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/v1/projects/proj-alpha/team/members",
              headers: { authorization: `Bearer ${token}` },
              payload: { userId: "user-new", role: "member" },
            })
          ).statusCode,
        ).toBe(403);

        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/v1/projects/proj-alpha/team/members/user-viewer/revoke",
              headers: { authorization: `Bearer ${token}` },
            })
          ).statusCode,
        ).toBe(403);
      }

      // 2. Lead inspects team & integration health (detects degraded stale GitHub sync + healthy Discord).
      const adminRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/team/admin",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(adminRes.statusCode).toBe(200);
      const overview = adminRes.json() as TeamAdminOverview;
      expect(overview.members.map((m) => m.userId)).toEqual([
        "user-dev",
        "user-lead",
        "user-viewer",
      ]);
      const ghHealth = overview.integrationHealth.find((i) => i.provider === "github");
      const discordHealth = overview.integrationHealth.find((i) => i.provider === "discord");
      expect(ghHealth?.status).toBe("degraded");
      expect(discordHealth?.status).toBe("healthy");

      // 3. Lead assigns user-new as member -> user-new immediately gains access to proj-alpha.
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/v1/projects/proj-alpha",
            headers: { authorization: `Bearer ${newToken}` },
          })
        ).statusCode,
      ).toBe(403);

      const assignRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { userId: "user-new", role: "member" },
      });
      expect(assignRes.statusCode).toBe(201);

      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/v1/projects/proj-alpha",
            headers: { authorization: `Bearer ${newToken}` },
          })
        ).statusCode,
      ).toBe(200);

      // 4. Lead revokes user-new -> user-new immediately loses access (403).
      const revokeRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members/user-new/revoke",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);

      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/v1/projects/proj-alpha",
            headers: { authorization: `Bearer ${newToken}` },
          })
        ).statusCode,
      ).toBe(403);

      // 5. Lead cannot revoke or demote the last remaining project owner (400).
      const revokeLastOwner = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members/user-lead/revoke",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeLastOwner.statusCode).toBe(400);

      const demoteLastOwner = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { userId: "user-lead", role: "member" },
      });
      expect(demoteLastOwner.statusCode).toBe(400);

      // 6. Maintainer can assign member/viewer, but CANNOT escalate self or others to owner or revoke owner (403).
      const promoteMaintainer = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { userId: "user-dev", role: "maintainer" },
      });
      expect(promoteMaintainer.statusCode).toBe(201);

      const maintAssignMember = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${devToken}` },
        payload: { userId: "user-new", role: "viewer" },
      });
      expect(maintAssignMember.statusCode).toBe(201);

      const maintEscalateOwner = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${devToken}` },
        payload: { userId: "user-dev", role: "owner" },
      });
      expect(maintEscalateOwner.statusCode).toBe(403);

      const maintRevokeOwner = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members/user-lead/revoke",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(maintRevokeOwner.statusCode).toBe(403);

      // 7. Assigning a nonexistent user returns 400; re-assigning a revoked member reactivates them.
      const ghostAssign = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { userId: "user-does-not-exist", role: "member" },
      });
      expect(ghostAssign.statusCode).toBe(400);

      const reactivateRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/team/members",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { userId: "user-new", role: "member" },
      });
      expect(reactivateRes.statusCode).toBe(201);
      expect(reactivateRes.json()).toMatchObject({
        member: { userId: "user-new", role: "member", status: "active", revokedAt: null },
      });
    } finally {
      await app.close();
      await db.close();
    }
  });
});
