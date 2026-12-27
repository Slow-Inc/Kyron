import { randomUUID } from "node:crypto";
import {
  type ApiEndpointPlan,
  ApiEndpointPlanSchema,
  type CreateApiPlanRequest,
  type DeleteItemQuery,
  type UpdateApiPlanRequest,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import { recordAuditAndOutbox } from "./audit-outbox.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import {
  assertActiveProjectOwner,
  requireProjectEditor,
  requireProjectWorkspace,
} from "./project-helpers.ts";
import { readProvenReadiness } from "./readiness.ts";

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

function mapApiPlan(row: ApiPlanRow): ApiEndpointPlan {
  return ApiEndpointPlanSchema.parse({
    id: row.id,
    projectId: row.project_id,
    featureId: row.feature_id,
    method: row.method,
    path: row.path,
    environment: row.environment,
    ownerId: row.owner_id,
    readiness: row.readiness,
    version: row.version,
  });
}

async function assertProjectFeature(
  tx: SqlExecutor,
  projectId: string,
  featureId: string | null | undefined,
): Promise<void> {
  if (!featureId) return;
  const check = await tx.query<{ id: string }>(
    `SELECT id FROM features WHERE id = $1 AND project_id = $2`,
    [featureId, projectId],
  );
  if (check.rows.length === 0) {
    throw new ValidationError("Referenced feature does not belong to this project");
  }
}

function mapApiPlanDbError(error: unknown): never {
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
  if (/unique|duplicate/i.test(message)) {
    throw new ConflictError("API plan already exists for this endpoint and environment");
  }
  if (/foreign key/i.test(message)) {
    throw new ValidationError("Cross-project reference is not allowed");
  }
  throw error;
}

export async function listProjectApiPlans(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<ApiEndpointPlan[]> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<ApiPlanRow>(
      `SELECT id, project_id, feature_id, method, path, environment, owner_id, readiness, version
       FROM api_plans
       WHERE project_id = $1
       ORDER BY environment, path, method`,
      [projectId],
    );
    return result.rows.map(mapApiPlan);
  });
}

export async function getProjectApiPlan(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  planId: string,
): Promise<ApiEndpointPlan | null> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<ApiPlanRow>(
      `SELECT id, project_id, feature_id, method, path, environment, owner_id, readiness, version
       FROM api_plans
       WHERE id = $1 AND project_id = $2`,
      [planId, projectId],
    );
    const row = result.rows[0];
    return row ? mapApiPlan(row) : null;
  });
}

export async function createApiPlan(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: CreateApiPlanRequest,
): Promise<ApiEndpointPlan> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      await assertActiveProjectOwner(tx, projectId, input.ownerId);
      await assertProjectFeature(tx, projectId, input.featureId);

      const id = `api-${randomUUID()}`;
      const result = await tx.query<ApiPlanRow>(
        `INSERT INTO api_plans (id, workspace_id, project_id, feature_id, method, path, environment, owner_id, readiness)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, project_id, feature_id, method, path, environment, owner_id, readiness, version`,
        [
          id,
          workspaceId,
          projectId,
          input.featureId ?? null,
          input.method,
          input.path,
          input.environment,
          input.ownerId ?? null,
          input.readiness,
        ],
      );
      const row = result.rows[0];
      if (!row) throw new AccessDeniedError("Unable to create API plan");
      return mapApiPlan(row);
    });
  } catch (error) {
    mapApiPlanDbError(error);
  }
}

export async function updateApiPlan(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  planId: string,
  input: UpdateApiPlanRequest,
): Promise<ApiEndpointPlan> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      const existing = await tx.query<ApiPlanRow>(
        `SELECT id, project_id, feature_id, method, path, environment, owner_id, readiness, version
         FROM api_plans
         WHERE id = $1 AND project_id = $2
         FOR UPDATE`,
        [planId, projectId],
      );
      const current = existing.rows[0];
      if (!current) throw new AccessDeniedError("API plan not found in project");
      if (current.version !== input.version) {
        throw new ConflictError("Stale API plan version");
      }

      const nextOwnerId = input.ownerId !== undefined ? input.ownerId : current.owner_id;
      const nextFeatureId = input.featureId !== undefined ? input.featureId : current.feature_id;
      // An owner who has left the project does not stop other changes.
      await assertActiveProjectOwner(tx, projectId, input.ownerId);
      await assertProjectFeature(tx, projectId, nextFeatureId);

      // The evidence of one environment proves nothing for another one, so a plan that moves gets
      // what its evidence shows. In the same environment an editor may set the readiness by hand.
      const nextReadiness =
        input.environment && input.environment !== current.environment
          ? await readProvenReadiness(tx, projectId, planId, input.environment)
          : (input.readiness ?? current.readiness);

      const updated = await tx.query<ApiPlanRow>(
        `UPDATE api_plans
         SET feature_id = $1,
             method = $2,
             path = $3,
             environment = $4,
             owner_id = $5,
             readiness = $6,
             version = version + 1,
             updated_at = now()
         WHERE id = $7 AND project_id = $8 AND version = $9
         RETURNING id, project_id, feature_id, method, path, environment, owner_id, readiness, version`,
        [
          nextFeatureId,
          input.method ?? current.method,
          input.path ?? current.path,
          input.environment ?? current.environment,
          nextOwnerId,
          nextReadiness,
          planId,
          projectId,
          input.version,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new ConflictError("Stale API plan version");
      await recordAuditAndOutbox(tx, {
        eventId: `api_plan:${row.id}:v${row.version}:updated`,
        workspaceId,
        projectId,
        actorUserId: userId,
        entityType: "api_plan",
        entityId: row.id,
        action: "updated",
        payload: {
          previousOwnerId: current.owner_id,
          ownerId: row.owner_id,
          readiness: row.readiness,
          version: row.version,
        },
      });
      return mapApiPlan(row);
    });
  } catch (error) {
    mapApiPlanDbError(error);
  }
}

export async function deleteApiPlan(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  planId: string,
  seen: DeleteItemQuery = {},
): Promise<boolean> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectEditor(tx, projectId);
      const result = await tx.query<{ title: string; environment: string; version: number }>(
        `DELETE FROM api_plans WHERE id = $1 AND project_id = $2
         RETURNING method || ' ' || path AS title, environment, version`,
        [planId, projectId],
      );
      const row = result.rows[0];
      if (!row) return false;
      if ((seen.version ?? row.version) !== row.version) {
        throw new ConflictError("Stale API plan to delete");
      }
      await recordAuditAndOutbox(tx, {
        eventId: `api_plan:${planId}:deleted`,
        workspaceId,
        projectId,
        actorUserId: userId,
        entityType: "api_plan",
        entityId: planId,
        action: "deleted",
        payload: { title: row.title, environment: row.environment },
      });
      return true;
    });
  } catch (error) {
    mapApiPlanDbError(error);
  }
}
