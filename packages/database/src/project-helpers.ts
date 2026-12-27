import { type DeleteItemQuery, type DeleteWorkItemQuery, STALE_ITEM } from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import type { SqlExecutor } from "./migrate.ts";

/** Everything together is only as fresh as the part that was synced longest ago. */
export function oldestSync(times: readonly (Date | string | null)[]): string | null {
  const synced = times.filter((time) => time !== null);
  return synced.map((time) => (time instanceof Date ? time.toISOString() : time)).sort()[0] ?? null;
}

export async function requireProjectWorkspace(tx: SqlExecutor, projectId: string): Promise<string> {
  const result = await tx.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM projects WHERE id = $1`,
    [projectId],
  );
  const project = result.rows[0];
  if (!project) throw new AccessDeniedError("Project not found or not accessible");
  return project.workspace_id;
}

export async function requireProjectEditor(tx: SqlExecutor, projectId: string): Promise<void> {
  const result = await tx.query<{ is_editor: boolean }>(
    `SELECT kyron_is_project_editor($1) AS is_editor`,
    [projectId],
  );
  if (!result.rows[0]?.is_editor) {
    throw new AccessDeniedError("Editor role required for this project");
  }
}

export async function requireProjectManager(tx: SqlExecutor, projectId: string): Promise<void> {
  const result = await tx.query<{ is_manager: boolean }>(
    `SELECT kyron_is_project_manager($1) AS is_manager`,
    [projectId],
  );
  if (!result.rows[0]?.is_manager) {
    throw new AccessDeniedError("Owner or maintainer role required for this project");
  }
}

export async function assertActiveProjectMember(
  tx: SqlExecutor,
  projectId: string,
  userId: string,
  roleLabel: string,
): Promise<void> {
  const trimmed = userId.trim();
  if (!trimmed) {
    throw new ValidationError(`${roleLabel} is required`);
  }
  const check = await tx.query<{ id: string }>(
    `SELECT id FROM project_memberships
     WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [projectId, trimmed],
  );
  if (check.rows.length === 0) {
    throw new ValidationError(`${roleLabel} must be an active member of this project`);
  }
}

/** Serializes one kind of change for a resource until the transaction ends. */
export async function lockAdvisory(
  tx: SqlExecutor,
  scope: "calendar" | "decisions" | "team" | "work",
  resourceId: string,
): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `kyron:${scope}:${resourceId}`,
  ]);
}

/**
 * Serializes one kind of change within a project until the transaction ends. Take it before
 * reading the state the change is based on, such as the owner count or the latest revision.
 * An advisory lock is used because `SELECT ... FOR UPDATE` also needs the table's UPDATE policy,
 * which silently hides rows from members who may read but not update them.
 */
export async function lockProject(
  tx: SqlExecutor,
  scope: "decisions" | "team" | "work",
  projectId: string,
): Promise<void> {
  await lockAdvisory(tx, scope, projectId);
}

/** Refuses a deletion that would take more than the reader was told, which undoes it. */
export function assertSeen(
  seen: DeleteItemQuery & Partial<DeleteWorkItemQuery>,
  version: number,
  tasks?: number,
): void {
  if (seen.version !== version || seen.tasks !== tasks) {
    throw new ConflictError(`${STALE_ITEM} item to delete`);
  }
}

/** Approvals are recorded only in the name of the person making the request. */
export function assertReviewerIsActor(actorUserId: string, reviewerId: string): void {
  if (reviewerId.trim() !== actorUserId) {
    throw new ValidationError("Reviewer must be the signed-in user");
  }
}

export async function assertActiveProjectOwner(
  tx: SqlExecutor,
  projectId: string,
  ownerId: string | null | undefined,
): Promise<void> {
  if (!ownerId) return;
  await assertActiveProjectMember(tx, projectId, ownerId, "Owner");
}
