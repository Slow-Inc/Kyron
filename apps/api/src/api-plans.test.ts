import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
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
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-viewer', 'viewer'),
      ('mem-4', 'ws-1', 'proj-beta', 'user-other', 'owner');

    INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
      ('feat-alpha', 'ws-1', 'proj-alpha', 'Alpha Payments', 'user-dev', 'in_progress'),
      ('feat-beta', 'ws-1', 'proj-beta', 'Beta Secret', 'user-other', 'planned');
  `);
  return db;
}

describe("P1-04b (#30): Scoped API plans with environment, owner, cross-project & conflict checks", () => {
  it("saves and reopens endpoint/environment/owner and rejects cross-project refs and conflicting edits", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-api-plans-secret-0123456789ab",
    });
    const app = buildApp(config, { db });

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
      const viewerToken = await login("viewer@example.com");
      const otherToken = await login("other@example.com");

      // 1. Save an API plan with endpoint, environment, owner, and in-project feature.
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/api-plans",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: "feat-alpha",
          method: "POST",
          path: "/v1/payments",
          environment: "staging",
          ownerId: "user-dev",
          readiness: "pending_checks",
        },
      });
      expect(createRes.statusCode).toBe(201);
      const { plan } = createRes.json() as { plan: { id: string; version: number } };
      expect(plan.version).toBe(1);

      // 2. Reopen saved API plan by ID and list.
      const reopenRes = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(reopenRes.statusCode).toBe(200);
      expect(reopenRes.json()).toMatchObject({
        plan: {
          id: plan.id,
          featureId: "feat-alpha",
          method: "POST",
          path: "/v1/payments",
          environment: "staging",
          ownerId: "user-dev",
          readiness: "pending_checks",
          version: 1,
        },
      });

      // 3. Reject cross-project feature reference (400) and foreign owner (400).
      const crossFeatureRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/api-plans",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: "feat-beta",
          method: "GET",
          path: "/v1/secret",
          environment: "staging",
        },
      });
      expect(crossFeatureRes.statusCode).toBe(400);

      const foreignOwnerRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/api-plans",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          method: "GET",
          path: "/v1/health",
          environment: "production",
          ownerId: "user-other",
        },
      });
      expect(foreignOwnerRes.statusCode).toBe(400);

      // 4. Reject duplicate (method, path, environment) in same project (409).
      const dupRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/api-plans",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          method: "POST",
          path: "/v1/payments",
          environment: "staging",
        },
      });
      expect(dupRes.statusCode).toBe(409);

      // 5. Update version 1 -> 2, then reject stale conflicting edit with version 1 (409).
      const updateRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, readiness: "ready" },
      });
      expect(updateRes.statusCode).toBe(200);
      expect((updateRes.json() as { plan: { version: number } }).plan.version).toBe(2);

      const conflictRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, readiness: "blocked" },
      });
      expect(conflictRes.statusCode).toBe(409);

      // 6. Cross-project user cannot reopen proj-alpha API plans (403); viewer cannot PATCH/DELETE (403).
      const crossRead = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossRead.statusCode).toBe(403);

      const viewerPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}`,
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { version: 2, readiness: "blocked" },
      });
      expect(viewerPatch.statusCode).toBe(403);

      const viewerDelete = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}?version=2`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerDelete.statusCode).toBe(403);

      // 7. Deleting the linked feature detaches featureId to null without failing on NOT NULL project_id.
      const deleteFeatureRes = await app.inject({
        method: "DELETE",
        url: "/api/v1/projects/proj-alpha/features/feat-alpha?version=1&tasks=0",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(deleteFeatureRes.statusCode).toBe(200);

      const detachedRead = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/api-plans/${plan.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(detachedRead.statusCode).toBe(200);
      expect((detachedRead.json() as { plan: { featureId: string | null } }).plan.featureId).toBe(
        null,
      );
    } finally {
      await app.close();
      await db.close();
    }
  });
});
