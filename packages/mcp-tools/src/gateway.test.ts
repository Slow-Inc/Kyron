import { PGlite } from "@electric-sql/pglite";
import { applyMigrations } from "@kyron/database";
import { GrantStore } from "@kyron/opencode-client";
import { describe, expect, it } from "vitest";
import { KyronMcpGateway } from "./gateway.ts";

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
      ('feat-1', 'ws-1', 'proj-alpha', 'Login Isolation', 'user-lead', 'in_progress');

    INSERT INTO tasks (id, workspace_id, project_id, feature_id, title, owner_id, status) VALUES
      ('t-1', 'ws-1', 'proj-alpha', 'feat-1', 'Add RLS', 'user-lead', 'done'),
      ('t-2', 'ws-1', 'proj-alpha', 'feat-1', 'Add Audit', 'user-lead', 'todo');

    INSERT INTO api_plans (id, workspace_id, project_id, method, path, environment, owner_id, readiness) VALUES
      ('api-1', 'ws-1', 'proj-alpha', 'POST', '/v1/payments', 'production', 'user-lead', 'pending_checks');

    INSERT INTO api_readiness_evidence
      (id, workspace_id, project_id, api_plan_id, environment, stage, source_type, source_ref, observed_at) VALUES
      ('ev-1', 'ws-1', 'proj-alpha', 'api-1', 'production', 'merged', 'github_pr', 'https://github.com/Slow-Inc/Kyron/pull/101', '2026-12-19T02:00:00.000Z');

    INSERT INTO github_repo_bindings
      (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status) VALUES
      ('ghb-1', 'ws-1', 'proj-alpha', '1001', 'repo-1', 'Slow-Inc/Kyron', 'read_only', 'active');

    INSERT INTO github_activity_items
      (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author, url, source_updated_at) VALUES
      ('gha-1', 'ws-1', 'proj-alpha', 'repo-1', 'pr', 'pr-101', 101, 'Add RLS policies', 'merged', 'mina', 'https://github.com/Slow-Inc/Kyron/pull/101', '2026-12-19T02:00:00.000Z');
  `);
  return db;
}

describe("P3-02 (#38): Scoped MCP tools with typed evidence, strict selectors & per-call revocation", () => {
  it("returns typed status, timestamps and citations and denies invalid selectors, forged fields and revoked access", async () => {
    const db = await createSeededDb();
    const grants = new GrantStore();
    const gateway = new KyronMcpGateway(db, grants);

    try {
      const grant = grants.issue(
        {
          tenantId: "ws-1",
          projectId: "proj-alpha",
          actorUserId: "user-lead",
          conversationId: "conv-1",
          policyVersion: 1,
        },
        { ttlMs: 45_000, maxToolCalls: 10 },
      );

      // 1. Progress tool returns typed counts + citations + timestamp.
      const progressRes = await gateway.callTool(grant.token, "kyron_project_get_progress", {
        projectId: "proj-alpha",
      });
      expect(progressRes.ok).toBe(true);
      if (progressRes.ok) {
        expect(progressRes.observedAt).toBeTruthy();
        expect(progressRes.citations).toHaveLength(1);
        expect(progressRes.data).toMatchObject({
          completedTasks: 1,
          totalTasks: 2,
          progressPercent: 50,
        });
      }

      // 2. API readiness tool returns typed per-environment readiness + PR citation.
      const readinessRes = await gateway.callTool(grant.token, "kyron_api_get_readiness", {
        projectId: "proj-alpha",
        apiPlanId: "api-1",
      });
      expect(readinessRes.ok).toBe(true);
      if (readinessRes.ok) {
        expect(readinessRes.citations[0]).toMatchObject({
          url: "https://github.com/Slow-Inc/Kyron/pull/101",
          observedAt: "2026-12-19T02:00:00.000Z",
        });
      }

      // 3. GitHub activity tool returns typed items + source URLs.
      const activityRes = await gateway.callTool(grant.token, "kyron_github_list_activity", {
        projectId: "proj-alpha",
        kind: "pr",
        limit: 5,
      });
      expect(activityRes.ok).toBe(true);
      if (activityRes.ok) {
        expect(activityRes.citations[0]?.url).toBe("https://github.com/Slow-Inc/Kyron/pull/101");
      }

      // 4. Unknown tools (bash/read/write), forged extra fields, and cross-project selectors are denied.
      expect(await gateway.callTool(grant.token, "bash", { cmd: "ls" })).toMatchObject({
        ok: false,
        code: "unknown_tool",
      });

      expect(
        await gateway.callTool(grant.token, "kyron_project_get_progress", {
          projectId: "proj-alpha",
          actorId: "user-other",
        }),
      ).toMatchObject({ ok: false, code: "invalid_arguments" });

      expect(
        await gateway.callTool(grant.token, "kyron_project_get_progress", {
          projectId: "proj-beta",
        }),
      ).toMatchObject({ ok: false, code: "forbidden_scope" });

      // 4b. Knowledge search & decisions history tool validation and scope enforcement.
      expect(
        await gateway.callTool(grant.token, "kyron_knowledge_search", {
          projectId: "proj-alpha",
          query: "   ",
        }),
      ).toMatchObject({ ok: false, code: "invalid_arguments" });

      expect(
        await gateway.callTool(grant.token, "kyron_knowledge_search", {
          projectId: "proj-beta",
          query: "webhook",
        }),
      ).toMatchObject({ ok: false, code: "forbidden_scope" });

      expect(
        await gateway.callTool(grant.token, "kyron_decisions_get_history", {
          projectId: "proj-alpha",
          asOf: "not-a-date",
        }),
      ).toMatchObject({ ok: false, code: "invalid_arguments" });

      const knowledgeOk = await gateway.callTool(grant.token, "kyron_knowledge_search", {
        projectId: "proj-alpha",
        query: "webhook",
      });
      expect(knowledgeOk.ok).toBe(true);
      if (knowledgeOk.ok) {
        expect(knowledgeOk.tool).toBe("kyron_knowledge_search");
      }

      // 5. Revoking membership in DB mid-grant denies the very next MCP call under RLS!
      await db.exec(
        "UPDATE project_memberships SET revoked_at = now() WHERE project_id = 'proj-alpha' AND user_id = 'user-lead'",
      );
      const afterRevoke = await gateway.callTool(grant.token, "kyron_project_get_progress", {
        projectId: "proj-alpha",
      });
      expect(afterRevoke).toMatchObject({ ok: false, code: "access_denied" });
    } finally {
      await db.close();
    }
  });
});
