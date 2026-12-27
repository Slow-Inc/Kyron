import {
  type GitHubSyncSource,
  type SyncRepositoryResult,
  syncGitHubRepository,
} from "./github-sync.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

/**
 * Refreshes the repository that has waited longest, as a manager of its project. Null when none is
 * due. A failure only affects this repository, which is due again after the interval.
 *
 * Unlike the other jobs this one has no lease. When a sync takes longer than the interval, another
 * worker can read the same repository beside it. That costs requests and nothing else: both save the
 * same items, an older version never replaces a newer one, and only the last one to start on a
 * kind of activity records how far that kind came.
 */
export async function syncDueRepository(
  db: SqlExecutor,
  source: GitHubSyncSource,
  intervalSeconds: number,
): Promise<SyncRepositoryResult | null> {
  const claimed = await withUserContext(db, null, (tx) =>
    tx.query<{ project_id: string; repository_id: string; manager_user_id: string }>(
      `SELECT project_id, repository_id, manager_user_id FROM kyron_claim_due_repository($1)`,
      [intervalSeconds],
    ),
  );
  const due = claimed.rows[0];
  if (!due) return null;
  return syncGitHubRepository(db, due.manager_user_id, due.project_id, due.repository_id, source);
}

export interface QueueStatus {
  queue: string;
  waiting: number;
  /** Those of the waiting jobs whose last try failed. */
  retrying: number;
  /** How long the oldest job has been due. */
  lagSeconds: number;
  failed: number;
}

/** Counts over every project, without anything that belongs to one. */
export async function readQueueStatus(db: SqlExecutor): Promise<QueueStatus[]> {
  const result = await withUserContext(db, null, (tx) =>
    tx.query<Omit<QueueStatus, "lagSeconds"> & { lag_seconds: number }>(
      `SELECT queue, waiting, retrying, lag_seconds, failed FROM kyron_background_job_status()`,
    ),
  );
  return result.rows.map((row) => ({
    queue: row.queue,
    waiting: row.waiting,
    retrying: row.retrying,
    lagSeconds: row.lag_seconds,
    failed: row.failed,
  }));
}
