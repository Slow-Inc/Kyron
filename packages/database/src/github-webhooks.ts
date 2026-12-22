import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { GitHubActivityKind } from "@kyron/contracts";
import type { GitHubActivitySourceRecord } from "./github-sync.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

export function verifyGitHubWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  if (!signatureHeader.startsWith("sha256=")) return false;

  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signatureHeader, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

export interface ReconcileGitHubWebhookInput {
  deliveryId: string;
  eventName: string;
  installationId: string;
  repositoryId: string;
  kind: GitHubActivityKind;
  item: GitHubActivitySourceRecord;
}

export type ReconcileGitHubWebhookStatus =
  "applied" | "duplicate" | "ignored_stale" | "ignored_unbound";

export async function reconcileGitHubWebhook(
  db: SqlExecutor,
  input: ReconcileGitHubWebhookInput,
): Promise<{ status: ReconcileGitHubWebhookStatus }> {
  return withUserContext(db, null, async (tx) => {
    const bindingRes = await tx.query<{ workspace_id: string; project_id: string }>(
      `SELECT workspace_id, project_id
       FROM kyron_list_active_github_bindings($1, $2)`,
      [input.installationId, input.repositoryId],
    );
    if (bindingRes.rows.length === 0) {
      return { status: "ignored_unbound" };
    }

    let appliedCount = 0;
    let staleCount = 0;

    for (const binding of bindingRes.rows) {
      const outcomeRes = await tx.query<{ status: string }>(
        `SELECT kyron_reconcile_github_webhook_for_project(
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::timestamptz
         ) AS status`,
        [
          input.deliveryId,
          binding.workspace_id,
          binding.project_id,
          input.installationId,
          input.repositoryId,
          input.eventName,
          `gha-${randomUUID()}`,
          input.kind,
          input.item.externalId,
          input.item.number,
          input.item.title,
          input.item.state,
          input.item.author,
          input.item.url,
          input.item.sourceUpdatedAt,
        ],
      );
      const outcome = outcomeRes.rows[0]?.status;
      if (outcome === "applied") appliedCount += 1;
      else if (outcome === "ignored_stale") staleCount += 1;
    }

    if (appliedCount > 0) return { status: "applied" };
    if (staleCount > 0) return { status: "ignored_stale" };
    return { status: "duplicate" };
  });
}
