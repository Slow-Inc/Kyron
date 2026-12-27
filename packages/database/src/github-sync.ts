import { randomUUID } from "node:crypto";
import {
  type GitHubActivityItem,
  GitHubActivityItemSchema,
  type GitHubActivityKind,
  type GitHubRepoBinding,
  type GitHubSyncCursor,
  GitHubSyncCursorSchema,
  type GitHubSyncStatus,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { assertApprovedGitHubRepoAccess } from "./github-bindings.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { oldestSync } from "./project-helpers.ts";

export interface GitHubActivitySourceRecord {
  externalId: string;
  number: number | null;
  title: string;
  state: string;
  author: string;
  url: string;
  sourceUpdatedAt: string;
}

export interface GitHubSyncSource {
  fetchPage(
    binding: GitHubRepoBinding,
    kind: GitHubActivityKind,
    page: number,
  ): Promise<{ items: GitHubActivitySourceRecord[]; nextPage: number | null }>;
}

interface ActivityRow {
  id: string;
  project_id: string;
  repository_id: string;
  kind: string;
  external_id: string;
  number: number | null;
  title: string;
  state: string;
  author: string;
  url: string;
  source_updated_at: Date | string;
  synced_at: Date | string;
}

interface CursorRow {
  repository_id: string;
  kind: string;
  next_page: number;
  status: string;
  last_synced_at: Date | string | null;
  last_error: string | null;
}

const SYNC_KINDS: readonly GitHubActivityKind[] = ["pr", "issue", "commit"];

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapActivity(row: ActivityRow): GitHubActivityItem {
  return GitHubActivityItemSchema.parse({
    id: row.id,
    projectId: row.project_id,
    repositoryId: row.repository_id,
    kind: row.kind,
    externalId: row.external_id,
    number: row.number,
    title: row.title,
    state: row.state,
    author: row.author,
    url: row.url,
    sourceUpdatedAt: toIso(row.source_updated_at),
    syncedAt: toIso(row.synced_at),
  });
}

function mapCursor(row: CursorRow): GitHubSyncCursor {
  return GitHubSyncCursorSchema.parse({
    repositoryId: row.repository_id,
    kind: row.kind,
    nextPage: row.next_page,
    status: row.status,
    lastSyncedAt: row.last_synced_at ? toIso(row.last_synced_at) : null,
    lastError: row.last_error,
  });
}

export interface SyncRepositoryResult {
  repositoryId: string;
  status: "fresh" | "stale";
  syncedItems: number;
  cursors: GitHubSyncCursor[];
}

/** One statement for the whole page, because a hosted database is far away. Returns what changed. */
async function saveActivity(
  tx: SqlExecutor,
  items: GitHubActivitySourceRecord[],
  scope: [workspaceId: string, projectId: string, repositoryId: string, kind: GitHubActivityKind],
): Promise<number> {
  if (items.length === 0) return 0;
  const rows = items.map((item) => ({ id: `gha-${randomUUID()}`, ...item }));
  // One statement cannot change a row twice, so only the newest version of an item is kept.
  const saved = await tx.query<{ id: string }>(
    `INSERT INTO github_activity_items
       (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author, url, source_updated_at, synced_at)
     SELECT DISTINCT ON (item."externalId")
            item.id, $1, $2, $3, $4, item."externalId", item.number, item.title, item.state,
            item.author, item.url, item."sourceUpdatedAt", now()
     FROM jsonb_to_recordset($5::jsonb) AS item(
       id text, "externalId" text, number int, title text, state text, author text, url text,
       "sourceUpdatedAt" timestamptz)
     ORDER BY item."externalId", item."sourceUpdatedAt" DESC
     ON CONFLICT (project_id, repository_id, kind, external_id) DO UPDATE
       SET number = EXCLUDED.number,
           title = EXCLUDED.title,
           state = EXCLUDED.state,
           author = EXCLUDED.author,
           url = EXCLUDED.url,
           source_updated_at = EXCLUDED.source_updated_at,
           synced_at = now()
       WHERE EXCLUDED.source_updated_at > github_activity_items.source_updated_at
     RETURNING id`,
    [...scope, JSON.stringify(rows)],
  );
  return saved.rows.length;
}

export async function syncGitHubRepository(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  repositoryId: string,
  source: GitHubSyncSource,
): Promise<SyncRepositoryResult> {
  const binding = await assertApprovedGitHubRepoAccess(db, userId, projectId, repositoryId);

  const workspaceId = await withUserContext(db, userId, async (tx) => {
    const res = await tx.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM projects WHERE id = $1`,
      [projectId],
    );
    const project = res.rows[0];
    if (!project) throw new AccessDeniedError("Project not found or not accessible");
    return project.workspace_id;
  });

  let syncedItems = 0;
  let hasStale = false;

  const syncKind = async (kind: GitHubActivityKind) => {
    // Another sync of this repository may start meanwhile. Then its state counts, and this one only
    // saves items.
    const { startPage, claimId } = await withUserContext(db, userId, async (tx) => {
      const existing = await tx.query<{ next_page: number; status: string }>(
        `SELECT next_page, status
         FROM github_sync_cursors
         WHERE project_id = $1 AND repository_id = $2 AND kind = $3`,
        [projectId, repositoryId, kind],
      );
      const row = existing.rows[0];
      const pageToResume = row && row.status !== "fresh" ? row.next_page : 1;

      const claimed = await tx.query<{ claim_id: string }>(
        `INSERT INTO github_sync_cursors (project_id, workspace_id, repository_id, kind, next_page, status, last_error, updated_at, claim_id)
         VALUES ($1, $2, $3, $4, $5, 'syncing', NULL, now(), gen_random_uuid())
         ON CONFLICT (project_id, repository_id, kind) DO UPDATE
           SET next_page = EXCLUDED.next_page,
               status = 'syncing',
               last_error = NULL,
               updated_at = now(),
               claim_id = EXCLUDED.claim_id
         RETURNING claim_id`,
        [projectId, workspaceId, repositoryId, kind, pageToResume],
      );
      return { startPage: pageToResume, claimId: claimed.rows[0]?.claim_id };
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      if (/row-level security/i.test(message)) {
        throw new AccessDeniedError("Only project owners or maintainers can run GitHub sync");
      }
      throw error;
    });

    let currentPage: number | null = startPage;
    let isBackAtStart = false;
    while (currentPage !== null) {
      const pageNumber = currentPage;
      try {
        const { items, nextPage } = await source.fetchPage(binding, kind, pageNumber);
        let next = nextPage;
        if (startPage > 1) {
          // The list has moved since the interruption, so the pages before it are read again.
          if (!isBackAtStart && next === null) {
            isBackAtStart = true;
            next = 1;
          } else if (isBackAtStart && next !== null && next >= startPage) {
            next = null;
          }
        }
        const saved = await withUserContext(db, userId, async (tx) => {
          const changed = await saveActivity(tx, items, [
            workspaceId,
            projectId,
            repositoryId,
            kind,
          ]);

          if (next === null) {
            await tx.query(
              `UPDATE github_sync_cursors
               SET next_page = 1,
                   status = 'fresh',
                   last_synced_at = now(),
                   last_error = NULL,
                   updated_at = now()
               WHERE project_id = $1 AND repository_id = $2 AND kind = $3 AND claim_id = $4`,
              [projectId, repositoryId, kind, claimId],
            );
          } else {
            await tx.query(
              `UPDATE github_sync_cursors
               SET next_page = $5,
                   status = 'syncing',
                   updated_at = now()
               WHERE project_id = $1 AND repository_id = $2 AND kind = $3 AND claim_id = $4`,
              [projectId, repositoryId, kind, claimId, next],
            );
          }
          return changed;
        });
        syncedItems += saved;
        currentPage = next;
      } catch (error: unknown) {
        hasStale = true;
        const safeReason = error instanceof Error ? error.name || "SyncError" : "SyncError";
        await withUserContext(db, userId, async (tx) => {
          await tx.query(
            `UPDATE github_sync_cursors
             SET next_page = $5,
                 status = 'stale',
                 last_error = $6,
                 updated_at = now()
             WHERE project_id = $1 AND repository_id = $2 AND kind = $3 AND claim_id = $4`,
            [projectId, repositoryId, kind, claimId, pageNumber, safeReason],
          );
        });
        currentPage = null;
      }
    }
  };
  await Promise.all(SYNC_KINDS.map(syncKind));

  const cursors = await withUserContext(db, userId, async (tx) => {
    const res = await tx.query<CursorRow>(
      `SELECT repository_id, kind, next_page, status, last_synced_at, last_error
       FROM github_sync_cursors
       WHERE project_id = $1 AND repository_id = $2
       ORDER BY kind`,
      [projectId, repositoryId],
    );
    return res.rows.map(mapCursor);
  });

  return {
    repositoryId,
    status: hasStale ? "stale" : "fresh",
    syncedItems,
    cursors,
  };
}

export interface ListGitHubActivityResult {
  items: GitHubActivityItem[];
  page: number;
  pageSize: number;
  total: number;
  freshness: {
    status: GitHubSyncStatus;
    isStale: boolean;
    lastSyncedAt: string | null;
    cursors: GitHubSyncCursor[];
  };
}

export async function listGitHubActivity(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  options: {
    repositoryId?: string;
    kind?: GitHubActivityKind;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<ListGitHubActivityResult> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  return withUserContext(db, userId, async (tx) => {
    const projectCheck = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projectCheck.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const params: unknown[] = [projectId];
    const filters = ["a.project_id = $1", "b.status = 'active'"];
    if (options.repositoryId) {
      params.push(options.repositoryId);
      filters.push(`a.repository_id = $${params.length}`);
    }
    if (options.kind) {
      params.push(options.kind);
      filters.push(`a.kind = $${params.length}`);
    }
    const whereClause = filters.join(" AND ");

    const countRes = await tx.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM github_activity_items a
       JOIN github_repo_bindings b
         ON b.project_id = a.project_id AND b.repository_id = a.repository_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number.parseInt(countRes.rows[0]?.count ?? "0", 10);

    const itemParams = [...params, pageSize, offset];
    const itemsRes = await tx.query<ActivityRow>(
      `SELECT a.id, a.project_id, a.repository_id, a.kind, a.external_id, a.number,
              a.title, a.state, a.author, a.url, a.source_updated_at, a.synced_at
       FROM github_activity_items a
       JOIN github_repo_bindings b
         ON b.project_id = a.project_id AND b.repository_id = a.repository_id
       WHERE ${whereClause}
       ORDER BY a.source_updated_at DESC, a.external_id ASC
       LIMIT $${itemParams.length - 1} OFFSET $${itemParams.length}`,
      itemParams,
    );

    const cursorParams: unknown[] = [projectId];
    const cursorFilters = ["c.project_id = $1", "b.status = 'active'"];
    if (options.repositoryId) {
      cursorParams.push(options.repositoryId);
      cursorFilters.push(`c.repository_id = $${cursorParams.length}`);
    }
    const cursorRes = await tx.query<CursorRow>(
      `SELECT c.repository_id, c.kind, c.next_page, c.status, c.last_synced_at, c.last_error
       FROM github_sync_cursors c
       JOIN github_repo_bindings b
         ON b.project_id = c.project_id AND b.repository_id = c.repository_id
       WHERE ${cursorFilters.join(" AND ")}
       ORDER BY c.repository_id, c.kind`,
      cursorParams,
    );

    const cursors = cursorRes.rows.map(mapCursor);
    const isStale = cursors.some((cursor) => cursor.status !== "fresh");
    const status: GitHubSyncStatus =
      cursors.length === 0
        ? "idle"
        : cursors.some((cursor) => cursor.status === "stale")
          ? "stale"
          : cursors.some((cursor) => cursor.status === "syncing")
            ? "syncing"
            : cursors.some((cursor) => cursor.status === "idle")
              ? "idle"
              : "fresh";
    const lastSyncedAt = oldestSync(cursors.map((cursor) => cursor.lastSyncedAt));

    return {
      items: itemsRes.rows.map(mapActivity),
      page,
      pageSize,
      total,
      freshness: {
        status,
        isStale,
        lastSyncedAt,
        cursors,
      },
    };
  });
}
