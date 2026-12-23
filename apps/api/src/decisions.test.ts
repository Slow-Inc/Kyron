import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { DecisionRecord } from "@kyron/contracts";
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
      ('user-reviewer', 'reviewer@example.com', 'Ton Reviewer'),
      ('user-viewer', 'viewer@example.com', 'Noi Viewer'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-reviewer', 'maintainer'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-viewer', 'viewer'),
      ('mem-4', 'ws-1', 'proj-beta', 'user-other', 'owner');

    INSERT INTO documents (id, workspace_id, project_id, title, created_by) VALUES
      ('doc-1', 'ws-1', 'proj-alpha', 'Sync Architecture', 'user-lead');
    INSERT INTO document_revisions
      (id, workspace_id, project_id, document_id, revision_number, filename, mime_type,
       size_bytes, sha256, source_locator, content, uploaded_by)
    SELECT 'rev-' || n, 'ws-1', 'proj-alpha', 'doc-1', n, 'sync.md', 'text/markdown', 4, 'sha',
           'kyron://projects/proj-alpha/documents/doc-1/revisions/' || n, 'Sync', 'user-lead'
    FROM generate_series(1, 2) AS n;
  `);
  return db;
}

describe("P4-03 (#44): Decision Memory confirmation, superseding & historical preservation", () => {
  it("blocks confirming drafts without reviewer or source, and preserves full history when superseded", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-decisions-secret-0123456789ab",
    });
    const app = buildApp(config, { db, sessionSecret: "test-decisions-secret-0123456789" });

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
      const reviewerToken = await login("reviewer@example.com");
      const viewerToken = await login("viewer@example.com");
      const otherToken = await login("other@example.com");

      // 1. Create a draft decision with NO sources initially.
      const draftRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/decisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          decisionKey: "sync-transport",
          title: "GitHub sync transport",
          decision: "Use scheduled polling every 5 minutes",
          rationale: "Simpler initial setup before webhook signing is ready",
          alternatives: ["GitHub App webhooks", "Manual refresh"],
          sourceLocators: [],
        },
      });
      expect(draftRes.statusCode).toBe(201);
      const { decision: draft } = draftRes.json() as { decision: DecisionRecord };
      expect(draft.status).toBe("draft");
      expect(draft.revisionNumber).toBe(1);
      expect(draft.reviewerId).toBeNull();

      // 2. Draft without reviewer cannot be confirmed (400).
      const noReviewerRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${draft.id}/confirm`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/1"],
        },
      });
      expect(noReviewerRes.statusCode).toBe(400);

      // 3. Draft without any source cannot be confirmed (400).
      const noSourceRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${draft.id}/confirm`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          reviewerId: "user-reviewer",
        },
      });
      expect(noSourceRes.statusCode).toBe(400);

      // 4. Cannot confirm in the name of someone other than the signed-in user (400).
      const foreignReviewerRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${draft.id}/confirm`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          reviewerId: "user-other",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/1"],
        },
      });
      expect(foreignReviewerRes.statusCode).toBe(400);

      // 5. Draft cannot be superseded before being confirmed (409).
      const prematureSupersede = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${draft.id}/supersede`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          title: "GitHub sync transport",
          decision: "Use signed webhooks",
          rationale: "Lower latency",
          alternatives: ["Polling"],
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
          reviewerId: "user-reviewer",
        },
      });
      expect(prematureSupersede.statusCode).toBe(409);

      // 6. Confirm draft with valid in-project reviewer and source locator.
      const confirmRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${draft.id}/confirm`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          reviewerId: "user-reviewer",
          effectiveAt: "2026-10-01T09:00:00.000Z",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/1"],
        },
      });
      expect(confirmRes.statusCode).toBe(200);
      const { decision: rev1Confirmed } = confirmRes.json() as { decision: DecisionRecord };
      expect(rev1Confirmed.status).toBe("confirmed");
      expect(rev1Confirmed.reviewerId).toBe("user-reviewer");
      expect(rev1Confirmed.sourceLocators).toEqual([
        "kyron://projects/proj-alpha/documents/doc-1/revisions/1",
      ]);

      // Confirming again returns 409.
      const reconfirmRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${draft.id}/confirm`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          reviewerId: "user-reviewer",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/1"],
        },
      });
      expect(reconfirmRes.statusCode).toBe(409);

      // 7. Supersede rev 1 with rev 2; rev 1 must retain its reviewer, rationale, alternatives, and sources.
      const supersedeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${rev1Confirmed.id}/supersede`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "GitHub sync transport",
          decision: "Use signed GitHub App webhooks with polling fallback",
          rationale: "Polling added 5-minute staleness during release windows",
          alternatives: ["Polling every 1 minute", "Webhooks only without fallback"],
          sourceLocators: [
            "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
            "https://github.com/Slow-Inc/atlas-auth/pull/42",
          ],
          reviewerId: "user-lead",
          effectiveAt: "2026-11-15T10:30:00.000Z",
        },
      });
      expect(supersedeRes.statusCode).toBe(201);
      const { previous, current } = supersedeRes.json() as {
        previous: DecisionRecord;
        current: DecisionRecord;
      };

      expect(current.revisionNumber).toBe(2);
      expect(current.status).toBe("confirmed");
      expect(current.reviewerId).toBe("user-lead");
      expect(current.decision).toContain("signed GitHub App webhooks");
      expect(current.sourceLocators).toHaveLength(2);

      expect(previous.id).toBe(rev1Confirmed.id);
      expect(previous.revisionNumber).toBe(1);
      expect(previous.status).toBe("superseded");
      expect(previous.supersededById).toBe(current.id);
      expect(previous.supersededAt).toBe(current.effectiveAt);
      // Historical evidence preserved intact
      expect(previous.reviewerId).toBe("user-reviewer");
      expect(previous.rationale).toBe("Simpler initial setup before webhook signing is ready");
      expect(previous.alternatives).toEqual(["GitHub App webhooks", "Manual refresh"]);
      expect(previous.sourceLocators).toEqual([
        "kyron://projects/proj-alpha/documents/doc-1/revisions/1",
      ]);

      // 8. Viewer can read full decision history, cannot create/confirm/supersede (403).
      const viewerListRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/decisions?decisionKey=sync-transport",
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerListRes.statusCode).toBe(200);
      const { decisions } = viewerListRes.json() as { decisions: DecisionRecord[] };
      expect(decisions.map((d) => [d.revisionNumber, d.status])).toEqual([
        [1, "superseded"],
        [2, "confirmed"],
      ]);

      const viewerCreateRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/decisions",
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: {
          decisionKey: "viewer-attempt",
          title: "Unauthorized",
          decision: "No",
          rationale: "No",
        },
      });
      expect(viewerCreateRes.statusCode).toBe(403);

      // 8b. Creating a second draft for an already-confirmed key cannot be confirmed directly (409).
      const secondDraftRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/decisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          decisionKey: "sync-transport",
          title: "Duplicate draft",
          decision: "Try to bypass supersede",
          rationale: "Should fail with 409",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
        },
      });
      expect(secondDraftRes.statusCode).toBe(201);
      const { decision: secondDraft } = secondDraftRes.json() as { decision: DecisionRecord };

      const duplicateConfirmRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${secondDraft.id}/confirm`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: { reviewerId: "user-lead" },
      });
      expect(duplicateConfirmRes.statusCode).toBe(409);

      // 8c. Viewer and cross-project user cannot confirm or supersede decisions (403) and state stays unchanged.
      const viewerConfirmRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${secondDraft.id}/confirm`,
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { reviewerId: "user-lead" },
      });
      expect(viewerConfirmRes.statusCode).toBe(403);

      const crossConfirmRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${secondDraft.id}/confirm`,
        headers: { authorization: `Bearer ${otherToken}` },
        payload: { reviewerId: "user-lead" },
      });
      expect(crossConfirmRes.statusCode).toBe(403);

      const viewerSupersedeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${current.id}/supersede`,
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: {
          title: "Unauthorized supersede",
          decision: "Should fail",
          rationale: "Viewer cannot supersede",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
          reviewerId: "user-lead",
        },
      });
      expect(viewerSupersedeRes.statusCode).toBe(403);

      const crossSupersedeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${current.id}/supersede`,
        headers: { authorization: `Bearer ${otherToken}` },
        payload: {
          title: "Cross-project supersede",
          decision: "Should fail",
          rationale: "Non-member cannot supersede",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
          reviewerId: "user-lead",
        },
      });
      expect(crossSupersedeRes.statusCode).toBe(403);

      // 8d. Repeated query parameters are rejected cleanly with 400 (never 500),
      // includeDrafts=false omits draft revisions, and supersede rejects a reviewer
      // who is not the signed-in user or a backdated effectiveAt (400).
      const repeatedKeyRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/decisions?decisionKey=a&decisionKey=b",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(repeatedKeyRes.statusCode).toBe(400);

      const noDraftsRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/decisions?decisionKey=sync-transport&includeDrafts=false",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(noDraftsRes.statusCode).toBe(200);
      const { decisions: noDraftDecisions } = noDraftsRes.json() as {
        decisions: DecisionRecord[];
      };
      expect(noDraftDecisions.every((d) => d.status !== "draft")).toBe(true);
      expect(noDraftDecisions).toHaveLength(2);

      const foreignSupersedeReviewerRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${current.id}/supersede`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "Invalid reviewer supersede",
          decision: "Should fail",
          rationale: "Reviewer is not the signed-in user",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
          reviewerId: "user-other",
        },
      });
      expect(foreignSupersedeReviewerRes.statusCode).toBe(400);

      const backdatedSupersedeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/decisions/${current.id}/supersede`,
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "Backdated supersede",
          decision: "Should fail",
          rationale: "Earlier than existing effectiveAt",
          sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
          reviewerId: "user-lead",
          effectiveAt: "2026-09-01T00:00:00+07:00",
        },
      });
      expect(backdatedSupersedeRes.statusCode).toBe(400);

      // 8e. DB immutability trigger blocks editing immutable fields on confirmed/superseded decisions.
      await expect(
        db.query("UPDATE decisions SET title = 'Tampered' WHERE id = $1", [current.id]),
      ).rejects.toThrow(/immutable/i);

      // 9. Cross-project user cannot list decisions in proj-alpha (403).
      const crossListRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/decisions",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossListRes.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
