import { randomUUID } from "node:crypto";
import {
  type SchedulingDeliveryChannel,
  type SchedulingDeliveryRecord,
  SchedulingDeliveryRecordSchema,
  type SchedulingInboxItem,
  SchedulingInboxItemSchema,
  SchedulingResponseSchema,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

export interface CardDeliveryTransport {
  sendCard(params: {
    deliveryId: string;
    deliveryKey: string;
    requestId: string;
    projectId: string;
    recipientUserId: string;
    channel: SchedulingDeliveryChannel;
    requestVersion: number;
    title: string;
    status: string;
  }): Promise<{ externalMessageId: string | null }>;
}

interface DeliveryRow {
  id: string;
  request_id: string;
  project_id: string;
  recipient_user_id: string;
  channel: string;
  request_version: number;
  delivery_key: string;
  external_message_id: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  delivered_at: Date | string | null;
}

interface InboxRequestRow {
  id: string;
  project_id: string;
  organizer_id: string;
  title: string;
  slot_start: Date | string;
  slot_end: Date | string;
  participant_ids: string[];
  status: string;
  version: number;
  expires_at: Date | string;
  external_event_id: string | null;
}

interface ResponseRow {
  id: string;
  request_id: string;
  project_id: string;
  actor_user_id: string;
  request_version: number;
  action: string;
  reason: string | null;
  created_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapDelivery(row: DeliveryRow): SchedulingDeliveryRecord {
  return SchedulingDeliveryRecordSchema.parse({
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    recipientUserId: row.recipient_user_id,
    channel: row.channel,
    requestVersion: row.request_version,
    deliveryKey: row.delivery_key,
    externalMessageId: row.external_message_id,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    deliveredAt: row.delivered_at === null ? null : toIso(row.delivered_at),
  });
}

export async function enqueueSchedulingDeliveries(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  requestId: string,
  channels: readonly SchedulingDeliveryChannel[] = ["web_inbox", "discord_card"],
): Promise<SchedulingDeliveryRecord[]> {
  const uniqueChannels = Array.from(new Set(channels));
  return withUserContext(db, actorUserId, async (tx) => {
    const reqRes = await tx.query<{
      id: string;
      workspace_id: string;
      organizer_id: string;
      participant_ids: string[];
      version: number;
    }>(
      `SELECT id, workspace_id, organizer_id, participant_ids, version
       FROM scheduling_requests
       WHERE id = $1 AND project_id = $2`,
      [requestId, projectId],
    );
    const req = reqRes.rows[0];
    if (!req) throw new AccessDeniedError("Scheduling request not found or not accessible");

    const roleRes = await tx.query<{ role: string }>(
      `SELECT role FROM project_memberships
       WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [projectId, actorUserId],
    );
    const role = roleRes.rows[0]?.role;
    const isManager = role === "owner" || role === "maintainer";
    if (req.organizer_id !== actorUserId && !isManager) {
      throw new AccessDeniedError(
        "Only the organizer or a project manager can deliver scheduling cards",
      );
    }

    for (const recipientId of req.participant_ids) {
      for (const channel of uniqueChannels) {
        const deliveryKey = `${requestId}:v${req.version}:${recipientId}:${channel}`;
        await tx.query(
          `INSERT INTO scheduling_deliveries
             (id, workspace_id, project_id, request_id, recipient_user_id, channel, request_version, delivery_key, status, attempts)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', 0)
           ON CONFLICT (delivery_key) DO NOTHING`,
          [
            `sdel-${randomUUID()}`,
            req.workspace_id,
            projectId,
            requestId,
            recipientId,
            channel,
            req.version,
            deliveryKey,
          ],
        );
      }
    }

    const rows = await tx.query<DeliveryRow>(
      `SELECT id, request_id, project_id, recipient_user_id, channel, request_version,
              delivery_key, external_message_id, status, attempts, last_error, delivered_at
       FROM scheduling_deliveries
       WHERE project_id = $1 AND request_id = $2
       ORDER BY created_at ASC, id ASC`,
      [projectId, requestId],
    );
    return rows.rows.map(mapDelivery);
  });
}

const IN_FLIGHT_DELIVERIES = new Map<string, Promise<unknown>>();

export async function deliverPendingSchedulingCards(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  transport: CardDeliveryTransport,
  options?: { requestId?: string },
): Promise<{
  delivered: number;
  failed: number;
  skippedAlreadyDelivered: number;
  deliveries: SchedulingDeliveryRecord[];
}> {
  const lockKey = `${projectId}:${options?.requestId ?? "all"}`;
  const previous = IN_FLIGHT_DELIVERIES.get(lockKey) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() =>
      deliverPendingSchedulingCardsUnlocked(db, actorUserId, projectId, transport, options),
    );
  IN_FLIGHT_DELIVERIES.set(lockKey, run);
  try {
    return await run;
  } finally {
    if (IN_FLIGHT_DELIVERIES.get(lockKey) === run) {
      IN_FLIGHT_DELIVERIES.delete(lockKey);
    }
  }
}

async function deliverPendingSchedulingCardsUnlocked(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  transport: CardDeliveryTransport,
  options?: { requestId?: string },
): Promise<{
  delivered: number;
  failed: number;
  skippedAlreadyDelivered: number;
  deliveries: SchedulingDeliveryRecord[];
}> {
  const pendingRows = await withUserContext(db, actorUserId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const params: unknown[] = [projectId];
    let filter = "d.project_id = $1";
    if (options?.requestId) {
      params.push(options.requestId);
      filter += ` AND d.request_id = $${params.length}`;
    }

    const allRes = await tx.query<DeliveryRow & { req_title: string; req_status: string }>(
      `SELECT d.id, d.request_id, d.project_id, d.recipient_user_id, d.channel, d.request_version,
              d.delivery_key, d.external_message_id, d.status, d.attempts, d.last_error, d.delivered_at,
              r.title AS req_title, r.status AS req_status
       FROM scheduling_deliveries d
       JOIN scheduling_requests r ON r.id = d.request_id AND r.project_id = d.project_id
       WHERE ${filter} AND d.request_version = r.version
       ORDER BY d.created_at ASC, d.id ASC`,
      params,
    );
    return allRes.rows;
  });

  let delivered = 0;
  let failed = 0;
  let skippedAlreadyDelivered = 0;

  for (const row of pendingRows) {
    if (row.status === "delivered") {
      skippedAlreadyDelivered += 1;
      continue;
    }

    let sent: { externalMessageId: string | null };
    try {
      sent = await transport.sendCard({
        deliveryId: row.id,
        deliveryKey: row.delivery_key,
        requestId: row.request_id,
        projectId: row.project_id,
        recipientUserId: row.recipient_user_id,
        channel: row.channel as SchedulingDeliveryChannel,
        requestVersion: row.request_version,
        title: row.req_title,
        status: row.req_status,
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : "Delivery failed";
      await withUserContext(db, actorUserId, async (tx) => {
        await tx.query(
          `UPDATE scheduling_deliveries
           SET status = 'failed',
               attempts = attempts + 1,
               last_error = $3
           WHERE id = $1 AND project_id = $2 AND status <> 'delivered'`,
          [row.id, projectId, errMsg],
        );
      });
      failed += 1;
      continue;
    }

    const updatedCount = await withUserContext(db, actorUserId, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `UPDATE scheduling_deliveries
         SET status = 'delivered',
             external_message_id = $3,
             attempts = attempts + 1,
             last_error = NULL,
             delivered_at = now()
         WHERE id = $1 AND project_id = $2 AND status <> 'delivered'
         RETURNING id`,
        [row.id, projectId, sent.externalMessageId],
      );
      return res.rows.length;
    });
    if (updatedCount > 0) {
      delivered += 1;
    } else {
      skippedAlreadyDelivered += 1;
    }
  }

  const finalDeliveries = await withUserContext(db, actorUserId, async (tx) => {
    const params: unknown[] = [projectId];
    let filter = "project_id = $1";
    if (options?.requestId) {
      params.push(options.requestId);
      filter += ` AND request_id = $${params.length}`;
    }
    const res = await tx.query<DeliveryRow>(
      `SELECT id, request_id, project_id, recipient_user_id, channel, request_version,
              delivery_key, external_message_id, status, attempts, last_error, delivered_at
       FROM scheduling_deliveries
       WHERE ${filter}
       ORDER BY created_at ASC, id ASC`,
      params,
    );
    return res.rows.map(mapDelivery);
  });

  return { delivered, failed, skippedAlreadyDelivered, deliveries: finalDeliveries };
}

export async function listUserSchedulingInbox(
  db: SqlExecutor,
  userId: string,
  options?: { projectId?: string },
): Promise<SchedulingInboxItem[]> {
  return withUserContext(db, userId, async (tx) => {
    const params: unknown[] = [userId];
    let filter = "($1 = ANY(participant_ids) OR organizer_id = $1)";
    if (options?.projectId) {
      params.push(options.projectId);
      filter += ` AND project_id = $${params.length}`;
    }

    const reqRes = await tx.query<InboxRequestRow>(
      `SELECT id, project_id, organizer_id, title, slot_start, slot_end,
              participant_ids, status, version, expires_at, external_event_id
       FROM scheduling_requests
       WHERE ${filter}
       ORDER BY created_at DESC, id ASC`,
      params,
    );

    const items: SchedulingInboxItem[] = [];
    for (const req of reqRes.rows) {
      const respRes = await tx.query<ResponseRow>(
        `SELECT id, request_id, project_id, actor_user_id, request_version, action, reason, created_at
         FROM scheduling_responses
         WHERE project_id = $1 AND request_id = $2 AND actor_user_id = $3
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.project_id, req.id, userId],
      );
      const myRespRow = respRes.rows[0];
      const myResponse = myRespRow
        ? SchedulingResponseSchema.parse({
            id: myRespRow.id,
            requestId: myRespRow.request_id,
            projectId: myRespRow.project_id,
            actorUserId: myRespRow.actor_user_id,
            requestVersion: myRespRow.request_version,
            action: myRespRow.action,
            reason: myRespRow.reason,
            createdAt: toIso(myRespRow.created_at),
          })
        : null;

      const delivRes = await tx.query<DeliveryRow>(
        `SELECT id, request_id, project_id, recipient_user_id, channel, request_version,
                delivery_key, external_message_id, status, attempts, last_error, delivered_at
         FROM scheduling_deliveries
         WHERE project_id = $1 AND request_id = $2 AND recipient_user_id = $3
         ORDER BY created_at ASC, id ASC`,
        [req.project_id, req.id, userId],
      );

      const isParticipant = req.participant_ids.includes(userId);
      const hasRespondedCurrentVersion =
        myResponse !== null && myResponse.requestVersion === req.version;

      items.push(
        SchedulingInboxItemSchema.parse({
          requestId: req.id,
          projectId: req.project_id,
          title: req.title,
          organizerId: req.organizer_id,
          slotStart: toIso(req.slot_start),
          slotEnd: toIso(req.slot_end),
          status: req.status,
          version: req.version,
          expiresAt: toIso(req.expires_at),
          externalEventId: req.external_event_id,
          role: isParticipant ? "participant" : "organizer",
          myResponse,
          needsAction: isParticipant && req.status === "pending" && !hasRespondedCurrentVersion,
          deliveries: delivRes.rows.map(mapDelivery),
        }),
      );
    }

    return items;
  });
}
