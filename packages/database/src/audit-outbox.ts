import { randomUUID } from "node:crypto";
import {
  type AuditAction,
  type AuditEntityType,
  type AuditEvent,
  AuditEventSchema,
  type OutboxEvent,
  OutboxEventSchema,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { requireProjectManager } from "./project-helpers.ts";

export interface RecordAuditParams {
  eventId: string;
  workspaceId: string;
  projectId: string;
  actorUserId: string;
  entityType: AuditEntityType;
  entityId: string;
  action: AuditAction;
  payload: Record<string, unknown>;
}

interface AuditRow {
  id: string;
  event_id: string;
  project_id: string;
  actor_user_id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  payload: Record<string, unknown>;
  created_at: Date | string;
}

interface OutboxRow {
  id: string;
  event_id: string;
  project_id: string;
  topic: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
}

export async function recordAuditAndOutbox(
  tx: SqlExecutor,
  params: RecordAuditParams,
): Promise<void> {
  const payloadJson = JSON.stringify(params.payload);
  await tx.query(
    `INSERT INTO audit_events (id, event_id, workspace_id, project_id, actor_user_id, entity_type, entity_id, action, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     ON CONFLICT (event_id) DO NOTHING`,
    [
      `aud-${randomUUID()}`,
      params.eventId,
      params.workspaceId,
      params.projectId,
      params.actorUserId,
      params.entityType,
      params.entityId,
      params.action,
      payloadJson,
    ],
  );

  await tx.query(
    `INSERT INTO outbox_events (id, event_id, workspace_id, project_id, topic, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (event_id) DO NOTHING`,
    [
      `out-${randomUUID()}`,
      params.eventId,
      params.workspaceId,
      params.projectId,
      `${params.entityType}.${params.action}`,
      payloadJson,
    ],
  );
}

export async function listProjectAuditEvents(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<AuditEvent[]> {
  return withUserContext(db, userId, async (tx) => {
    const projectCheck = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projectCheck.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const result = await tx.query<AuditRow>(
      `SELECT id, event_id, project_id, actor_user_id, entity_type, entity_id, action, payload, created_at
       FROM audit_events
       WHERE project_id = $1
       ORDER BY created_at, id`,
      [projectId],
    );

    return result.rows.map((row) =>
      AuditEventSchema.parse({
        id: row.id,
        eventId: row.event_id,
        projectId: row.project_id,
        actorUserId: row.actor_user_id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        action: row.action,
        payload: row.payload,
        createdAt:
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      }),
    );
  });
}

export type FailedOutboxEvent = OutboxEvent & { lastError: string | null };

/** Thrown by a handler when trying again cannot help. */
export class FinalDeliveryError extends Error {
  override name = "FinalDeliveryError";
}

/** What a worker learns about an event. The payload stays with the project. */
export type ClaimedOutboxEvent = Omit<OutboxEvent, "payload">;

/** Claims the oldest event that is due, so other workers leave it alone, and gives it to `deliver`. */
export async function deliverPendingOutbox(
  db: SqlExecutor,
  deliver: (event: ClaimedOutboxEvent) => Promise<void>,
  options: { leaseSeconds?: number } = {},
): Promise<{ delivered: number; failed: number }> {
  const claimed = await withUserContext(db, null, (tx) =>
    tx.query<Omit<OutboxRow, "payload"> & { claim_id: string }>(
      `SELECT id, event_id, project_id, topic, status, attempts, claim_id
       FROM kyron_claim_pending_outbox($1)`,
      [options.leaseSeconds ?? 60],
    ),
  );
  const row = claimed.rows[0];
  if (!row) return { delivered: 0, failed: 0 };

  let error: Error | null = null;
  try {
    await deliver(
      OutboxEventSchema.omit({ payload: true }).parse({
        id: row.id,
        eventId: row.event_id,
        projectId: row.project_id,
        topic: row.topic,
        status: row.status,
        attempts: row.attempts,
      }),
    );
  } catch (caught) {
    error = caught instanceof Error ? caught : new Error("Delivery failed");
  }
  const finished = await withUserContext(db, null, (tx) =>
    tx.query<{ status: string | null }>(`SELECT kyron_finish_outbox($1, $2, $3, $4) AS status`, [
      row.id,
      row.claim_id,
      error ? error.message : null,
      error instanceof FinalDeliveryError,
    ]),
  );
  // Without a status another worker has taken the event over.
  if (!finished.rows[0]?.status) return { delivered: 0, failed: 0 };
  return error ? { delivered: 0, failed: 1 } : { delivered: 1, failed: 0 };
}

/** The events that KYRON has given up on. */
export async function listFailedOutboxEvents(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<FailedOutboxEvent[]> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectManager(tx, projectId);
    const result = await tx.query<OutboxRow & { last_error: string | null }>(
      `SELECT id, event_id, project_id, topic, payload, status, attempts, last_error
       FROM outbox_events
       WHERE project_id = $1 AND status = 'failed'
       ORDER BY created_at, id
       LIMIT 100`,
      [projectId],
    );
    return result.rows.map((row) => ({ ...mapOutboxEvent(row), lastError: row.last_error }));
  });
}

/** Gives an event all its attempts again. False when the project has no such failed event. */
export async function replayFailedOutboxEvent(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  id: string,
): Promise<boolean> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectManager(tx, projectId);
    const result = await tx.query(
      `UPDATE outbox_events
       SET status = 'pending', attempts = 0, next_attempt_at = now()
       WHERE id = $1 AND project_id = $2 AND status = 'failed'
       RETURNING id`,
      [id, projectId],
    );
    return result.rows.length > 0;
  });
}

function mapOutboxEvent(row: OutboxRow): OutboxEvent {
  return OutboxEventSchema.parse({
    id: row.id,
    eventId: row.event_id,
    projectId: row.project_id,
    topic: row.topic,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
  });
}
