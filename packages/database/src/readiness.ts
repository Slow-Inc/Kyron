import { randomUUID } from "node:crypto";
import {
  type ApiEnvironment,
  type ReadinessEvidence,
  ReadinessEvidenceSchema,
  type ReadinessStage,
  type ReadinessState,
  type RecordReadinessEvidenceRequest,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

const STAGE_ORDER: readonly ReadinessStage[] = [
  "draft",
  "open",
  "merged",
  "implemented",
  "verified",
  "deployed",
];

const ALL_ENVIRONMENTS: readonly ApiEnvironment[] = ["development", "staging", "production"];

interface EvidenceRow {
  id: string;
  project_id: string;
  api_plan_id: string;
  environment: string;
  stage: string;
  source_type: string;
  source_ref: string;
  notes: string;
  observed_at: Date | string;
}

function mapEvidence(row: EvidenceRow): ReadinessEvidence {
  return ReadinessEvidenceSchema.parse({
    id: row.id,
    projectId: row.project_id,
    apiPlanId: row.api_plan_id,
    environment: row.environment,
    stage: row.stage,
    sourceType: row.source_type,
    sourceRef: row.source_ref,
    notes: row.notes,
    observedAt:
      row.observed_at instanceof Date ? row.observed_at.toISOString() : String(row.observed_at),
  });
}

export interface EnvironmentReadinessReport {
  environment: ApiEnvironment;
  readiness: ReadinessState;
  highestStage: ReadinessStage | null;
  stagesSeen: ReadinessStage[];
  missingRequirements: string[];
  evidence: ReadinessEvidence[];
}

export function computeEnvironmentReadiness(
  environment: ApiEnvironment,
  evidence: ReadinessEvidence[],
): EnvironmentReadinessReport {
  const seenSet = new Set<ReadinessStage>(evidence.map((item) => item.stage));
  const stagesSeen = STAGE_ORDER.filter((stage) => seenSet.has(stage));
  const highestStage = stagesSeen.length > 0 ? (stagesSeen[stagesSeen.length - 1] ?? null) : null;

  if (evidence.length === 0) {
    return {
      environment,
      readiness: "unknown",
      highestStage: null,
      stagesSeen: [],
      missingRequirements: ["verified", "deployed"],
      evidence: [],
    };
  }

  const missingRequirements: string[] = [];
  if (!seenSet.has("verified")) missingRequirements.push("verified");
  if (!seenSet.has("deployed")) missingRequirements.push("deployed");

  // Merge alone NEVER produces ready; both verified AND deployed evidence are required for this environment.
  const readiness: ReadinessState = missingRequirements.length === 0 ? "ready" : "pending_checks";

  return {
    environment,
    readiness,
    highestStage,
    stagesSeen,
    missingRequirements,
    evidence,
  };
}

/** What the saved evidence proves for one environment. */
export async function readProvenReadiness(
  tx: SqlExecutor,
  projectId: string,
  apiPlanId: string,
  environment: ApiEnvironment,
): Promise<ReadinessState> {
  const result = await tx.query<EvidenceRow>(
    `SELECT id, project_id, api_plan_id, environment, stage, source_type, source_ref, notes, observed_at
     FROM api_readiness_evidence
     WHERE api_plan_id = $1 AND project_id = $2 AND environment = $3
     ORDER BY observed_at ASC, id ASC`,
    [apiPlanId, projectId, environment],
  );
  return computeEnvironmentReadiness(environment, result.rows.map(mapEvidence)).readiness;
}

export interface ApiPlanReadinessReport {
  apiPlanId: string;
  projectId: string;
  method: string;
  path: string;
  targetEnvironment: ApiEnvironment;
  ownerId: string | null;
  byEnvironment: Record<ApiEnvironment, EnvironmentReadinessReport>;
}

export async function recordReadinessEvidence(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  apiPlanId: string,
  input: RecordReadinessEvidenceRequest,
): Promise<ReadinessEvidence> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const planRes = await tx.query<{ workspace_id: string; environment: ApiEnvironment }>(
        // Locked, so that the plan cannot move to another environment before its readiness is saved.
        `SELECT workspace_id, environment FROM api_plans WHERE id = $1 AND project_id = $2
         FOR UPDATE`,
        [apiPlanId, projectId],
      );
      const plan = planRes.rows[0];
      if (!plan) throw new AccessDeniedError("API plan not found or not accessible");

      const id = `ev-${randomUUID()}`;
      const observedAt = input.observedAt ?? new Date().toISOString();
      const inserted = await tx.query<EvidenceRow>(
        `INSERT INTO api_readiness_evidence
           (id, workspace_id, project_id, api_plan_id, environment, stage, source_type, source_ref, notes, observed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz)
         RETURNING id, project_id, api_plan_id, environment, stage, source_type, source_ref, notes, observed_at`,
        [
          id,
          plan.workspace_id,
          projectId,
          apiPlanId,
          input.environment,
          input.stage,
          input.sourceType,
          input.sourceRef,
          input.notes,
          observedAt,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new AccessDeniedError("Unable to record readiness evidence");

      // Recompute target environment readiness on api_plans when matching environment changes.
      if (input.environment === plan.environment) {
        const readiness = await readProvenReadiness(tx, projectId, apiPlanId, input.environment);
        await tx.query(
          `UPDATE api_plans SET readiness = $1, updated_at = now() WHERE id = $2 AND project_id = $3`,
          [readiness, apiPlanId, projectId],
        );
      }

      return mapEvidence(row);
    });
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Insufficient permissions to record readiness evidence");
    }
    throw error;
  }
}

export async function getApiPlanReadiness(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  apiPlanId: string,
): Promise<ApiPlanReadinessReport> {
  return withUserContext(db, userId, async (tx) => {
    const planRes = await tx.query<{
      id: string;
      project_id: string;
      method: string;
      path: string;
      environment: ApiEnvironment;
      owner_id: string | null;
    }>(
      `SELECT id, project_id, method, path, environment, owner_id
       FROM api_plans
       WHERE id = $1 AND project_id = $2`,
      [apiPlanId, projectId],
    );
    const plan = planRes.rows[0];
    if (!plan) throw new AccessDeniedError("API plan not found or not accessible");

    const rowsRes = await tx.query<EvidenceRow>(
      `SELECT id, project_id, api_plan_id, environment, stage, source_type, source_ref, notes, observed_at
       FROM api_readiness_evidence
       WHERE api_plan_id = $1 AND project_id = $2
       ORDER BY observed_at ASC, id ASC`,
      [apiPlanId, projectId],
    );
    const allEvidence = rowsRes.rows.map(mapEvidence);

    const byEnvironment = {} as Record<ApiEnvironment, EnvironmentReadinessReport>;
    for (const env of ALL_ENVIRONMENTS) {
      byEnvironment[env] = computeEnvironmentReadiness(
        env,
        allEvidence.filter((item) => item.environment === env),
      );
    }

    return {
      apiPlanId: plan.id,
      projectId: plan.project_id,
      method: plan.method,
      path: plan.path,
      targetEnvironment: plan.environment,
      ownerId: plan.owner_id,
      byEnvironment,
    };
  });
}
