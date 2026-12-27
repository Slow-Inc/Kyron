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
  `);
  return db;
}

describe("P1-04a (#29): Scoped features, tasks, 1-level subtasks, version conflicts & foreign owners", () => {
  it("supports feature/task/subtask CRUD and rejects stale edits, 2nd-level subtasks, foreign owners, and viewers", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-work-items-secret-0123456789ab",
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

      // 1. Create feature with valid in-project owner.
      const createFeatRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/features",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { title: "Session Isolation", ownerId: "user-dev", status: "in_progress" },
      });
      expect(createFeatRes.statusCode).toBe(201);
      const { feature } = createFeatRes.json() as { feature: { id: string; version: number } };
      expect(feature.version).toBe(1);

      // 2. Reject creating feature with foreign owner from proj-beta (400).
      const foreignOwnerRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/features",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { title: "Bad Owner Feature", ownerId: "user-other" },
      });
      expect(foreignOwnerRes.statusCode).toBe(400);

      // 3. Viewer cannot create, update, or delete features (403, never 409/404).
      const viewerCreateRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/features",
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { title: "Viewer Attempt" },
      });
      expect(viewerCreateRes.statusCode).toBe(403);

      const viewerPatchFeatRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/features/${feature.id}`,
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { version: 1, title: "Viewer Edit Attempt" },
      });
      expect(viewerPatchFeatRes.statusCode).toBe(403);

      const viewerDeleteFeatRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/proj-alpha/features/${feature.id}?version=1&tasks=1`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerDeleteFeatRes.statusCode).toBe(403);

      // 4. Update feature increments version to 2; stale edit with version 1 returns 409.
      const updateFeatRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/features/${feature.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, title: "Session Isolation v2" },
      });
      expect(updateFeatRes.statusCode).toBe(200);
      expect((updateFeatRes.json() as { feature: { version: number } }).feature.version).toBe(2);

      const staleFeatRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/features/${feature.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, title: "Stale Overwrite" },
      });
      expect(staleFeatRes.statusCode).toBe(409);

      // 5. Create top-level task and 1-level subtask.
      const parentTaskRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { featureId: feature.id, title: "Add RLS policies", ownerId: "user-dev" },
      });
      expect(parentTaskRes.statusCode).toBe(201);
      const { task: parentTask } = parentTaskRes.json() as {
        task: { id: string; version: number };
      };

      const subTaskRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: feature.id,
          parentTaskId: parentTask.id,
          title: "Write rollback test",
          ownerId: "user-lead",
        },
      });
      expect(subTaskRes.statusCode).toBe(201);
      const { task: subTask } = subTaskRes.json() as { task: { id: string; version: number } };

      // 6. Reject 2nd-level (grandchild) subtask (400 via DB trigger).
      const grandChildRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: feature.id,
          parentTaskId: subTask.id,
          title: "Too deep subtask",
        },
      });
      expect(grandChildRes.statusCode).toBe(400);

      // 7. Update task version 1 -> 2; stale edit with version 1 returns 409; foreign owner returns 400.
      const updateTaskRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/tasks/${subTask.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, status: "done" },
      });
      expect(updateTaskRes.statusCode).toBe(200);

      const staleTaskRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/tasks/${subTask.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 1, status: "todo" },
      });
      expect(staleTaskRes.statusCode).toBe(409);

      const badTaskOwnerRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/tasks/${subTask.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: 2, ownerId: "user-other" },
      });
      expect(badTaskOwnerRes.statusCode).toBe(400);

      // Viewer cannot PATCH or DELETE tasks (403, never 409/404).
      const viewerPatchTaskRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/tasks/${subTask.id}`,
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { version: 2, status: "todo" },
      });
      expect(viewerPatchTaskRes.statusCode).toBe(403);

      const viewerDeleteTaskRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/proj-alpha/tasks/${subTask.id}?version=2&tasks=0`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerDeleteTaskRes.statusCode).toBe(403);

      // 8. Cross-project user cannot list features or tasks in proj-alpha (403).
      const crossList = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossList.statusCode).toBe(403);

      // 9. Delete subtask, then delete feature (cascades remaining tasks cleanly).
      const delTask = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/proj-alpha/tasks/${subTask.id}?version=2&tasks=0`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(delTask.statusCode).toBe(200);

      const delFeat = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/proj-alpha/features/${feature.id}?version=2&tasks=1`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(delFeat.statusCode).toBe(200);

      const tasksAfter = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(tasksAfter.statusCode).toBe(200);
      expect(tasksAfter.json()).toEqual({ tasks: [] });
    } finally {
      await app.close();
      await db.close();
    }
  });
});
