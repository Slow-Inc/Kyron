import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { MyWorkProjection, Task } from "@kyron/contracts";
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
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');

    INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
      ('feat-1', 'ws-1', 'proj-alpha', 'Session Isolation', 'user-dev', 'in_progress'),
      ('feat-beta', 'ws-1', 'proj-beta', 'Secret Beta Feature', 'user-other', 'in_progress');
  `);
  return db;
}

describe("P7-01 (#59): My Work assigned scope reflects reassignments & weights without rankings or subtask double counting", () => {
  it("updates scope on weight edits and reassignments, never double counts parent+subtask, and contains no rankings", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-mywork-session-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-mywork-secret-0123456789",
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
      const otherToken = await login("other@example.com");

      // Create parent task (weight 10) + 2 subtasks (weight 3 done, weight 2 todo) all assigned to user-dev,
      // plus 1 standalone task (weight 5 todo) assigned to user-dev.
      const parentRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: "feat-1",
          title: "Parent RLS Migration",
          ownerId: "user-dev",
          status: "in_progress",
          weight: 10,
        },
      });
      const { task: parent } = parentRes.json() as { task: Task };

      const sub1Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: "feat-1",
          parentTaskId: parent.id,
          title: "Write SQL policies",
          ownerId: "user-dev",
          status: "done",
          weight: 3,
        },
      });
      const { task: sub1 } = sub1Res.json() as { task: Task };

      await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: "feat-1",
          parentTaskId: parent.id,
          title: "Add rollback test",
          ownerId: "user-dev",
          status: "todo",
          weight: 2,
        },
      });

      const standaloneRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/tasks",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          featureId: "feat-1",
          title: "Document session header",
          ownerId: "user-dev",
          status: "todo",
          weight: 5,
        },
      });
      const { task: standalone } = standaloneRes.json() as { task: Task };

      // 1. Check initial My Work for user-dev:
      // Parent (weight 10) MUST NOT be double-counted alongside its owned subtasks (3 + 2).
      // Expected totalWeight = 3 + 2 + 5 = 10; completedWeight = 3 -> 30%.
      const initialRes = await app.inject({
        method: "GET",
        url: "/api/v1/my-work?projectId=proj-alpha",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(initialRes.statusCode).toBe(200);
      const initial = initialRes.json() as MyWorkProjection;
      expect(initial.assignedTaskCount).toBe(4);
      expect(initial.countedTaskCount).toBe(3);
      expect(initial.excludedParentCount).toBe(1);
      expect(initial.totalWeight).toBe(10);
      expect(initial.completedWeight).toBe(3);
      expect(initial.progressPercent).toBe(30);
      const parentEntry = initial.tasks.find((t) => t.taskId === parent.id);
      expect(parentEntry?.countedInTotal).toBe(false);
      expect(parentEntry?.excludedReason).toBe("subtasks_counted");

      // Strictly NO ranking / leaderboard fields in response.
      const serialized = JSON.stringify(initial).toLowerCase();
      expect(serialized).not.toContain("rank");
      expect(serialized).not.toContain("leaderboard");
      expect(serialized).not.toContain("percentile");

      // 2. Change weight of sub1 (done) from 3 -> 8: totalWeight = 8 + 2 + 5 = 15, completedWeight = 8 -> 53%.
      const weightUpdate = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/tasks/${sub1.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: sub1.version, weight: 8 },
      });
      expect(weightUpdate.statusCode).toBe(200);

      const afterWeightRes = await app.inject({
        method: "GET",
        url: "/api/v1/my-work?projectId=proj-alpha",
        headers: { authorization: `Bearer ${devToken}` },
      });
      const afterWeight = afterWeightRes.json() as MyWorkProjection;
      expect(afterWeight.totalWeight).toBe(15);
      expect(afterWeight.completedWeight).toBe(8);
      expect(afterWeight.progressPercent).toBe(53);

      // 3. Reassign standalone task (weight 5) from user-dev -> user-lead.
      const reassignRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/tasks/${standalone.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { version: standalone.version, ownerId: "user-lead" },
      });
      expect(reassignRes.statusCode).toBe(200);

      // user-dev now has totalWeight = 8 + 2 = 10, completedWeight = 8 -> 80%.
      const devAfterReassign = (
        await app.inject({
          method: "GET",
          url: "/api/v1/my-work?projectId=proj-alpha",
          headers: { authorization: `Bearer ${devToken}` },
        })
      ).json() as MyWorkProjection;
      expect(devAfterReassign.totalWeight).toBe(10);
      expect(devAfterReassign.completedWeight).toBe(8);
      expect(devAfterReassign.progressPercent).toBe(80);
      expect(devAfterReassign.tasks.some((t) => t.taskId === standalone.id)).toBe(false);

      // user-lead now sees the reassigned standalone task (weight 5, 0% done).
      const leadAfterReassign = (
        await app.inject({
          method: "GET",
          url: "/api/v1/my-work?projectId=proj-alpha",
          headers: { authorization: `Bearer ${leadToken}` },
        })
      ).json() as MyWorkProjection;
      expect(leadAfterReassign.totalWeight).toBe(5);
      expect(leadAfterReassign.completedWeight).toBe(0);
      expect(leadAfterReassign.progressPercent).toBe(0);
      expect(leadAfterReassign.tasks.map((t) => t.taskId)).toEqual([standalone.id]);

      // 4. Cross-project user cannot query proj-alpha My Work (403) and repeated projectId returns 400.
      const crossRes = await app.inject({
        method: "GET",
        url: "/api/v1/my-work?projectId=proj-alpha",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossRes.statusCode).toBe(403);

      const repeatedProjRes = await app.inject({
        method: "GET",
        url: "/api/v1/my-work?projectId=a&projectId=b",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(repeatedProjRes.statusCode).toBe(400);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
