import { randomUUID } from "node:crypto";
import {
  type CreateFeatureRequest,
  type CreateTaskRequest,
  type DeleteItemQuery,
  type Feature,
  FeatureSchema,
  type Task,
  TaskSchema,
  type UpdateFeatureRequest,
  type UpdateTaskRequest,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import { recordAuditAndOutbox } from "./audit-outbox.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import {
  assertActiveProjectOwner,
  lockProject,
  requireProjectEditor,
  requireProjectWorkspace,
} from "./project-helpers.ts";

interface FeatureRow {
  id: string;
  project_id: string;
  title: string;
  description: string;
  owner_id: string | null;
  status: string;
  version: number;
}

interface TaskRow {
  id: string;
  project_id: string;
  feature_id: string;
  parent_task_id: string | null;
  title: string;
  owner_id: string | null;
  status: string;
  weight: number;
  version: number;
}

function mapFeature(row: FeatureRow): Feature {
  return FeatureSchema.parse({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    ownerId: row.owner_id,
    status: row.status,
    version: row.version,
  });
}

function mapTask(row: TaskRow): Task {
  return TaskSchema.parse({
    id: row.id,
    projectId: row.project_id,
    featureId: row.feature_id,
    parentTaskId: row.parent_task_id,
    title: row.title,
    ownerId: row.owner_id,
    status: row.status,
    weight: row.weight,
    version: row.version,
  });
}

function mapDbError(error: unknown): never {
  if (
    error instanceof AccessDeniedError ||
    error instanceof ConflictError ||
    error instanceof ValidationError
  ) {
    throw error;
  }
  const message = error instanceof Error ? error.message : "";
  if (/row-level security/i.test(message)) {
    throw new AccessDeniedError("Insufficient permissions for this project");
  }
  if (/one subtask level|same feature|foreign key|no_self_parent/i.test(message)) {
    throw new ValidationError(message);
  }
  throw error;
}

/** Refuses a deletion that would take more than the reader was told, which undoes it. */
function assertSeen(seen: DeleteItemQuery, version: number, tasks: number): void {
  if ((seen.version ?? version) !== version || (seen.tasks ?? tasks) !== tasks) {
    throw new ConflictError("Stale item to delete");
  }
}

export async function listProjectFeatures(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<Feature[]> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<FeatureRow>(
      `SELECT id, project_id, title, description, owner_id, status, version
       FROM features
       WHERE project_id = $1
       ORDER BY created_at, id`,
      [projectId],
    );
    return result.rows.map(mapFeature);
  });
}

export async function createFeature(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: CreateFeatureRequest,
): Promise<Feature> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      await assertActiveProjectOwner(tx, projectId, input.ownerId);
      const id = `feat-${randomUUID()}`;
      const result = await tx.query<FeatureRow>(
        `INSERT INTO features (id, workspace_id, project_id, title, description, owner_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, project_id, title, description, owner_id, status, version`,
        [
          id,
          workspaceId,
          projectId,
          input.title,
          input.description,
          input.ownerId ?? null,
          input.status,
        ],
      );
      const row = result.rows[0];
      if (!row) throw new AccessDeniedError("Unable to create feature");
      return mapFeature(row);
    });
  } catch (error) {
    mapDbError(error);
  }
}

export async function updateFeature(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  featureId: string,
  input: UpdateFeatureRequest,
): Promise<Feature> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      const existing = await tx.query<FeatureRow>(
        `SELECT id, project_id, title, description, owner_id, status, version
         FROM features
         WHERE id = $1 AND project_id = $2`,
        [featureId, projectId],
      );
      const current = existing.rows[0];
      if (!current) throw new AccessDeniedError("Feature not found in project");
      if (current.version !== input.version) {
        throw new ConflictError("Stale feature version");
      }

      const nextOwnerId = input.ownerId !== undefined ? input.ownerId : current.owner_id;
      // An owner who has left the project does not stop other changes.
      await assertActiveProjectOwner(tx, projectId, input.ownerId);

      const updated = await tx.query<FeatureRow>(
        `UPDATE features
         SET title = $1,
             description = $2,
             owner_id = $3,
             status = $4,
             version = version + 1,
             updated_at = now()
         WHERE id = $5 AND project_id = $6 AND version = $7
         RETURNING id, project_id, title, description, owner_id, status, version`,
        [
          input.title ?? current.title,
          input.description ?? current.description,
          nextOwnerId,
          input.status ?? current.status,
          featureId,
          projectId,
          input.version,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new ConflictError("Stale feature version");
      await recordAuditAndOutbox(tx, {
        eventId: `feature:${row.id}:v${row.version}:updated`,
        workspaceId,
        projectId,
        actorUserId: userId,
        entityType: "feature",
        entityId: row.id,
        action: "updated",
        payload: {
          previousOwnerId: current.owner_id,
          ownerId: row.owner_id,
          status: row.status,
          version: row.version,
        },
      });
      return mapFeature(row);
    });
  } catch (error) {
    mapDbError(error);
  }
}

export async function deleteFeature(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  featureId: string,
  seen: DeleteItemQuery = {},
): Promise<boolean> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      await lockProject(tx, "work", projectId);
      // First, because the database would delete them with the feature and leave no record.
      const tasks = await tx.query<{ id: string; title: string }>(
        `DELETE FROM tasks WHERE feature_id = $1 AND project_id = $2 RETURNING id, title`,
        [featureId, projectId],
      );
      const result = await tx.query<{ title: string; version: number }>(
        `DELETE FROM features WHERE id = $1 AND project_id = $2 RETURNING title, version`,
        [featureId, projectId],
      );
      const row = result.rows[0];
      if (!row) return false;
      assertSeen(seen, row.version, tasks.rows.length);
      await recordAuditAndOutbox(tx, {
        eventId: `feature:${featureId}:deleted`,
        workspaceId,
        projectId,
        actorUserId: userId,
        entityType: "feature",
        entityId: featureId,
        action: "deleted",
        payload: { title: row.title },
      });
      for (const task of tasks.rows) {
        await recordAuditAndOutbox(tx, {
          eventId: `task:${task.id}:deleted`,
          workspaceId,
          projectId,
          actorUserId: userId,
          entityType: "task",
          entityId: task.id,
          action: "deleted",
          payload: { title: task.title, deletedWith: featureId },
        });
      }
      return true;
    });
  } catch (error) {
    mapDbError(error);
  }
}

export async function listProjectTasks(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<Task[]> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<TaskRow>(
      `SELECT id, project_id, feature_id, parent_task_id, title, owner_id, status, weight, version
       FROM tasks
       WHERE project_id = $1
       ORDER BY created_at, id`,
      [projectId],
    );
    return result.rows.map(mapTask);
  });
}

export async function createTask(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: CreateTaskRequest,
): Promise<Task> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      await lockProject(tx, "work", projectId);
      await assertActiveProjectOwner(tx, projectId, input.ownerId);
      const id = `task-${randomUUID()}`;
      const result = await tx.query<TaskRow>(
        `INSERT INTO tasks (id, workspace_id, project_id, feature_id, parent_task_id, title, owner_id, status, weight)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, project_id, feature_id, parent_task_id, title, owner_id, status, weight, version`,
        [
          id,
          workspaceId,
          projectId,
          input.featureId,
          input.parentTaskId ?? null,
          input.title,
          input.ownerId ?? null,
          input.status,
          input.weight ?? 1,
        ],
      );
      const row = result.rows[0];
      if (!row) throw new AccessDeniedError("Unable to create task");
      return mapTask(row);
    });
  } catch (error) {
    mapDbError(error);
  }
}

export async function updateTask(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  taskId: string,
  input: UpdateTaskRequest,
): Promise<Task> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      // Otherwise a subtask that is added meanwhile would stay behind in the old feature.
      await lockProject(tx, "work", projectId);
      const existing = await tx.query<TaskRow>(
        `SELECT id, project_id, feature_id, parent_task_id, title, owner_id, status, weight, version
         FROM tasks
         WHERE id = $1 AND project_id = $2`,
        [taskId, projectId],
      );
      const current = existing.rows[0];
      if (!current) throw new AccessDeniedError("Task not found in project");
      if (current.version !== input.version) {
        throw new ConflictError("Stale task version");
      }

      const nextOwnerId = input.ownerId !== undefined ? input.ownerId : current.owner_id;
      // An owner who has left the project does not stop other changes.
      await assertActiveProjectOwner(tx, projectId, input.ownerId);

      const updated = await tx.query<TaskRow>(
        `UPDATE tasks
         SET title = $1,
             owner_id = $2,
             status = $3,
             weight = $4,
             feature_id = $5,
             parent_task_id = $6,
             version = version + 1,
             updated_at = now()
         WHERE id = $7 AND project_id = $8 AND version = $9
         RETURNING id, project_id, feature_id, parent_task_id, title, owner_id, status, weight, version`,
        [
          input.title ?? current.title,
          nextOwnerId,
          input.status ?? current.status,
          input.weight ?? current.weight,
          input.featureId ?? current.feature_id,
          input.parentTaskId !== undefined ? input.parentTaskId : current.parent_task_id,
          taskId,
          projectId,
          input.version,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new ConflictError("Stale task version");
      const changed = [{ ...row, previousOwnerId: current.owner_id }];
      if (row.feature_id !== current.feature_id) {
        // Subtasks stay in the feature of their main task.
        const subtasks = await tx.query<TaskRow>(
          `UPDATE tasks SET feature_id = $1, version = version + 1, updated_at = now()
           WHERE parent_task_id = $2 AND project_id = $3
           RETURNING id, project_id, feature_id, parent_task_id, title, owner_id, status, weight, version`,
          [row.feature_id, taskId, projectId],
        );
        changed.push(...subtasks.rows.map((item) => ({ ...item, previousOwnerId: item.owner_id })));
      }
      for (const item of changed) {
        await recordAuditAndOutbox(tx, {
          eventId: `task:${item.id}:v${item.version}:updated`,
          workspaceId,
          projectId,
          actorUserId: userId,
          entityType: "task",
          entityId: item.id,
          action: "updated",
          payload: {
            previousOwnerId: item.previousOwnerId,
            ownerId: item.owner_id,
            status: item.status,
            featureId: item.feature_id,
            parentTaskId: item.parent_task_id,
            version: item.version,
            ...(item.id !== taskId && { movedWith: taskId }),
          },
        });
      }
      return mapTask(row);
    });
  } catch (error) {
    mapDbError(error);
  }
}

export async function deleteTask(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  taskId: string,
  seen: DeleteItemQuery = {},
): Promise<boolean> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      await lockProject(tx, "work", projectId);
      const result = await tx.query<{ id: string; title: string; version: number }>(
        `DELETE FROM tasks WHERE (id = $1 OR parent_task_id = $1) AND project_id = $2
         RETURNING id, title, version`,
        [taskId, projectId],
      );
      const main = result.rows.find(({ id }) => id === taskId);
      if (!main) return false;
      assertSeen(seen, main.version, result.rows.length - 1);
      for (const { id, title } of result.rows) {
        await recordAuditAndOutbox(tx, {
          eventId: `task:${id}:deleted`,
          workspaceId,
          projectId,
          actorUserId: userId,
          entityType: "task",
          entityId: id,
          action: "deleted",
          payload: id === taskId ? { title } : { title, deletedWith: taskId },
        });
      }
      return true;
    });
  } catch (error) {
    mapDbError(error);
  }
}
