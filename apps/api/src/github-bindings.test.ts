import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { GitHubError } from "./github-app.ts";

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

describe("P2-01 (#32): Read-only GitHub installation and repository binding", () => {
  it("shows approved read-only repo in settings and returns no content for unapproved or revoked repos", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-gh-bindings-secret-0123456789",
    });
    const approvedRepos = new Set(["1001:Slow-Inc/Kyron"]);
    const app = buildApp(config, {
      db,
      verifyGitHubInstallation: async (input) => ({
        approved: approvedRepos.has(`${input.installationId}:${input.fullName}`),
      }),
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
      const devToken = await login("dev@example.com");
      const otherToken = await login("other@example.com");

      // 1. Approved repo binds as read_only and appears in project settings.
      const bindRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          installationId: "1001",
          repositoryId: "repo-1490569026",
          fullName: "Slow-Inc/Kyron",
        },
      });
      expect(bindRes.statusCode).toBe(201);
      const { repository } = bindRes.json() as {
        repository: { id: string; accessMode: string; fullName: string };
      };
      expect(repository.accessMode).toBe("read_only");

      const settingsRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(settingsRes.statusCode).toBe(200);
      expect(settingsRes.json()).toMatchObject({
        repositories: [{ id: repository.id, fullName: "Slow-Inc/Kyron", accessMode: "read_only" }],
      });

      // 2. Unapproved repository is rejected (403) and never stored.
      const unapprovedRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          installationId: "1001",
          repositoryId: "repo-secret-999",
          fullName: "Slow-Inc/Secret-Control",
        },
      });
      expect(unapprovedRes.statusCode).toBe(403);

      const unapprovedAccess = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/repositories/repo-secret-999/access",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(unapprovedAccess.statusCode).toBe(403);
      expect(unapprovedAccess.json()).not.toHaveProperty("repository");

      // 3. Regular member cannot bind/revoke (403); cross-project user cannot view settings (403).
      const memberBind = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${devToken}` },
        payload: {
          installationId: "1001",
          repositoryId: "repo-1490569026",
          fullName: "Slow-Inc/Kyron",
        },
      });
      expect(memberBind.statusCode).toBe(403);
      expect(memberBind.json()).toMatchObject({
        error: "Owner or maintainer role required for this project",
      });

      const memberRevoke = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/github/repositories/${repository.id}/revoke`,
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(memberRevoke.statusCode).toBe(403);

      // Missing installation verifier fails closed (403) even for a project owner.
      const appWithoutVerifier = buildApp(config, { db });
      try {
        const failClosedBind = await appWithoutVerifier.inject({
          method: "POST",
          url: "/api/v1/projects/proj-alpha/github/repositories",
          headers: { authorization: `Bearer ${leadToken}` },
          payload: {
            installationId: "1001",
            repositoryId: "repo-1490569026",
            fullName: "Slow-Inc/Kyron",
          },
        });
        expect(failClosedBind.statusCode).toBe(403);
      } finally {
        await appWithoutVerifier.close();
      }

      const crossSettings = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossSettings.statusCode).toBe(403);

      // 4. Revoking the binding removes it from settings and returns 403 with no content.
      const revokeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/github/repositories/${repository.id}/revoke`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);

      const settingsAfter = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(settingsAfter.statusCode).toBe(200);
      expect(settingsAfter.json()).toEqual({ repositories: [] });

      const accessAfter = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/repositories/repo-1490569026/access",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(accessAfter.statusCode).toBe(403);
      expect(accessAfter.json()).not.toHaveProperty("repository");
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("shows the repositories to choose from only to someone who may connect one", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-gh-bindings-secret-0123456789",
    });
    let asked = 0;
    let isDown = false;
    const app = buildApp(config, {
      db,
      listGitHubRepositories: async () => {
        asked += 1;
        if (isDown) throw new GitHubError("GitHubError", 500);
        return ["Slow-Inc/Beacon", "Slow-Inc/Kyron"];
      },
    });
    const withoutGitHub = buildApp(config, { db });
    const list = async (server: typeof app, email?: string) => {
      const login = await server.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: email ?? "lead@example.com" },
      });
      const { token } = login.json() as { token: string };
      return server.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/repositories/available",
        headers: email ? { authorization: `Bearer ${token}` } : {},
      });
    };
    try {
      expect((await list(app)).statusCode).toBe(401);
      for (const email of ["dev@example.com", "other@example.com"]) {
        const refused = await list(app, email);
        expect(refused.statusCode, email).toBe(403);
        expect(refused.body).not.toContain("Beacon");
      }
      expect(asked).toBe(0);
      const shown = await list(app, "lead@example.com");
      expect(shown.json()).toEqual({ repositories: ["Slow-Inc/Beacon", "Slow-Inc/Kyron"] });
      isDown = true;
      expect((await list(app, "lead@example.com")).statusCode).toBe(502);
      expect((await list(withoutGitHub, "lead@example.com")).statusCode).toBe(503);
    } finally {
      await app.close();
      await withoutGitHub.close();
      await db.close();
    }
  });
});
