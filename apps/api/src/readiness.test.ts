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

    INSERT INTO api_plans (id, workspace_id, project_id, method, path, environment, owner_id, readiness) VALUES
      ('api-1', 'ws-1', 'proj-alpha', 'POST', '/v1/payments', 'production', 'user-lead', 'unknown');
  `);
  return db;
}

describe("P2-04 (#35): Per-environment API readiness evidence", () => {
  it("traces draft->deployed by environment and ensures merge alone never produces Ready", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-readiness-secret-0123456789ab",
    });
    const app = buildApp(config, { db, sessionSecret: "test-readiness-secret-012345" });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { token: string }).token;
    }

    async function addEvidence(
      token: string,
      environment: "development" | "staging" | "production",
      stage: "draft" | "open" | "merged" | "implemented" | "verified" | "deployed",
      sourceType: "github_pr" | "ci_check" | "deployment" | "manual_verification",
      sourceRef: string,
    ) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/api-plans/api-1/evidence",
        headers: { authorization: `Bearer ${token}` },
        payload: { environment, stage, sourceType, sourceRef },
      });
      expect(res.statusCode).toBe(201);
    }

    try {
      const leadToken = await login("lead@example.com");
      const otherToken = await login("other@example.com");

      // 1. Record draft, open, merged, implemented on production -> MUST NOT be ready!
      await addEvidence(leadToken, "production", "draft", "github_pr", "pr#101");
      await addEvidence(leadToken, "production", "open", "github_pr", "pr#101");
      await addEvidence(leadToken, "production", "merged", "github_pr", "pr#101");
      await addEvidence(leadToken, "production", "implemented", "github_pr", "sha-abc123");

      const afterMergeRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/api-plans/api-1/readiness",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(afterMergeRes.statusCode).toBe(200);
      expect(afterMergeRes.json()).toMatchObject({
        byEnvironment: {
          production: {
            readiness: "pending_checks",
            highestStage: "implemented",
            stagesSeen: ["draft", "open", "merged", "implemented"],
            missingRequirements: ["verified", "deployed"],
          },
          staging: {
            readiness: "unknown",
            highestStage: null,
          },
        },
      });

      // 2. Verify and deploy on staging -> staging becomes ready, production stays pending_checks!
      await addEvidence(leadToken, "staging", "verified", "ci_check", "run#501");
      await addEvidence(leadToken, "staging", "deployed", "deployment", "deploy-stg-1");

      const afterStagingRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/api-plans/api-1/readiness",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(afterStagingRes.statusCode).toBe(200);
      expect(afterStagingRes.json()).toMatchObject({
        byEnvironment: {
          staging: {
            readiness: "ready",
            highestStage: "deployed",
            missingRequirements: [],
          },
          production: {
            readiness: "pending_checks",
            missingRequirements: ["verified", "deployed"],
          },
        },
      });

      // 3. Verify and deploy on production -> production finally becomes ready across all 6 stages.
      await addEvidence(leadToken, "production", "verified", "manual_verification", "qa-signoff-1");
      await addEvidence(leadToken, "production", "deployed", "deployment", "deploy-prod-1");

      const finalRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/api-plans/api-1/readiness",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(finalRes.statusCode).toBe(200);
      expect(finalRes.json()).toMatchObject({
        byEnvironment: {
          production: {
            readiness: "ready",
            highestStage: "deployed",
            stagesSeen: ["draft", "open", "merged", "implemented", "verified", "deployed"],
            missingRequirements: [],
          },
        },
      });

      // Cross-project user cannot inspect readiness (403).
      const crossRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/api-plans/api-1/readiness",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossRes.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
