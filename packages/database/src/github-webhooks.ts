import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { GitHubActivityKind } from "@kyron/contracts";
import type { GitHubActivitySourceRecord } from "./github-sync.ts";
import type { SqlExecutor } from "./migrate.ts";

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
  await db.exec("BEGIN");
  try {
    const bindingRes = await db.query<{ workspace_id: string; project_id: string }>(
      `SELECT workspace_id, project_id
       FROM github_repo_bindings
       WHERE installation_id = $1 AND repository_id = $2 AND status = 'active'`,
      [input.installationId, input.repositoryId],
    );
    const binding = bindingRes.rows[0];
    if (!binding) {
      await db.exec("COMMIT");
      return { status: "ignored_unbound" };
    }

    const deliveryRes = await db.query<{ delivery_id: string }>(
      `INSERT INTO github_webhook_deliveries
         (delivery_id, workspace_id, project_id, installation_id, repository_id, event_name)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (delivery_id) DO NOTHING
       RETURNING delivery_id`,
      [
        input.deliveryId,
        binding.workspace_id,
        binding.project_id,
        input.installationId,
        input.repositoryId,
        input.eventName,
      ],
    );
    if (deliveryRes.rows.length === 0) {
      await db.exec("COMMIT");
      return { status: "duplicate" };
    }

    // Monotonic source_updated_at guard: late or reordered events cannot regress state.
    const upsertRes = await db.query<{ id: string }>(
      `INSERT INTO github_activity_items
         (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author, url, source_updated_at, synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz, now())
       ON CONFLICT (project_id, repository_id, kind, external_id) DO UPDATE
         SET number = EXCLUDED.number,
             title = EXCLUDED.title,
             state = EXCLUDED.state,
             author = EXCLUDED.author,
             url = EXCLUDED.url,
             source_updated_at = EXCLUDED.source_updated_at,
             synced_at = now()
         WHERE EXCLUDED.source_updated_at >= github_activity_items.source_updated_at
       RETURNING id`,
      [
        `gha-${randomUUID()}`,
        binding.workspace_id,
        binding.project_id,
        input.repositoryId,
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

    await db.exec("COMMIT");
    return { status: upsertRes.rows.length > 0 ? "applied" : "ignored_stale" };
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
