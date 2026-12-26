import type { DecisionRecord, DocumentRevision, GitHubActivityItem } from "@kyron/contracts";

export interface EvidenceNode {
  locator: string;
  kind: "document" | "github" | "external" | "reference";
  label: string;
  href: string | null;
  revisionId?: string;
  unavailable?: boolean;
}

export interface DecisionTraceStep {
  decision: DecisionRecord;
  evidenceNodes: EvidenceNode[];
}

export interface DecisionTraceChain {
  decisionKey: string;
  title: string;
  currentStatus: DecisionRecord["status"];
  steps: DecisionTraceStep[];
}

export function resolveEvidenceNode(
  locator: string,
  documents: readonly DocumentRevision[],
  githubItems: readonly GitHubActivityItem[],
  projectId: string,
): EvidenceNode {
  const baseLocator = locator.split("#")[0] ?? locator;
  const matchedDoc = documents.find((doc) => doc.sourceLocator === baseLocator);
  if (matchedDoc) {
    return {
      locator,
      kind: "document",
      label: `${matchedDoc.title} (rev ${matchedDoc.revisionNumber} · ${matchedDoc.filename})`,
      href: null,
      revisionId: matchedDoc.id,
    };
  }

  const matchedGh = githubItems.find((item) => item.url === locator);
  if (matchedGh) {
    return {
      locator,
      kind: "github",
      label: `${matchedGh.kind.toUpperCase()} #${matchedGh.number} ${matchedGh.title} (${matchedGh.state})`,
      href: matchedGh.url,
    };
  }

  if (/^https?:\/\//i.test(locator)) {
    return {
      locator,
      kind: "external",
      label: locator,
      href: locator,
    };
  }

  // `documents` holds this project's active documents, so only those can be reported as missing.
  if (!locator.startsWith(`kyron://projects/${projectId}/documents/`)) {
    return { locator, kind: "reference", label: locator, href: null };
  }

  return {
    locator,
    kind: "document",
    label: `${locator} (unavailable or revoked)`,
    href: null,
    unavailable: true,
  };
}

export function buildEvidenceTraceChains(
  decisions: readonly DecisionRecord[],
  documents: readonly DocumentRevision[],
  githubItems: readonly GitHubActivityItem[],
): DecisionTraceChain[] {
  const grouped = new Map<string, DecisionRecord[]>();
  for (const record of decisions) {
    const bucket = grouped.get(record.decisionKey) ?? [];
    bucket.push(record);
    grouped.set(record.decisionKey, bucket);
  }

  const chains: DecisionTraceChain[] = [];
  for (const [decisionKey, records] of grouped.entries()) {
    const ordered = [...records].sort((a, b) => a.revisionNumber - b.revisionNumber);
    const activeConfirmed = [...ordered].reverse().find((r) => r.status === "confirmed");
    const latestNonDraft = [...ordered].reverse().find((r) => r.status !== "draft");
    const canonical = activeConfirmed ?? latestNonDraft ?? ordered[ordered.length - 1];
    if (!canonical) continue;
    chains.push({
      decisionKey,
      title: canonical.title,
      currentStatus: canonical.status,
      steps: ordered.map((decision) => ({
        decision,
        evidenceNodes: decision.sourceLocators.map((loc) =>
          resolveEvidenceNode(loc, documents, githubItems, decision.projectId),
        ),
      })),
    });
  }

  return chains.sort((a, b) => a.decisionKey.localeCompare(b.decisionKey));
}

/** The API replaces the draft's evidence with this list, so it has the old sources and the new. */
export function buildConfirmDecisionPayload(
  sessionUserId: string,
  current: readonly string[],
  added?: string,
): { reviewerId: string; sourceLocators?: string[] } {
  const locators = [...new Set([...current, added?.trim() ?? ""])].filter(Boolean);
  return {
    reviewerId: sessionUserId,
    ...(locators.length > 0 ? { sourceLocators: locators } : {}),
  };
}
