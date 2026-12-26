import type { DecisionRecord, DocumentRevision, GitHubActivityItem } from "@kyron/contracts";
import { describe, expect, it } from "vitest";
import {
  buildConfirmDecisionPayload,
  buildEvidenceTraceChains,
  resolveEvidenceNode,
} from "./evidence-graph";

describe("P4-05 (#46): buildEvidenceTraceChains", () => {
  it("orders decision revisions chronologically and resolves document and GitHub evidence nodes", () => {
    const docs: DocumentRevision[] = [
      {
        id: "rev-1",
        documentId: "doc-1",
        projectId: "proj-alpha",
        title: "Sync Architecture",
        revisionNumber: 1,
        filename: "sync-v1.md",
        mimeType: "text/markdown",
        sizeBytes: 42,
        sha256: "a".repeat(64),
        sourceLocator: "kyron://projects/proj-alpha/documents/doc-1/revisions/1",
        content: "v1",
        status: "active",
        uploadedBy: "user-lead",
        createdAt: "2026-10-01T08:00:00.000Z",
      },
      {
        id: "rev-2",
        documentId: "doc-1",
        projectId: "proj-alpha",
        title: "Sync Architecture",
        revisionNumber: 2,
        filename: "sync-v2.md",
        mimeType: "text/markdown",
        sizeBytes: 58,
        sha256: "b".repeat(64),
        sourceLocator: "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
        content: "v2",
        status: "active",
        uploadedBy: "user-lead",
        createdAt: "2026-11-15T09:00:00.000Z",
      },
    ];

    const github: GitHubActivityItem[] = [
      {
        id: "gha-1",
        projectId: "proj-alpha",
        repositoryId: "repo-1",
        kind: "pr",
        externalId: "pr-101",
        number: 101,
        title: "Add PostgreSQL RLS policies",
        state: "merged",
        author: "mina",
        url: "https://github.com/Slow-Inc/Kyron/pull/101",
        sourceUpdatedAt: "2026-11-15T10:00:00.000Z",
        syncedAt: "2026-11-15T10:05:00.000Z",
      },
    ];

    const decisions: DecisionRecord[] = [
      {
        id: "dec-2",
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        revisionNumber: 2,
        title: "GitHub sync transport",
        decision: "Signed webhooks",
        rationale: "Lower lag",
        alternatives: ["1-min polling"],
        sourceLocators: [
          "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
          "https://github.com/Slow-Inc/Kyron/pull/101",
        ],
        status: "confirmed",
        reviewerId: "user-lead",
        effectiveAt: "2026-11-15T10:30:00.000Z",
        supersededById: null,
        supersededAt: null,
        createdBy: "user-lead",
        createdAt: "2026-11-15T10:30:00.000Z",
      },
      {
        id: "dec-1",
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        revisionNumber: 1,
        title: "GitHub sync transport",
        decision: "5-min polling",
        rationale: "Initial setup",
        alternatives: [],
        sourceLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/1"],
        status: "superseded",
        reviewerId: "user-dev",
        effectiveAt: "2026-10-01T09:00:00.000Z",
        supersededById: "dec-2",
        supersededAt: "2026-11-15T10:30:00.000Z",
        createdBy: "user-lead",
        createdAt: "2026-10-01T09:00:00.000Z",
      },
    ];

    const chains = buildEvidenceTraceChains(decisions, docs, github);
    expect(chains).toHaveLength(1);
    const chain = chains[0];
    expect(chain?.currentStatus).toBe("confirmed");
    expect(chain?.steps.map((s) => s.decision.revisionNumber)).toEqual([1, 2]);
    expect(chain?.steps[1]?.evidenceNodes).toEqual([
      {
        locator: "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
        kind: "document",
        label: "Sync Architecture (rev 2 · sync-v2.md)",
        href: null,
        revisionId: "rev-2",
      },
      {
        locator: "https://github.com/Slow-Inc/Kyron/pull/101",
        kind: "github",
        label: "PR #101 Add PostgreSQL RLS policies (merged)",
        href: "https://github.com/Slow-Inc/Kyron/pull/101",
      },
    ]);
  });

  it("marks missing or revoked document locators as unavailable and builds confirm payload with session user id", () => {
    const missing = resolveEvidenceNode(
      "kyron://projects/proj-alpha/documents/doc-99/revisions/1",
      [],
      [],
      "proj-alpha",
    );
    expect(missing).toEqual({
      locator: "kyron://projects/proj-alpha/documents/doc-99/revisions/1",
      kind: "document",
      label: "kyron://projects/proj-alpha/documents/doc-99/revisions/1 (unavailable or revoked)",
      href: null,
      unavailable: true,
    });

    expect(buildConfirmDecisionPayload("user-dev", [])).toEqual({ reviewerId: "user-dev" });
    expect(buildConfirmDecisionPayload("user-dev", ["feature:feat-1"])).toEqual({
      reviewerId: "user-dev",
      sourceLocators: ["feature:feat-1"],
    });
    expect(
      buildConfirmDecisionPayload(
        "user-dev",
        ["feature:feat-1"],
        " kyron://projects/proj-alpha/documents/doc-1/revisions/2 ",
      ),
    ).toEqual({
      reviewerId: "user-dev",
      sourceLocators: ["feature:feat-1", "kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
    });
    expect(buildConfirmDecisionPayload("user-dev", ["a", "b"], "a").sourceLocators).toEqual([
      "a",
      "b",
    ]);
  });

  it("does not call features, decisions or other projects' documents revoked", () => {
    for (const locator of [
      "kyron://projects/proj-alpha/features/feat-1",
      "kyron://projects/proj-alpha/decisions/dec-1",
      "kyron://projects/proj-beta/documents/doc-1/revisions/1",
    ]) {
      expect(resolveEvidenceNode(locator, [], [], "proj-alpha")).toEqual({
        locator,
        kind: "reference",
        label: locator,
        href: null,
      });
    }
  });

  it("prefers confirmed revision for chain status and title even when a higher-numbered draft exists", () => {
    const decisions: DecisionRecord[] = [
      {
        id: "dec-1",
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        revisionNumber: 1,
        title: "Confirmed Sync Transport",
        decision: "Signed webhooks",
        rationale: "Lower lag",
        alternatives: [],
        sourceLocators: ["https://github.com/Slow-Inc/Kyron/pull/101"],
        status: "confirmed",
        reviewerId: "user-lead",
        effectiveAt: "2026-11-15T10:30:00.000Z",
        supersededById: null,
        supersededAt: null,
        createdBy: "user-lead",
        createdAt: "2026-11-15T10:30:00.000Z",
      },
      {
        id: "dec-2",
        projectId: "proj-alpha",
        decisionKey: "sync-transport",
        revisionNumber: 2,
        title: "Unconfirmed Draft Proposal",
        decision: "Experimental queue",
        rationale: "Draft only",
        alternatives: [],
        sourceLocators: [],
        status: "draft",
        reviewerId: null,
        effectiveAt: null,
        supersededById: null,
        supersededAt: null,
        createdBy: "user-lead",
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    ];

    const chains = buildEvidenceTraceChains(decisions, [], []);
    expect(chains).toHaveLength(1);
    expect(chains[0]?.currentStatus).toBe("confirmed");
    expect(chains[0]?.title).toBe("Confirmed Sync Transport");
    expect(chains[0]?.steps.map((s) => s.decision.status)).toEqual(["confirmed", "draft"]);
  });
});
