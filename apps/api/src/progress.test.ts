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
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-beta', 'user-other', 'owner');

    INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
      ('feat-1', 'ws-1', 'proj-alpha', 'Login Flow', 'user-lead', 'in_progress'),
      ('feat-empty', 'ws-1', 'proj-alpha', 'Future Feature', 'user-lead', 'planned');

    INSERT INTO tasks (id, workspace_id, project_id, feature_id, parent_task_id, title, owner_id, status) VALUES
      ('t-1', 'ws-1', 'proj-alpha', 'feat-1', NULL, 'Parent A', 'user-lead', 'done'),
      ('t-2', 'ws-1', 'proj-alpha', 'feat-1', NULL, 'Parent B', 'user-lead', 'in_progress'),
      ('t-3', 'ws-1', 'proj-alpha', 'feat-1', 't-2', 'Subtask B1', 'user-lead', 'todo');

    INSERT INTO github_repo_bindings (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status) VALUES
      ('ghb-1', 'ws-1', 'proj-alpha', '1001', 'repo-1', 'Slow-Inc/Kyron', 'read_only', 'active');

    INSERT INTO github_sync_cursors (project_id, workspace_id, repository_id, kind, next_page, status, last_synced_at) VALUES
      ('proj-alpha', 'ws-1', 'repo-1', 'pr', 1, 'fresh', '2026-12-19T04:00:00.000Z'),
      ('proj-alpha', 'ws-1', 'repo-1', 'commit', 2, 'stale', '2026-12-19T03:00:00.000Z');
  `);
  return db;
}

describe("P2-05 (#36): Deterministic progress projections, scope changes, zero denominator & stale data", () => {
  it("recalculates totals by scope with explicit inputs and surfaces zero_denominator and stale_sync uncertainties", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-progress-secret-0123456789abc",
    });
    const app = buildApp(config, { db, sessionSecret: "test-progress-secret-012345" });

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

      // 1. Default scope=all_tasks -> 1/3 = 33%, feat-empty has null% + zero_denominator, stale_sync flagged.
      const allRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/progress?scope=all_tasks",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(allRes.statusCode).toBe(200);
      expect(allRes.json()).toMatchObject({
        scope: "all_tasks",
        completedTasks: 1,
        totalTasks: 3,
        progressPercent: 33,
        uncertainties: ["stale_sync"],
        freshness: { status: "stale", isStale: true },
        features: [
          {
            featureId: "feat-1",
            completedTasks: 1,
            totalTasks: 3,
            progressPercent: 33,
            uncertainties: ["stale_sync"],
            inputs: {
              taskIds: ["t-1", "t-2", "t-3"],
              completedTaskIds: ["t-1"],
              excludedSubtaskCount: 0,
            },
          },
          {
            featureId: "feat-empty",
            completedTasks: 0,
            totalTasks: 0,
            progressPercent: null,
            uncertainties: ["zero_denominator", "stale_sync"],
          },
        ],
      });

      // 2. Scope change to top_level_only -> 1/2 = 50%, excludedSubtaskCount = 1.
      const topRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/progress?scope=top_level_only",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(topRes.statusCode).toBe(200);
      expect(topRes.json()).toMatchObject({
        scope: "top_level_only",
        completedTasks: 1,
        totalTasks: 2,
        progressPercent: 50,
        features: [
          {
            featureId: "feat-1",
            completedTasks: 1,
            totalTasks: 2,
            progressPercent: 50,
            inputs: {
              taskIds: ["t-1", "t-2"],
              completedTaskIds: ["t-1"],
              excludedSubtaskCount: 1,
            },
          },
          {
            featureId: "feat-empty",
            progressPercent: null,
            uncertainties: ["zero_denominator", "stale_sync"],
          },
        ],
      });

      // Cross-project user cannot view progress projection (403).
      const crossRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/progress",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossRes.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
