import { randomUUID } from "node:crypto";
import {
  type ConfirmDecisionRequest,
  type CreateDecisionDraftRequest,
  type DecisionRecord,
  DecisionRecordSchema,
  type SupersedeDecisionRequest,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import {
  assertReviewerIsActor,
  lockProject,
  requireProjectEditor,
  requireProjectManager,
  requireProjectWorkspace,
} from "./project-helpers.ts";

interface DecisionRow {
  id: string;
  project_id: string;
  decision_key: string;
  revision_number: number;
  title: string;
  decision: string;
  rationale: string;
  alternatives: string[];
  source_locators: string[];
  status: string;
  reviewer_id: string | null;
  reviewer_name?: string | null;
  effective_at: Date | string | null;
  superseded_by_id: string | null;
  superseded_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function normalizeStringList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Requires every `kyron:` source to exist and be visible to the current user under RLS. Decisions
 * count only once confirmed, so a draft cannot be its own evidence. Other links are not checked.
 *
 * The sources are not locked: a document may be revoked right after the approval anyway, and
 * `FOR SHARE` also needs the UPDATE policy, which hides documents the user may only read.
 */
async function assertKyronSourcesExist(tx: SqlExecutor, locators: string[]): Promise<void> {
  const internal = locators.filter((locator) => /^kyron:/i.test(locator));
  if (internal.length === 0) return;
  const missing = await tx.query<{ locator: string }>(
    `SELECT locator
     FROM unnest($1::text[]) AS cited(locator)
     WHERE locator NOT IN (
       SELECT source_locator FROM document_revisions WHERE status = 'active'
       UNION ALL
       SELECT p.passage_locator FROM document_passages p
       JOIN document_revisions r ON r.id = p.revision_id AND r.status = 'active'
       WHERE p.passage_locator = ANY($1)
       UNION ALL
       SELECT 'kyron://projects/' || project_id || '/features/' || id FROM features
       UNION ALL
       SELECT 'kyron://projects/' || project_id || '/decisions/' || id FROM decisions
       WHERE status <> 'draft'
     )`,
    [internal],
  );
  if (missing.rows.length > 0) {
    const list = missing.rows.map((row) => row.locator).join(", ");
    throw new ValidationError(`Source not found or not accessible: ${list}`);
  }
}

function mapDecision(row: DecisionRow): DecisionRecord {
  return DecisionRecordSchema.parse({
    id: row.id,
    projectId: row.project_id,
    decisionKey: row.decision_key,
    revisionNumber: row.revision_number,
    title: row.title,
    decision: row.decision,
    rationale: row.rationale,
    alternatives: Array.isArray(row.alternatives) ? row.alternatives : [],
    sourceLocators: Array.isArray(row.source_locators) ? row.source_locators : [],
    status: row.status,
    reviewerId: row.reviewer_id,
    reviewerName: row.reviewer_name ?? undefined,
    effectiveAt: toIso(row.effective_at),
    supersededById: row.superseded_by_id,
    supersededAt: toIso(row.superseded_at),
    createdBy: row.created_by,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  });
}

export async function createDecisionDraftInTx(
  tx: SqlExecutor,
  userId: string,
  projectId: string,
  input: CreateDecisionDraftRequest,
): Promise<DecisionRecord> {
  const alternatives = normalizeStringList(input.alternatives);
  const sourceLocators = normalizeStringList(input.sourceLocators);

  await requireProjectEditor(tx, projectId);
  const workspaceId = await requireProjectWorkspace(tx, projectId);
  await lockProject(tx, "decisions", projectId);

  const maxRevRes = await tx.query<{ max_rev: number | null }>(
    `SELECT max(revision_number) AS max_rev
     FROM decisions
     WHERE project_id = $1 AND decision_key = $2`,
    [projectId, input.decisionKey.trim()],
  );
  const nextRevision = (maxRevRes.rows[0]?.max_rev ?? 0) + 1;
  const decisionId = `dec-${randomUUID()}`;

  const inserted = await tx.query<DecisionRow>(
    `INSERT INTO decisions
       (id, workspace_id, project_id, decision_key, revision_number, title, decision, rationale,
        alternatives, source_locators, status, reviewer_id, effective_at, superseded_by_id,
        superseded_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'draft', NULL, NULL, NULL, NULL, $11)
     RETURNING id, project_id, decision_key, revision_number, title, decision, rationale,
               alternatives, source_locators, status, reviewer_id, effective_at,
               superseded_by_id, superseded_at, created_by, created_at`,
    [
      decisionId,
      workspaceId,
      projectId,
      input.decisionKey.trim(),
      nextRevision,
      input.title.trim(),
      input.decision.trim(),
      input.rationale.trim(),
      alternatives,
      sourceLocators,
      userId,
    ],
  );

  const row = inserted.rows[0];
  if (!row) throw new AccessDeniedError("Unable to create decision draft");
  return mapDecision(row);
}

export async function createDecisionDraft(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: CreateDecisionDraftRequest,
): Promise<DecisionRecord> {
  try {
    return await withUserContext(db, userId, async (tx) =>
      createDecisionDraftInTx(tx, userId, projectId, input),
    );
  } catch (error: unknown) {
    if (
      error instanceof AccessDeniedError ||
      error instanceof ValidationError ||
      error instanceof ConflictError
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Insufficient permissions to create decision draft");
    }
    throw error;
  }
}

export async function confirmDecisionDraft(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  decisionId: string,
  input: ConfirmDecisionRequest,
): Promise<DecisionRecord> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const existingRes = await tx.query<DecisionRow>(
        `SELECT id, project_id, decision_key, revision_number, title, decision, rationale,
                alternatives, source_locators, status, reviewer_id, effective_at,
                superseded_by_id, superseded_at, created_by, created_at
         FROM decisions
         WHERE id = $1 AND project_id = $2`,
        [decisionId, projectId],
      );
      const existing = existingRes.rows[0];
      if (!existing) throw new AccessDeniedError("Decision not found or not accessible");
      await requireProjectManager(tx, projectId);
      assertReviewerIsActor(userId, input.reviewerId);
      if (existing.status !== "draft") {
        throw new ConflictError("Only draft decisions can be confirmed");
      }

      const existingConfirmedRes = await tx.query<{ id: string }>(
        `SELECT id FROM decisions
         WHERE project_id = $1 AND decision_key = $2 AND status = 'confirmed'`,
        [projectId, existing.decision_key],
      );
      if (existingConfirmedRes.rows.length > 0) {
        throw new ConflictError(
          "A confirmed revision already exists for this decision key; use supersede instead",
        );
      }

      const mergedSources =
        input.sourceLocators !== undefined
          ? normalizeStringList(input.sourceLocators)
          : normalizeStringList(existing.source_locators);
      if (mergedSources.length === 0) {
        throw new ValidationError("Decision cannot be confirmed without at least one source");
      }
      await assertKyronSourcesExist(tx, mergedSources);

      const effectiveAt = input.effectiveAt
        ? new Date(input.effectiveAt).toISOString()
        : new Date().toISOString();
      const updatedRes = await tx.query<DecisionRow>(
        `UPDATE decisions
         SET status = 'confirmed',
             reviewer_id = $3,
             source_locators = $4,
             effective_at = $5::timestamptz
         WHERE id = $1 AND project_id = $2 AND status = 'draft'
         RETURNING id, project_id, decision_key, revision_number, title, decision, rationale,
                   alternatives, source_locators, status, reviewer_id, effective_at,
                   superseded_by_id, superseded_at, created_by, created_at`,
        [decisionId, projectId, userId, mergedSources, effectiveAt],
      );
      const updated = updatedRes.rows[0];
      if (!updated) throw new AccessDeniedError("Insufficient permissions to confirm decision");
      return mapDecision(updated);
    });
  } catch (error: unknown) {
    if (
      error instanceof AccessDeniedError ||
      error instanceof ValidationError ||
      error instanceof ConflictError
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Insufficient permissions to confirm decision");
    }
    if (/decisions_one_confirmed_per_key_idx/i.test(message)) {
      throw new ConflictError(
        "A confirmed revision already exists for this decision key; use supersede instead",
      );
    }
    throw error;
  }
}

export async function supersedeDecision(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  decisionId: string,
  input: SupersedeDecisionRequest,
): Promise<{ previous: DecisionRecord; current: DecisionRecord }> {
  const alternatives = normalizeStringList(input.alternatives);
  const sourceLocators = normalizeStringList(input.sourceLocators);
  if (sourceLocators.length === 0) {
    throw new ValidationError("Superseding decision requires at least one source");
  }

  try {
    return await withUserContext(db, userId, async (tx) => {
      const existingRes = await tx.query<DecisionRow & { workspace_id: string }>(
        `SELECT id, workspace_id, project_id, decision_key, revision_number, title, decision,
                rationale, alternatives, source_locators, status, reviewer_id, effective_at,
                superseded_by_id, superseded_at, created_by, created_at
         FROM decisions
         WHERE id = $1 AND project_id = $2`,
        [decisionId, projectId],
      );
      const existing = existingRes.rows[0];
      if (!existing) throw new AccessDeniedError("Decision not found or not accessible");
      await requireProjectManager(tx, projectId);
      assertReviewerIsActor(userId, input.reviewerId);
      if (existing.status !== "confirmed") {
        throw new ConflictError("Only confirmed decisions can be superseded");
      }
      await assertKyronSourcesExist(tx, sourceLocators);

      await lockProject(tx, "decisions", projectId);

      const maxRevRes = await tx.query<{ max_rev: number | null }>(
        `SELECT max(revision_number) AS max_rev
         FROM decisions
         WHERE project_id = $1 AND decision_key = $2`,
        [projectId, existing.decision_key],
      );
      const nextRevision = (maxRevRes.rows[0]?.max_rev ?? existing.revision_number) + 1;
      const newDecisionId = `dec-${randomUUID()}`;
      const effectiveAt = input.effectiveAt
        ? new Date(input.effectiveAt).toISOString()
        : new Date().toISOString();
      if (existing.effective_at) {
        const prevMs = new Date(existing.effective_at).getTime();
        const nextMs = Date.parse(effectiveAt);
        if (Number.isFinite(prevMs) && Number.isFinite(nextMs) && nextMs < prevMs) {
          throw new ValidationError(
            "Superseding effectiveAt must not be earlier than the previous decision's effectiveAt",
          );
        }
      }

      const updatedPrevRes = await tx.query<DecisionRow>(
        `UPDATE decisions
         SET status = 'superseded',
             superseded_by_id = $3,
             superseded_at = $4::timestamptz
         WHERE id = $1 AND project_id = $2 AND status = 'confirmed'
         RETURNING id, project_id, decision_key, revision_number, title, decision, rationale,
                   alternatives, source_locators, status, reviewer_id, effective_at,
                   superseded_by_id, superseded_at, created_by, created_at`,
        [decisionId, projectId, newDecisionId, effectiveAt],
      );
      const previous = updatedPrevRes.rows[0];
      if (!previous) throw new AccessDeniedError("Unable to mark previous decision as superseded");

      const insertedRes = await tx.query<DecisionRow>(
        `INSERT INTO decisions
           (id, workspace_id, project_id, decision_key, revision_number, title, decision, rationale,
            alternatives, source_locators, status, reviewer_id, effective_at, superseded_by_id,
            superseded_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'confirmed', $11, $12::timestamptz, NULL, NULL, $13)
         RETURNING id, project_id, decision_key, revision_number, title, decision, rationale,
                   alternatives, source_locators, status, reviewer_id, effective_at,
                   superseded_by_id, superseded_at, created_by, created_at`,
        [
          newDecisionId,
          existing.workspace_id,
          projectId,
          existing.decision_key,
          nextRevision,
          input.title.trim(),
          input.decision.trim(),
          input.rationale.trim(),
          alternatives,
          sourceLocators,
          userId,
          effectiveAt,
          userId,
        ],
      );
      const current = insertedRes.rows[0];
      if (!current) throw new AccessDeniedError("Unable to create superseding decision");

      return {
        previous: mapDecision(previous),
        current: mapDecision(current),
      };
    });
  } catch (error: unknown) {
    if (
      error instanceof AccessDeniedError ||
      error instanceof ValidationError ||
      error instanceof ConflictError
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Insufficient permissions to supersede decision");
    }
    throw error;
  }
}

export async function listProjectDecisions(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  options?: { decisionKey?: string; includeDrafts?: boolean },
): Promise<DecisionRecord[]> {
  return withUserContext(db, userId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const params: unknown[] = [projectId];
    let filter = "project_id = $1";
    if (options?.decisionKey) {
      params.push(options.decisionKey.trim());
      filter += ` AND decision_key = $${params.length}`;
    }
    if (options?.includeDrafts === false) {
      filter += " AND status <> 'draft'";
    }

    const result = await tx.query<DecisionRow>(
      `SELECT id, project_id, decision_key, revision_number, title, decision, rationale,
              alternatives, source_locators, status, reviewer_id, effective_at,
              superseded_by_id, superseded_at, created_by, created_at,
              (SELECT display_name FROM users WHERE users.id = reviewer_id) AS reviewer_name
       FROM decisions
       WHERE ${filter}
       ORDER BY decision_key ASC, revision_number ASC`,
      params,
    );
    return result.rows.map(mapDecision);
  });
}

export interface DecisionTimelineResult {
  projectId: string;
  asOf: string | null;
  applicable: DecisionRecord[];
  history: DecisionRecord[];
}

export async function getConfirmedDecisionsAsOf(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  options?: { decisionKey?: string; asOf?: string },
): Promise<DecisionTimelineResult> {
  const confirmedOrSuperseded = await listProjectDecisions(db, userId, projectId, {
    decisionKey: options?.decisionKey,
    includeDrafts: false,
  });

  const asOfIso = options?.asOf?.trim() || null;
  const asOfMs = asOfIso ? Date.parse(asOfIso) : null;
  if (asOfIso && (asOfMs === null || Number.isNaN(asOfMs))) {
    throw new ValidationError("Invalid asOf timestamp");
  }

  const eligible =
    asOfMs === null
      ? confirmedOrSuperseded
      : confirmedOrSuperseded.filter((record) => {
          const eff = record.effectiveAt ? Date.parse(record.effectiveAt) : Number.NaN;
          return !Number.isNaN(eff) && eff <= asOfMs;
        });

  const byKey = new Map<string, DecisionRecord[]>();
  for (const record of eligible) {
    const bucket = byKey.get(record.decisionKey) ?? [];
    bucket.push(record);
    byKey.set(record.decisionKey, bucket);
  }

  const applicable: DecisionRecord[] = [];
  for (const revisions of byKey.values()) {
    revisions.sort((a, b) => a.revisionNumber - b.revisionNumber);
    if (asOfMs === null) {
      const active =
        [...revisions].reverse().find((r) => r.status === "confirmed") ??
        revisions[revisions.length - 1];
      if (active) applicable.push(active);
      continue;
    }

    const activeAtTime = [...revisions].reverse().find((r) => {
      if (!r.supersededAt) return true;
      const supMs = Date.parse(r.supersededAt);
      return Number.isNaN(supMs) || supMs > asOfMs;
    });
    const chosen = activeAtTime ?? revisions[revisions.length - 1];
    if (chosen) applicable.push(chosen);
  }

  return {
    projectId,
    asOf: asOfIso,
    applicable,
    history: eligible,
  };
}
