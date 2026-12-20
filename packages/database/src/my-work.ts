import {
  ApiEndpointPlanSchema,
  FeatureSchema,
  type MyWorkProjection,
  MyWorkProjectionSchema,
  type MyWorkTaskItem,
  MyWorkTaskItemSchema,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

interface MyWorkTaskRow {
  id: string;
  project_id: string;
  feature_id: string;
  parent_task_id: string | null;
  title: string;
  status: string;
  weight: number;
}

interface FeatureRow {
  id: string;
  project_id: string;
  title: string;
  description: string;
  owner_id: string | null;
  status: string;
  version: number;
}

interface ApiPlanRow {
  id: string;
  project_id: string;
  feature_id: string | null;
  method: string;
  path: string;
  environment: string;
  owner_id: string | null;
  readiness: string;
  version: number;
}

export async function getMyWorkProjection(
  db: SqlExecutor,
  userId: string,
  options?: { projectId?: string },
): Promise<MyWorkProjection> {
  return withUserContext(db, userId, async (tx) => {
    if (options?.projectId) {
      const projCheck = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
        options.projectId,
      ]);
      if (projCheck.rows.length === 0) {
        throw new AccessDeniedError("Project not found or not accessible");
      }
    }

    const params: unknown[] = [userId];
    let projectFilter = "";
    if (options?.projectId) {
      params.push(options.projectId);
      projectFilter = ` AND project_id = $${params.length}`;
    }

    const [tasksRes, featuresRes, apiPlansRes] = await Promise.all([
      tx.query<MyWorkTaskRow>(
        `SELECT id, project_id, feature_id, parent_task_id, title, status, weight
         FROM tasks
         WHERE owner_id = $1${projectFilter}
         ORDER BY created_at ASC, id ASC`,
        params,
      ),
      tx.query<FeatureRow>(
        `SELECT id, project_id, title, description, owner_id, status, version
         FROM features
         WHERE owner_id = $1${projectFilter}
         ORDER BY created_at ASC, id ASC`,
        params,
      ),
      tx.query<ApiPlanRow>(
        `SELECT id, project_id, feature_id, method, path, environment, owner_id, readiness, version
         FROM api_plans
         WHERE owner_id = $1${projectFilter}
         ORDER BY created_at ASC, id ASC`,
        params,
      ),
    ]);

    // Identify parent tasks whose subtasks are ALSO owned by this user so we NEVER double count.
    const parentIdsWithOwnedSubtasks = new Set<string>();
    for (const row of tasksRes.rows) {
      if (row.parent_task_id) {
        parentIdsWithOwnedSubtasks.add(row.parent_task_id);
      }
    }

    let totalWeight = 0;
    let completedWeight = 0;
    let countedTaskCount = 0;
    let excludedParentCount = 0;

    const tasks: MyWorkTaskItem[] = tasksRes.rows.map((row) => {
      const isParentWithOwnedSubtasks =
        row.parent_task_id === null && parentIdsWithOwnedSubtasks.has(row.id);
      const countedInTotal = !isParentWithOwnedSubtasks;
      if (countedInTotal) {
        countedTaskCount += 1;
        totalWeight += row.weight;
        if (row.status === "done") {
          completedWeight += row.weight;
        }
      } else {
        excludedParentCount += 1;
      }

      return MyWorkTaskItemSchema.parse({
        taskId: row.id,
        projectId: row.project_id,
        featureId: row.feature_id,
        parentTaskId: row.parent_task_id,
        title: row.title,
        status: row.status,
        weight: row.weight,
        countedInTotal,
        excludedReason: countedInTotal ? null : "subtasks_counted",
      });
    });

    const progressPercent =
      totalWeight === 0 ? null : Math.round((completedWeight / totalWeight) * 100);

    return MyWorkProjectionSchema.parse({
      userId,
      projectId: options?.projectId ?? null,
      assignedTaskCount: tasks.length,
      countedTaskCount,
      excludedParentCount,
      totalWeight,
      completedWeight,
      progressPercent,
      tasks,
      ownedFeatures: featuresRes.rows.map((r) =>
        FeatureSchema.parse({
          id: r.id,
          projectId: r.project_id,
          title: r.title,
          description: r.description,
          ownerId: r.owner_id,
          status: r.status,
          version: r.version,
        }),
      ),
      ownedApiPlans: apiPlansRes.rows.map((r) =>
        ApiEndpointPlanSchema.parse({
          id: r.id,
          projectId: r.project_id,
          featureId: r.feature_id,
          method: r.method,
          path: r.path,
          environment: r.environment,
          ownerId: r.owner_id,
          readiness: r.readiness,
          version: r.version,
        }),
      ),
    });
  });
}
