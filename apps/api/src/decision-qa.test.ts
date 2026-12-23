import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import {
  applyMigrations,
  confirmDecisionDraft,
  createDecisionDraft,
  type DecisionTimelineResult,
  supersedeDecision,
  uploadDocumentRevision,
} from "@kyron/database";
import { KyronMcpGateway } from "@kyron/mcp-tools";
import { GrantStore, type OpenCodeSessionTransport } from "@kyron/opencode-client";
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
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-reviewer', 'maintainer'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);

  const doc1 = await uploadDocumentRevision(db, "user-lead", "proj-alpha", {
    title: "Sync Architecture",
    filename: "sync-v1.md",
    mimeType: "text/markdown",
    content: "October plan: scheduled 5-minute polling for GitHub sync.",
  });
  const doc2 = await uploadDocumentRevision(db, "user-lead", "proj-alpha", {
    documentId: doc1.documentId,
    title: "Sync Architecture",
    filename: "sync-v2.md",
    mimeType: "text/markdown",
    content: "November change: switched to signed GitHub webhooks to eliminate 5-minute lag.",
  });

  // Confirmed rev 1 (Oct 1) -> Superseded by rev 2 (Nov 15) in proj-alpha
  const draft1 = await createDecisionDraft(db, "user-lead", "proj-alpha", {
    decisionKey: "sync-transport",
    title: "GitHub sync transport",
    decision: "Use scheduled polling every 5 minutes",
    rationale: "Simpler initial rollout before webhook signing was ready",
    alternatives: ["GitHub App webhooks"],
    sourceLocators: [doc1.sourceLocator],
  });
  const confirmed1 = await confirmDecisionDraft(db, "user-reviewer", "proj-alpha", draft1.id, {
    reviewerId: "user-reviewer",
    effectiveAt: "2026-10-01T09:00:00.000Z",
  });
  await supersedeDecision(db, "user-lead", "proj-alpha", confirmed1.id, {
    title: "GitHub sync transport",
    decision: "Use signed GitHub App webhooks with polling fallback",
    rationale: "5-minute polling lag delayed release readiness checks",
    alternatives: ["1-minute polling"],
    sourceLocators: [doc2.sourceLocator],
    reviewerId: "user-lead",
    effectiveAt: "2026-11-15T10:30:00.000Z",
  });

  // Draft-only decision in proj-alpha (MUST NOT be cited or leaked)
  await createDecisionDraft(db, "user-lead", "proj-alpha", {
    decisionKey: "draft-only-retention",
    title: "Draft log retention",
    decision: "Keep raw logs for 7 days",
    rationale: "Unreviewed draft idea",
    alternatives: [],
    sourceLocators: [],
  });

  // Confirmed decision in proj-beta (hidden from proj-alpha members)
  const betaDoc = await uploadDocumentRevision(db, "user-other", "proj-beta", {
    title: "Beacon Compliance",
    filename: "beacon.md",
    mimeType: "text/markdown",
    content: "Beacon compliance mandate.",
  });
  const betaDraft = await createDecisionDraft(db, "user-other", "proj-beta", {
    decisionKey: "beta-secret-policy",
    title: "Beacon encryption key rotation",
    decision: "Rotate HSM keys weekly",
    rationale: "Beacon compliance mandate",
    alternatives: [],
    sourceLocators: [betaDoc.sourceLocator],
  });
  await confirmDecisionDraft(db, "user-other", "proj-beta", betaDraft.id, {
    reviewerId: "user-other",
    effectiveAt: "2026-10-10T00:00:00.000Z",
  });

  return { db, doc1, doc2 };
}

function createKnowledgeAwareTransport(): OpenCodeSessionTransport {
  let seq = 0;
  return {
    async createSession() {
      seq += 1;
      return { id: `sess-p4-${seq}` };
    },
    async prompt({ text }) {
      const citationLines = text.split("\n").filter((line) => line.startsWith("[decision:"));
      if (citationLines.length === 0) {
        return { text: "UNKNOWN" };
      }
      const firstCitation = citationLines[0] ?? "";
      const idMatch = firstCitation.match(/^\[(decision:[^\]]+)\]/);
      const id = idMatch?.[1];
      if (!id) return { text: "UNKNOWN" };
      if (id === "decision:sync-transport:r1") {
        return {
          text: `At that time the team used 5-minute polling because webhook signing was not ready [${id}].`,
        };
      }
      if (id === "decision:sync-transport:r2") {
        return {
          text: `The team switched from 5-minute polling to signed GitHub App webhooks because polling lag delayed release checks [${id}].`,
        };
      }
      return { text: "UNKNOWN" };
    },
    async abortSession() {
      return true;
    },
    async deleteSession() {},
  };
}

describe("P4-04 (#45): Knowledge MCP time-scoped decision rationale & draft/hidden abstention", () => {
  it("cites the confirmed revision applicable at the requested time and abstains for draft-only or hidden sources", async () => {
    const { db, doc1, doc2 } = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-decision-qa-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-decision-qa-secret-0123456789",
      assistantTransport: createKnowledgeAwareTransport(),
    });

    try {
      // 1. Direct Knowledge MCP check: asOf in October cites ONLY rev 1; asOf in December cites rev 2.
      const grants = new GrantStore();
      const gateway = new KyronMcpGateway(db, grants);
      const grant = grants.issue({
        tenantId: "ws-1",
        projectId: "proj-alpha",
        actorUserId: "user-lead",
        conversationId: "mcp-test",
        policyVersion: 1,
      });

      const octRes = await gateway.callTool(grant.token, "kyron_decisions_get_history", {
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        asOf: "2026-10-15T00:00:00.000Z",
      });
      expect(octRes.ok).toBe(true);
      if (octRes.ok) {
        const timeline = octRes.data as DecisionTimelineResult;
        expect(timeline.applicable).toHaveLength(1);
        expect(timeline.applicable[0]?.revisionNumber).toBe(1);
        expect(octRes.citations).toHaveLength(1);
        expect(octRes.citations[0]?.id).toBe("decision:sync-transport:r1");
        expect(octRes.citations[0]?.url).toBe(doc1.sourceLocator);
      }

      const decRes = await gateway.callTool(grant.token, "kyron_decisions_get_history", {
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        asOf: "2026-12-01T00:00:00.000Z",
      });
      expect(decRes.ok).toBe(true);
      if (decRes.ok) {
        const timeline = decRes.data as DecisionTimelineResult;
        expect(timeline.applicable).toHaveLength(1);
        expect(timeline.applicable[0]?.revisionNumber).toBe(2);
        expect(timeline.history.map((d) => d.revisionNumber)).toEqual([1, 2]);
        expect(decRes.citations[0]?.id).toBe("decision:sync-transport:r2");
        expect(decRes.citations[0]?.url).toBe(doc2.sourceLocator);
      }

      // Draft-only decision returns zero applicable revisions and zero citations.
      const draftRes = await gateway.callTool(grant.token, "kyron_decisions_get_history", {
        projectId: "proj-alpha",
        decisionKey: "draft-only-retention",
      });
      expect(draftRes.ok).toBe(true);
      if (draftRes.ok) {
        const timeline = draftRes.data as DecisionTimelineResult;
        expect(timeline.applicable).toHaveLength(0);
        expect(draftRes.citations).toHaveLength(0);
      }

      // Cross-project Knowledge MCP request is denied by grant scope.
      const crossRes = await gateway.callTool(grant.token, "kyron_decisions_get_history", {
        projectId: "proj-beta",
        decisionKey: "beta-secret-policy",
      });
      expect(crossRes.ok).toBe(false);
      if (!crossRes.ok) {
        expect(crossRes.code).toBe("forbidden_scope");
      }

      // 2. End-to-end askKyron API: login and ask with asOf timestamps + draft/hidden abstention.
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const { token } = loginRes.json() as { token: string };

      const askOct = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          question: "What sync transport decision applied in October?",
          decisionKey: "sync-transport",
          asOf: "2026-10-15T00:00:00.000Z",
        },
      });
      expect(askOct.statusCode).toBe(200);
      const octAnswer = askOct.json() as {
        status: string;
        observedAt: string;
        citations: Array<{ id: string; url: string; observedAt: string }>;
      };
      expect(octAnswer.status).toBe("answered");
      expect(octAnswer.citations[0]?.id).toBe("decision:sync-transport:r1");
      expect(octAnswer.citations[0]?.url).toBe(doc1.sourceLocator);
      // Answer observedAt reflects observation time, NOT the historical decision effectiveAt.
      expect(octAnswer.observedAt).not.toBe("2026-10-01T09:00:00.000Z");
      expect(octAnswer.citations[0]?.observedAt).toBe("2026-10-01T09:00:00.000Z");
      // Time-scoped October query must never include future rev 2 citations.
      expect(octAnswer.citations.some((c) => c.url.includes(doc2.sourceLocator))).toBe(false);

      // Offset ISO-8601 asOf (e.g. +07:00) is accepted and normalized consistently across API & gateway.
      const askOffset = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          question: "What sync transport decision applied in October?",
          decisionKey: "sync-transport",
          asOf: "2026-10-15T09:00:00+07:00",
        },
      });
      expect(askOffset.statusCode).toBe(200);
      const offsetAnswer = askOffset.json() as {
        status: string;
        citations: Array<{ id: string }>;
      };
      expect(offsetAnswer.status).toBe("answered");
      expect(offsetAnswer.citations[0]?.id).toBe("decision:sync-transport:r1");

      // Boundary checks: exact effectiveAt timestamp includes r1; before first effectiveAt returns 0.
      const exactBoundary = await gateway.callTool(grant.token, "kyron_decisions_get_history", {
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        asOf: "2026-10-01T09:00:00.000Z",
      });
      expect(exactBoundary.ok).toBe(true);
      if (exactBoundary.ok) {
        const timeline = exactBoundary.data as DecisionTimelineResult;
        expect(timeline.applicable.map((d) => d.revisionNumber)).toEqual([1]);
      }

      const beforeFirst = await gateway.callTool(grant.token, "kyron_decisions_get_history", {
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        asOf: "2026-09-01T00:00:00.000Z",
      });
      expect(beforeFirst.ok).toBe(true);
      if (beforeFirst.ok) {
        const timeline = beforeFirst.data as DecisionTimelineResult;
        expect(timeline.applicable).toHaveLength(0);
      }

      // Malformed asOf is rejected with 400 instead of silently dropping decision evidence.
      const askBadAsOf = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          question: "What sync transport decision applied?",
          decisionKey: "sync-transport",
          asOf: "not-a-timestamp",
        },
      });
      expect(askBadAsOf.statusCode).toBe(400);

      const askDec = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          question: "Why did sync transport change?",
          decisionKey: "sync-transport",
          asOf: "2026-12-01T00:00:00.000Z",
        },
      });
      expect(askDec.statusCode).toBe(200);
      const decAnswer = askDec.json() as {
        status: string;
        citations: Array<{ id: string; url: string }>;
      };
      expect(decAnswer.status).toBe("answered");
      expect(decAnswer.citations[0]?.id).toBe("decision:sync-transport:r2");
      expect(decAnswer.citations[0]?.url).toBe(doc2.sourceLocator);

      // Asking about a draft-only decision abstains with UNKNOWN and zero citations.
      const askDraft = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          question: "What is our log retention policy?",
          decisionKey: "draft-only-retention",
        },
      });
      expect(askDraft.statusCode).toBe(200);
      const draftAnswer = askDraft.json() as { status: string; citations: unknown[] };
      expect(draftAnswer.status).toBe("unknown");
      expect(draftAnswer.citations).toHaveLength(0);

      // Asking about a hidden cross-project decision abstains with UNKNOWN and zero citations.
      const askHidden = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          question: "What is Beacon encryption key rotation policy?",
          decisionKey: "beta-secret-policy",
        },
      });
      expect(askHidden.statusCode).toBe(200);
      const hiddenAnswer = askHidden.json() as { status: string; citations: unknown[] };
      expect(hiddenAnswer.status).toBe("unknown");
      expect(hiddenAnswer.citations).toHaveLength(0);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
