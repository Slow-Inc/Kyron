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

/** Longer than a send takes, even when Discord makes the bot wait. */
const CARD_LEASE_SECONDS = 120;

type ClaimedCard = DeliveryRow & { req_title: string; req_status: string };

/** Sends a card that this process has claimed, and records how it went. */
async function sendClaimedCard(
  db: SqlExecutor,
  transport: CardDeliveryTransport,
  card: ClaimedCard,
): Promise<"delivered" | "failed" | "taken over"> {
  let externalMessageId: string | null = null;
  let error: string | null = null;
  try {
    const sent = await transport.sendCard({
      deliveryId: card.id,
      deliveryKey: card.delivery_key,
      requestId: card.request_id,
      projectId: card.project_id,
      recipientUserId: card.recipient_user_id,
      channel: card.channel as SchedulingDeliveryChannel,
      requestVersion: card.request_version,
      title: card.req_title,
      status: card.req_status,
    });
    externalMessageId = sent.externalMessageId;
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Delivery failed";
  }
  return finishCard(db, card, externalMessageId, error);
}

async function finishCard(
  db: SqlExecutor,
  { id, attempts }: { id: string; attempts: number },
  externalMessageId: string | null,
  error: string | null,
): Promise<"delivered" | "failed" | "taken over"> {
  const finished = await withUserContext(db, null, (tx) =>
    tx.query<{ status: "delivered" | "failed" | null }>(
      `SELECT kyron_finish_card($1, $2, $3, $4) AS status`,
      [id, attempts, externalMessageId, error],
    ),
  );
  return finished.rows[0]?.status ?? "taken over";
}

const CLAIMED_CARD = `d.id, d.request_id, d.project_id, d.recipient_user_id, d.channel, d.request_version,
              d.delivery_key, d.external_message_id, d.status, d.attempts, d.last_error, d.delivered_at,
              r.title AS req_title, r.status AS req_status`;

/** For the worker: sends the cards of every project that are due for another try. */
export async function deliverDueSchedulingCards(
  db: SqlExecutor,
  transport: CardDeliveryTransport,
): Promise<{ delivered: number; failed: number }> {
  const claimed = await withUserContext(db, null, (tx) =>
    tx.query<{ id: string; recipient_user_id: string; attempts: number }>(
      `SELECT id, recipient_user_id, attempts FROM kyron_claim_due_cards($1)`,
      [CARD_LEASE_SECONDS],
    ),
  );
  let delivered = 0;
  let failed = 0;
  for (const { id, recipient_user_id: recipientId, attempts } of claimed.rows) {
    const found = await withUserContext(db, recipientId, (tx) =>
      tx.query<ClaimedCard>(
        `SELECT ${CLAIMED_CARD}
         FROM scheduling_deliveries d
         JOIN scheduling_requests r ON r.id = d.request_id AND r.project_id = d.project_id
         WHERE d.id = $1`,
        [id],
      ),
    );
    const card = found.rows[0];
    const result = card
      ? await sendClaimedCard(db, transport, { ...card, attempts })
      : await finishCard(db, { id, attempts }, null, "The recipient left the project");
    if (result === "delivered") delivered += 1;
    if (result === "failed") failed += 1;
  }
  return { delivered, failed };
}

/** Sends the cards of a project now, whatever happened to them before. */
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

    const allRes = await tx.query<ClaimedCard>(
      `SELECT ${CLAIMED_CARD}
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

    // The worker, or another click, may be sending this card right now. After the last automatic
    // attempt a person asks for a new start.
    const claimed = await withUserContext(db, actorUserId, (tx) =>
      tx.query<{ attempts: number }>(
        `UPDATE scheduling_deliveries
         SET attempts = CASE WHEN attempts >= kyron_max_job_attempts() THEN 1 ELSE attempts + 1 END,
             claimed_until = now() + make_interval(secs => $3),
             next_attempt_at = now() + kyron_job_retry_delay(
               CASE WHEN attempts >= kyron_max_job_attempts() THEN 1 ELSE attempts + 1 END)
         WHERE id = $1 AND project_id = $2 AND status <> 'delivered'
           AND (claimed_until IS NULL OR claimed_until <= now())
         RETURNING attempts`,
        [row.id, projectId, CARD_LEASE_SECONDS],
      ),
    );
    const attempt = claimed.rows[0];
    if (!attempt) continue;
    const result = await sendClaimedCard(db, transport, { ...row, attempts: attempt.attempts });
    if (result === "delivered") delivered += 1;
    if (result === "failed") failed += 1;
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
