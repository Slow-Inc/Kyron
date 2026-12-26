import {
  type FeatureProgressProjection,
  type FeatureStatus,
  type GitHubSyncStatus,
  type ProgressScope,
  type ProgressUncertainty,
  type ProjectProgressProjection,
  ProjectProgressProjectionSchema,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

export interface ProgressFeatureInput {
  id: string;
  title: string;
  status: FeatureStatus;
  ownerId: string | null;
}

export interface ProgressTaskInput {
  id: string;
  featureId: string;
  parentTaskId: string | null;
  status: string;
}

export function calculateFeatureProgress(
  feature: ProgressFeatureInput,
  tasks: readonly ProgressTaskInput[],
  options: { scope: ProgressScope; isStale: boolean; hasSync: boolean },
): FeatureProgressProjection {
  const featureTasks = tasks.filter((task) => task.featureId === feature.id);
  const includedTasks =
    options.scope === "top_level_only"
      ? featureTasks.filter((task) => task.parentTaskId === null)
      : featureTasks;
  const excludedSubtaskCount = featureTasks.length - includedTasks.length;

  const completedTasks = includedTasks.filter((task) => task.status === "done");
  const totalTasks = includedTasks.length;
  const progressPercent =
    totalTasks === 0 ? null : Math.round((completedTasks.length / totalTasks) * 100);

  const uncertainties: ProgressUncertainty[] = [];
  if (totalTasks === 0) uncertainties.push("zero_denominator");
  if (options.isStale) uncertainties.push("stale_sync");
  else if (!options.hasSync) uncertainties.push("no_sync_yet");

  return {
    featureId: feature.id,
    title: feature.title,
    status: feature.status,
    ownerId: feature.ownerId,
    completedTasks: completedTasks.length,
    totalTasks,
    progressPercent,
    uncertainties,
    inputs: {
      taskIds: includedTasks.map((task) => task.id),
      completedTaskIds: completedTasks.map((task) => task.id),
      excludedSubtaskCount,
    },
  };
}

export async function getProjectProgressProjection(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  options: { scope?: ProgressScope } = {},
): Promise<ProjectProgressProjection> {
  const scope: ProgressScope = options.scope ?? "all_tasks";

  return withUserContext(db, userId, async (tx) => {
    const projectCheck = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projectCheck.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const featuresRes = await tx.query<{
      id: string;
      title: string;
      status: FeatureStatus;
      owner_id: string | null;
    }>(
      `SELECT id, title, status, owner_id
       FROM features
       WHERE project_id = $1
       ORDER BY created_at, id`,
      [projectId],
    );

    const tasksRes = await tx.query<{
      id: string;
      feature_id: string;
      parent_task_id: string | null;
      status: string;
    }>(
      `SELECT id, feature_id, parent_task_id, status
       FROM tasks
       WHERE project_id = $1
       ORDER BY created_at, id`,
      [projectId],
    );

    const cursorsRes = await tx.query<{
      status: GitHubSyncStatus;
      last_synced_at: Date | string | null;
    }>(
      `SELECT c.status, c.last_synced_at
       FROM github_sync_cursors c
       JOIN github_repo_bindings b
         ON b.project_id = c.project_id AND b.repository_id = c.repository_id
       WHERE c.project_id = $1 AND b.status = 'active'`,
      [projectId],
    );

    const hasSync = cursorsRes.rows.length > 0;
    const isStale = cursorsRes.rows.some((row) => row.status !== "fresh");
    const syncStatus: GitHubSyncStatus = !hasSync
      ? "idle"
      : cursorsRes.rows.some((row) => row.status === "stale")
        ? "stale"
        : cursorsRes.rows.some((row) => row.status === "syncing")
          ? "syncing"
          : cursorsRes.rows.some((row) => row.status === "idle")
            ? "idle"
            : "fresh";
    const syncedDates = cursorsRes.rows
      .map((row) =>
        row.last_synced_at instanceof Date
          ? row.last_synced_at.toISOString()
          : row.last_synced_at
            ? String(row.last_synced_at)
            : null,
      )
      .filter((value): value is string => value !== null)
      .sort();
    // The oldest one, because everything together is only as fresh as that.
    const lastSyncedAt = syncedDates[0] ?? null;

    const tasks: ProgressTaskInput[] = tasksRes.rows.map((row) => ({
      id: row.id,
      featureId: row.feature_id,
      parentTaskId: row.parent_task_id,
      status: row.status,
    }));

    const features = featuresRes.rows.map((row) =>
      calculateFeatureProgress(
        { id: row.id, title: row.title, status: row.status, ownerId: row.owner_id },
        tasks,
        { scope, isStale, hasSync },
      ),
    );

    const totalTasks = features.reduce((sum, item) => sum + item.totalTasks, 0);
    const completedTasks = features.reduce((sum, item) => sum + item.completedTasks, 0);
    const progressPercent =
      totalTasks === 0 ? null : Math.round((completedTasks / totalTasks) * 100);

    const uncertainties: ProgressUncertainty[] = [];
    if (totalTasks === 0) uncertainties.push("zero_denominator");
    if (isStale) uncertainties.push("stale_sync");
    else if (!hasSync) uncertainties.push("no_sync_yet");

    return ProjectProgressProjectionSchema.parse({
      projectId,
      scope,
      completedTasks,
      totalTasks,
      progressPercent,
      uncertainties,
      freshness: {
        status: syncStatus,
        isStale,
        lastSyncedAt,
      },
      features,
    });
  });
}
