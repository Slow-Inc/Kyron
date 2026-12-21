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

export async function deliverPendingOutbox(
  db: SqlExecutor,
  deliver: (event: OutboxEvent) => Promise<void>,
  options: { leaseSeconds?: number } = {},
): Promise<{ delivered: number; failed: number }> {
  const leaseSeconds = options.leaseSeconds ?? 60;
  const claimed = await withUserContext(db, null, (tx) =>
    tx.query<OutboxRow>(
      `SELECT id, event_id, project_id, topic, payload, status, attempts
       FROM kyron_claim_pending_outbox($1)`,
      [leaseSeconds],
    ),
  );

  let delivered = 0;
  let failed = 0;

  for (const row of claimed.rows) {
    const event = OutboxEventSchema.parse({
      id: row.id,
      eventId: row.event_id,
      projectId: row.project_id,
      topic: row.topic,
      payload: row.payload,
      status: row.status,
      attempts: row.attempts,
    });

    try {
      await deliver(event);
      const marked = await withUserContext(db, null, (tx) =>
        tx.query<{ marked: boolean }>(`SELECT kyron_mark_outbox_delivered($1) AS marked`, [
          event.id,
        ]),
      );
      if (marked.rows[0]?.marked) {
        delivered += 1;
      }
    } catch {
      await withUserContext(db, null, (tx) =>
        tx.query(`SELECT kyron_record_outbox_attempt($1)`, [event.id]),
      );
      failed += 1;
    }
  }

  return { delivered, failed };
}
