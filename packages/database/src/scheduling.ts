import { randomUUID } from "node:crypto";
import {
  type CreateSchedulingRequest,
  currentSchedulingStatus,
  NEEDS_NEW_TIME,
  type RescheduleRequest,
  type RespondSchedulingCardRequest,
  type SchedulingRequestRecord,
  SchedulingRequestSchema,
  type SchedulingResponseRecord,
  SchedulingResponseSchema,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import type { FreeBusyProvider } from "./availability.ts";
import {
  assertActiveCalendarCredentials,
  type CalendarTokenRefresher,
} from "./calendar-connections.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { requireProjectManager } from "./project-helpers.ts";

interface SchedulingRequestRow {
  id: string;
  workspace_id: string;
  project_id: string;
  organizer_id: string;
  title: string;
  slot_start: Date | string;
  slot_end: Date | string;
  participant_ids: string[];
  status: string;
  version: number;
  expires_at: Date | string;
  booking_key: string;
  external_event_id: string | null;
  /** Only loaded for booking. */
  booking_account_email?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface SchedulingResponseRow {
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

function mapResponse(row: SchedulingResponseRow): SchedulingResponseRecord {
  return SchedulingResponseSchema.parse({
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    actorUserId: row.actor_user_id,
    requestVersion: row.request_version,
    action: row.action,
    reason: row.reason,
    createdAt: toIso(row.created_at),
  });
}

function mapRequest(
  row: SchedulingRequestRow,
  responses: readonly SchedulingResponseRecord[],
): SchedulingRequestRecord {
  return SchedulingRequestSchema.parse({
    id: row.id,
    projectId: row.project_id,
    organizerId: row.organizer_id,
    title: row.title,
    slotStart: toIso(row.slot_start),
    slotEnd: toIso(row.slot_end),
    participantIds: Array.isArray(row.participant_ids) ? row.participant_ids : [],
    status: row.status,
    version: row.version,
    expiresAt: toIso(row.expires_at),
    bookingKey: row.booking_key,
    externalEventId: row.external_event_id,
    responses: [...responses],
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

async function loadRequestResponses(
  tx: SqlExecutor,
  projectId: string,
  requestId: string,
): Promise<SchedulingResponseRecord[]> {
  const res = await tx.query<SchedulingResponseRow>(
    `SELECT id, request_id, project_id, actor_user_id, request_version, action, reason, created_at
     FROM scheduling_responses
     WHERE project_id = $1 AND request_id = $2
     ORDER BY created_at ASC, id ASC`,
    [projectId, requestId],
  );
  return res.rows.map(mapResponse);
}

/** Without `now`, a past time is accepted. Only sample and restored data need that. */
function assertMeetingTime(
  input: Pick<CreateSchedulingRequest, "slotStart" | "slotEnd" | "expiresAt">,
  now?: () => Date,
): void {
  const slotStartMs = Date.parse(input.slotStart);
  const slotEndMs = Date.parse(input.slotEnd);
  const expiresAtMs = Date.parse(input.expiresAt);
  if (Number.isNaN(slotStartMs) || Number.isNaN(slotEndMs) || slotEndMs <= slotStartMs) {
    throw new ValidationError("slotEnd must be strictly after slotStart");
  }
  if (Number.isNaN(expiresAtMs)) {
    throw new ValidationError("Invalid expiresAt timestamp");
  }
  if (!now) return;
  const nowMs = now().getTime();
  if (slotStartMs <= nowMs) throw new ValidationError("slotStart must be in the future");
  if (expiresAtMs <= nowMs) throw new ValidationError("expiresAt must be in the future");
  if (expiresAtMs > slotStartMs) {
    throw new ValidationError("expiresAt must not be after slotStart");
  }
}

export async function createSchedulingRequest(
  db: SqlExecutor,
  organizerUserId: string,
  projectId: string,
  input: CreateSchedulingRequest,
  options?: { now?: () => Date },
): Promise<SchedulingRequestRecord> {
  assertMeetingTime(input, options?.now);

  const participantIds = Array.from(new Set(input.participantIds.map((id) => id.trim())));
  if (participantIds.length === 0) {
    throw new ValidationError("At least one participant is required");
  }

  return withUserContext(db, organizerUserId, async (tx) => {
    const projRes = await tx.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM projects WHERE id = $1`,
      [projectId],
    );
    const project = projRes.rows[0];
    if (!project) throw new AccessDeniedError("Project not found or not accessible");

    // Only editors (owner/maintainer/member) can organize scheduling requests.
    const roleRes = await tx.query<{ role: string }>(
      `SELECT role FROM project_memberships
       WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [projectId, organizerUserId],
    );
    const role = roleRes.rows[0]?.role;
    if (!role || role === "viewer") {
      throw new AccessDeniedError("Insufficient permissions to create scheduling requests");
    }

    for (const participantId of participantIds) {
      const memRes = await tx.query<{ user_id: string }>(
        `SELECT user_id FROM project_memberships
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [projectId, participantId],
      );
      if (memRes.rows.length === 0) {
        throw new ValidationError(`Participant is not an active project member: ${participantId}`);
      }
    }

    const requestId = `sreq-${randomUUID()}`;
    const bookingKey = `book-${randomUUID()}`;
    const inserted = await tx.query<SchedulingRequestRow>(
      `INSERT INTO scheduling_requests
         (id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
          participant_ids, status, version, expires_at, booking_key)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, 'pending', 1, $9::timestamptz, $10)
       RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                 participant_ids, status, version, expires_at, booking_key, external_event_id,
                 created_at, updated_at`,
      [
        requestId,
        project.workspace_id,
        projectId,
        organizerUserId,
        input.title.trim(),
        input.slotStart,
        input.slotEnd,
        participantIds,
        input.expiresAt,
        bookingKey,
      ],
    );

    const row = inserted.rows[0];
    if (!row) throw new AccessDeniedError("Unable to create scheduling request");
    return mapRequest(row, []);
  });
}

/**
 * Proposes a new time for a request that has no meeting yet, and asks everyone again. With
 * `booking` it first looks for an event whose reply from the calendar was lost.
 */
export async function rescheduleRequest(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  requestId: string,
  input: RescheduleRequest,
  now: () => Date = () => new Date(),
  booking?: BookingOptions,
): Promise<SchedulingRequestRecord> {
  assertMeetingTime(input, now);
  /** Locks the request, and refuses when it cannot get a new time. */
  const lock = async (tx: SqlExecutor): Promise<SchedulingRequestRow> => {
    const found = await tx.query<SchedulingRequestRow>(
      `SELECT id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
              participant_ids, status, version, expires_at, booking_key, external_event_id,
              booking_account_email, created_at, updated_at
       FROM scheduling_requests
       WHERE id = $1 AND project_id = $2
       FOR UPDATE`,
      [requestId, projectId],
    );
    const req = found.rows[0];
    if (!req) throw new AccessDeniedError("Scheduling request not found or not accessible");
    if (req.organizer_id !== actorUserId) await requireProjectManager(tx, projectId);

    const status = currentSchedulingStatus(mapRequest(req, []), now().getTime());
    if (!NEEDS_NEW_TIME.includes(status)) {
      throw new ConflictError(`A request in status '${req.status}' does not need a new time`);
    }
    if (input.expectedVersion !== req.version) {
      throw new ConflictError(
        `Stale scheduling request version (expected ${req.version}, got ${input.expectedVersion})`,
      );
    }
    return req;
  };
  const move = (triedAccount: SchedulingRequestRow["booking_account_email"]) =>
    withUserContext(db, actorUserId, async (tx) => {
      const req = await lock(tx);
      if (req.booking_account_email !== triedAccount) {
        throw new ConflictError("Somebody is booking this request right now");
      }
      await assertAllAreMembers(tx, req);
      // A new booking key, so that booking never finds an event of the old time.
      const updated = await tx.query<SchedulingRequestRow>(
        `UPDATE scheduling_requests
       SET slot_start = $3::timestamptz, slot_end = $4::timestamptz, expires_at = $5::timestamptz,
           status = 'pending', version = version + 1, booking_key = $6,
           booking_account_email = NULL, updated_at = now()
       WHERE id = $1 AND project_id = $2
       RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                 participant_ids, status, version, expires_at, booking_key, external_event_id,
                 created_at, updated_at`,
        [
          requestId,
          projectId,
          input.slotStart,
          input.slotEnd,
          input.expiresAt,
          `book-${randomUUID()}`,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new AccessDeniedError("Unable to change the scheduling request");
      return mapRequest(row, await loadRequestResponses(tx, projectId, requestId));
    });
  return oneBookingAtATime(projectId, requestId, async () => {
    const { booking_account_email: triedAccount } = await withUserContext(db, actorUserId, lock);
    // The reply to that try may have been lost, whatever happened to the request since then.
    if (triedAccount) {
      if (!booking) {
        throw new UncertainBookingError(
          "Set up the calendar again first; it may have this meeting",
        );
      }
      const loaded = await loadForBooking(db, actorUserId, projectId, requestId);
      const calendar = await openOrganizerCalendar(db, actorUserId, loaded.req, booking);
      const event = await findLostEvent(loaded, calendar, booking);
      if (event?.eventId) {
        await saveBooked(db, actorUserId, loaded, event.eventId);
        throw new ConflictError("This meeting is already booked in the calendar");
      }
    }
    return move(triedAccount);
  });
}

export async function respondToSchedulingCard(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  requestId: string,
  input: RespondSchedulingCardRequest,
  options?: { now?: () => Date },
): Promise<{ request: SchedulingRequestRecord; response: SchedulingResponseRecord }> {
  const trimmedReason = input.reason?.trim() || null;
  if (input.action === "decline" && !trimmedReason) {
    throw new ValidationError("Declining a scheduling card requires a reason");
  }

  const nowMs = (options?.now ? options.now() : new Date()).getTime();
  if (Number.isNaN(nowMs)) {
    throw new ValidationError("Invalid reference timestamp");
  }

  return withUserContext(db, actorUserId, async (tx) => {
    const reqRes = await tx.query<SchedulingRequestRow>(
      `SELECT id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
              participant_ids, status, version, expires_at, booking_key, external_event_id,
              created_at, updated_at
       FROM scheduling_requests
       WHERE id = $1 AND project_id = $2
       FOR UPDATE`,
      [requestId, projectId],
    );
    const req = reqRes.rows[0];
    if (!req) throw new AccessDeniedError("Scheduling request not found or not accessible");

    // 1. Actor binding: only invited participants may respond to this card.
    if (!req.participant_ids.includes(actorUserId)) {
      throw new AccessDeniedError("Only invited participants can respond to this scheduling card");
    }

    // 2. Expiry binding: expired cards cannot update the request (server clock only).
    const expiresMs = Date.parse(toIso(req.expires_at));
    if (req.status === "expired" || nowMs > expiresMs) {
      throw new ConflictError("Scheduling card has expired");
    }

    // 3. Status guard: only pending requests accept card responses.
    if (req.status !== "pending") {
      throw new ConflictError(
        `Scheduling request cannot accept responses in status '${req.status}'`,
      );
    }

    // 4. Version binding: stale versions cannot update the request.
    if (input.expectedVersion !== req.version) {
      throw new ConflictError(
        `Stale scheduling card version (expected ${req.version}, got ${input.expectedVersion})`,
      );
    }

    // 5. Replay protection: actor cannot respond twice to the same version, nor reuse an idempotencyKey.
    const responseKey = input.idempotencyKey?.trim()
      ? `${projectId}:${requestId}:${input.idempotencyKey.trim()}`
      : `${requestId}:v${req.version}:${actorUserId}`;
    const existingResp = await tx.query<{ id: string }>(
      `SELECT id FROM scheduling_responses
       WHERE (request_id = $1 AND request_version = $2 AND actor_user_id = $3)
          OR response_key = $4`,
      [requestId, req.version, actorUserId, responseKey],
    );
    if (existingResp.rows.length > 0) {
      throw new ConflictError("Duplicate or replayed scheduling card response rejected");
    }

    const responseId = `sresp-${randomUUID()}`;
    let responseRow: SchedulingResponseRow | undefined;
    try {
      const insertedResp = await tx.query<SchedulingResponseRow>(
        `INSERT INTO scheduling_responses
           (id, workspace_id, project_id, request_id, actor_user_id, request_version, action, reason, response_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, request_id, project_id, actor_user_id, request_version, action, reason, created_at`,
        [
          responseId,
          req.workspace_id,
          projectId,
          requestId,
          actorUserId,
          req.version,
          input.action,
          trimmedReason,
          responseKey,
        ],
      );
      responseRow = insertedResp.rows[0];
    } catch (error: unknown) {
      const pgCode = (error as { code?: string } | null)?.code;
      if (pgCode === "23505") {
        throw new ConflictError("Duplicate or replayed scheduling card response rejected");
      }
      throw error;
    }
    if (!responseRow) throw new AccessDeniedError("Unable to record scheduling response");

    const allResponses = await loadRequestResponses(tx, projectId, requestId);
    const versionResponses = allResponses.filter((r) => r.requestVersion === req.version);

    let nextStatus = req.status;
    let nextVersion = req.version;

    if (input.action === "decline") {
      nextStatus = "declined";
      nextVersion = req.version + 1;
    } else if (input.action === "discuss") {
      nextStatus = "discuss";
      nextVersion = req.version + 1;
    } else {
      const acceptedActors = new Set(
        versionResponses.filter((r) => r.action === "accept").map((r) => r.actorUserId),
      );
      const everyoneAccepted = req.participant_ids.every((pid) => acceptedActors.has(pid));
      if (everyoneAccepted) {
        nextStatus = "approved";
        nextVersion = req.version + 1;
      } else {
        nextStatus = "pending";
      }
    }

    const updatedReq = await tx.query<SchedulingRequestRow>(
      `UPDATE scheduling_requests
       SET status = $3,
           version = $4,
           updated_at = now()
       WHERE id = $1 AND project_id = $2 AND status = 'pending' AND version = $5
       RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                 participant_ids, status, version, expires_at, booking_key, external_event_id,
                 created_at, updated_at`,
      [requestId, projectId, nextStatus, nextVersion, req.version],
    );
    const updatedRow = updatedReq.rows[0];
    if (!updatedRow) {
      throw new ConflictError("Scheduling request was concurrently modified; please retry");
    }

    return {
      request: mapRequest(updatedRow, allResponses),
      response: mapResponse(responseRow),
    };
  });
}

export async function listSchedulingRequests(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<SchedulingRequestRecord[]> {
  return withUserContext(db, userId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const reqRes = await tx.query<SchedulingRequestRow>(
      `SELECT id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
              participant_ids, status, version, expires_at, booking_key, external_event_id,
              created_at, updated_at
       FROM scheduling_requests
       WHERE project_id = $1
       ORDER BY created_at DESC, id ASC`,
      [projectId],
    );

    const out: SchedulingRequestRecord[] = [];
    for (const row of reqRes.rows) {
      const responses = await loadRequestResponses(tx, projectId, row.id);
      out.push(mapRequest(row, responses));
    }
    return out;
  });
}

export interface CalendarBookingProvider {
  findEventByBookingKey(params: {
    organizerEmail: string;
    accessToken: string;
    bookingKey: string;
  }): Promise<{ found: boolean; eventId?: string; isDeleted?: boolean }>;
  createEvent(params: {
    organizerEmail: string;
    accessToken: string;
    bookingKey: string;
    title: string;
    slotStart: string;
    slotEnd: string;
    attendeeEmails: readonly string[];
  }): Promise<{ eventId: string }>;
}

export type BookSchedulingOutcome =
  | {
      outcome: "booked" | "already_booked" | "reconciled";
      request: SchedulingRequestRecord;
      externalEventId: string;
    }
  | {
      outcome: "conflict";
      request: SchedulingRequestRecord;
      /** The people who are busy. Empty when the event was deleted in the calendar. */
      conflictingParticipants: string[];
      reason: string;
    }
  | {
      /** Nothing changed: the same request can be booked once these calendars can be read. */
      outcome: "calendar_unavailable";
      request: SchedulingRequestRecord;
      unreadableParticipants: string[];
    };

export class UncertainBookingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UncertainBookingError";
  }
}

const IN_FLIGHT_BOOKINGS = new Map<string, Promise<unknown>>();

/** Waits for whatever else is booking or moving this request. */
async function oneBookingAtATime<T>(
  projectId: string,
  requestId: string,
  action: () => Promise<T>,
): Promise<T> {
  const lockKey = `${projectId}:${requestId}`;
  const previous = IN_FLIGHT_BOOKINGS.get(lockKey) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(action);
  IN_FLIGHT_BOOKINGS.set(lockKey, run);
  try {
    return await run;
  } finally {
    if (IN_FLIGHT_BOOKINGS.get(lockKey) === run) {
      IN_FLIGHT_BOOKINGS.delete(lockKey);
    }
  }
}

export interface BookingOptions {
  encryptionSecret: string;
  freeBusyProvider: FreeBusyProvider;
  bookingProvider: CalendarBookingProvider;
  refreshCalendarTokens?: CalendarTokenRefresher;
  now?: () => Date;
}

export function bookApprovedSchedulingRequest(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  requestId: string,
  options: BookingOptions,
): Promise<BookSchedulingOutcome> {
  return oneBookingAtATime(projectId, requestId, () =>
    bookApprovedSchedulingRequestUnlocked(db, actorUserId, projectId, requestId, options),
  );
}

interface LoadedBooking {
  req: SchedulingRequestRow;
  responses: SchedulingResponseRecord[];
  attendeeEmails: string[];
}
type ActiveCalendar = Awaited<ReturnType<typeof assertActiveCalendarCredentials>>;

/** The request, for its organizer or a project manager only. */
function loadForBooking(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  requestId: string,
): Promise<LoadedBooking> {
  return withUserContext(db, actorUserId, async (tx) => {
    const reqRes = await tx.query<SchedulingRequestRow>(
      `SELECT id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
              participant_ids, status, version, expires_at, booking_key, external_event_id,
              booking_account_email, created_at, updated_at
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
      throw new AccessDeniedError("Only the organizer or a project manager can book this request");
    }

    const responses = await loadRequestResponses(tx, projectId, requestId);
    const emailsRes = await tx.query<{ id: string; email: string }>(
      `SELECT id, email FROM users WHERE id = ANY($1::text[])`,
      [req.participant_ids],
    );
    const attendeeEmails = emailsRes.rows.map((r) => r.email);
    return { req, responses, attendeeEmails };
  });
}

async function areMembers(
  tx: SqlExecutor,
  projectId: string,
  userIds: readonly string[],
): Promise<boolean> {
  const people = new Set(userIds);
  const members = await tx.query<{ user_id: string }>(
    `SELECT DISTINCT user_id FROM project_memberships
     WHERE project_id = $1 AND user_id = ANY($2::text[]) AND revoked_at IS NULL`,
    [projectId, [...people]],
  );
  return members.rows.length === people.size;
}

/** Nobody who left the project gets an invitation. Look for the event of an earlier try first. */
async function assertAllAreMembers(tx: SqlExecutor, req: SchedulingRequestRow): Promise<void> {
  if (!(await areMembers(tx, req.project_id, [req.organizer_id, ...req.participant_ids]))) {
    throw new ConflictError("Somebody in this request has left the project; create a new request");
  }
}

/** The calendar that holds the event, while its owner is in the project. */
async function openOrganizerCalendar(
  db: SqlExecutor,
  actorUserId: string,
  req: SchedulingRequestRow,
  options: BookingOptions,
): Promise<ActiveCalendar> {
  const isMember = await withUserContext(db, actorUserId, (tx) =>
    areMembers(tx, req.project_id, [req.organizer_id]),
  );
  if (!isMember) {
    throw new ConflictError(
      "The organizer has left the project; their calendar may already have this meeting",
    );
  }
  return assertActiveCalendarCredentials(
    db,
    req.organizer_id,
    options.encryptionSecret,
    "google_calendar",
    options.refreshCalendarTokens,
    options.now,
  ).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) {
      if (!req.booking_account_email) throw error;
      throw new UncertainBookingError(
        "Connect the organizer's calendar again first, because it may have this meeting already",
      );
    }
    throw new UncertainBookingError("Unable to reach the organizer's calendar; retry later");
  });
}

async function saveBooked(
  db: SqlExecutor,
  actorUserId: string,
  { req, responses }: LoadedBooking,
  eventId: string,
): Promise<SchedulingRequestRecord> {
  return withUserContext(db, actorUserId, async (tx) => {
    const updated = await tx.query<SchedulingRequestRow>(
      `UPDATE scheduling_requests
       SET status = 'booked',
           external_event_id = $3,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND project_id = $2 AND status <> 'booked' AND booking_key = $4
       RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                 participant_ids, status, version, expires_at, booking_key, external_event_id,
                 created_at, updated_at`,
      [req.id, req.project_id, eventId, req.booking_key],
    );
    const row = updated.rows[0];
    if (!row) throw new ConflictError("Scheduling request was concurrently booked or modified");
    return mapRequest(row, responses);
  });
}

async function saveConflict(
  db: SqlExecutor,
  actorUserId: string,
  { req, responses }: LoadedBooking,
  isDeleted = false,
): Promise<SchedulingRequestRecord> {
  return withUserContext(db, actorUserId, async (tx) => {
    // The account of an earlier try stays, unless its event is known to be gone.
    const updated = await tx.query<SchedulingRequestRow>(
      `UPDATE scheduling_requests
       SET status = 'conflict',
           booking_account_email = CASE WHEN $3::boolean THEN NULL ELSE booking_account_email END,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND project_id = $2 AND status = 'approved'
       RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                 participant_ids, status, version, expires_at, booking_key, external_event_id,
                 created_at, updated_at`,
      [req.id, req.project_id, isDeleted],
    );
    const row = updated.rows[0];
    if (!row) throw new ConflictError("Scheduling request was concurrently booked or modified");
    return mapRequest(row, responses);
  });
}

/** Remembers the account before the event is created in it, because the reply may get lost. */
async function rememberBookingAccount(
  db: SqlExecutor,
  actorUserId: string,
  { req, ...rest }: LoadedBooking,
  accountEmail: string,
): Promise<LoadedBooking> {
  const updated = await withUserContext(db, actorUserId, (tx) =>
    tx.query<{ id: string }>(
      `UPDATE scheduling_requests SET booking_account_email = $3
       WHERE id = $1 AND project_id = $2 AND status = 'approved' AND booking_key = $4
         AND (booking_account_email IS NULL OR booking_account_email = $3)
       RETURNING id`,
      [req.id, req.project_id, accountEmail, req.booking_key],
    ),
  );
  if (updated.rows.length === 0) {
    throw new ConflictError("Scheduling request was concurrently booked or modified");
  }
  return { ...rest, req: { ...req, booking_account_email: accountEmail } };
}

/** Looks for the event of an earlier try, whose reply never arrived. Null when there is none. */
async function findLostEvent(
  { req }: LoadedBooking,
  calendar: ActiveCalendar,
  options: BookingOptions,
): Promise<{ eventId?: string; isDeleted?: boolean } | null> {
  if (!req.booking_account_email) return null;
  if (req.booking_account_email !== calendar.connection.accountEmail) {
    throw new UncertainBookingError(
      "Connect the Google account of the earlier try again, because it may have this meeting already",
    );
  }
  try {
    const { found, eventId, isDeleted } = await options.bookingProvider.findEventByBookingKey({
      organizerEmail: calendar.connection.accountEmail,
      accessToken: calendar.tokens.accessToken,
      bookingKey: req.booking_key,
    });
    return (found && eventId) || isDeleted ? { eventId, isDeleted } : null;
  } catch {
    throw new UncertainBookingError(
      "Unable to reconcile booking key with calendar provider; retry safely later",
    );
  }
}

/** Saves what happened to the event of an earlier try, if there is one. */
async function findLostBooking(
  db: SqlExecutor,
  actorUserId: string,
  loaded: LoadedBooking,
  calendar: ActiveCalendar,
  options: BookingOptions,
): Promise<BookSchedulingOutcome | null> {
  const event = await findLostEvent(loaded, calendar, options);
  if (event?.eventId) {
    return {
      outcome: "reconciled",
      request: await saveBooked(db, actorUserId, loaded, event.eventId),
      externalEventId: event.eventId,
    };
  }
  if (event?.isDeleted) {
    return {
      outcome: "conflict",
      request: await saveConflict(db, actorUserId, loaded, true),
      conflictingParticipants: [],
      reason: "The event was deleted in the calendar",
    };
  }
  return null;
}

async function bookApprovedSchedulingRequestUnlocked(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  requestId: string,
  options: BookingOptions,
): Promise<BookSchedulingOutcome> {
  // 1. Load request, verify organizer/manager permission, and check status.
  const loaded = await loadForBooking(db, actorUserId, projectId, requestId);
  const { req, responses, attendeeEmails } = loaded;

  // Idempotent return if already booked.
  if (req.status === "booked" && req.external_event_id) {
    return {
      outcome: "already_booked",
      request: mapRequest(req, responses),
      externalEventId: req.external_event_id,
    };
  }

  if (req.status !== "approved") {
    throw new ConflictError(
      `Only approved scheduling requests can be booked (current status: ${req.status})`,
    );
  }

  const slotStartIso = toIso(req.slot_start);
  const slotEndIso = toIso(req.slot_end);
  const slotStartMs = Date.parse(slotStartIso);
  const slotEndMs = Date.parse(slotEndIso);
  const assertCanBook = async () => {
    await withUserContext(db, actorUserId, (tx) => assertAllAreMembers(tx, req));
    const nowMs = (options.now ? options.now() : new Date()).getTime();
    if (nowMs > Date.parse(toIso(req.expires_at))) {
      throw new ConflictError("Scheduling request has expired and cannot be booked");
    }
    if (nowMs >= slotStartMs) {
      throw new ConflictError("The meeting time has already begun");
    }
  };

  // 2. Look for the event of an earlier try BEFORE anything else, even when the request has
  // expired or somebody has left: the reply may have been lost. This prevents duplicates.
  if (!req.booking_account_email) await assertCanBook();
  const organizerCreds = await openOrganizerCalendar(db, actorUserId, req, options);
  const lostBooking = await findLostBooking(db, actorUserId, loaded, organizerCreds, options);
  if (lostBooking) return lostBooking;

  await assertCanBook();

  // 3. Recheck free/busy availability for organizer and every participant right before booking.
  const checkCalendar = async (participantId: string): Promise<"free" | "busy" | "unreadable"> => {
    try {
      const creds =
        participantId === req.organizer_id
          ? organizerCreds
          : await assertActiveCalendarCredentials(
              db,
              participantId,
              options.encryptionSecret,
              "google_calendar",
              options.refreshCalendarTokens,
              options.now,
            );
      const lookup = await options.freeBusyProvider.getBusyIntervals({
        userId: participantId,
        accountEmail: creds.connection.accountEmail,
        accessToken: creds.tokens.accessToken,
        windowStart: slotStartIso,
        windowEnd: slotEndIso,
      });
      if (!lookup.ok) return "unreadable";
      const isBusy = lookup.busy.some((block) => {
        const bStart = Date.parse(block.start);
        const bEnd = Date.parse(block.end);
        return (
          !Number.isNaN(bStart) && !Number.isNaN(bEnd) && slotStartMs < bEnd && slotEndMs > bStart
        );
      });
      return isBusy ? "busy" : "free";
    } catch {
      return "unreadable";
    }
  };
  const attendeesToRecheck = Array.from(new Set([req.organizer_id, ...req.participant_ids]));
  const checks = await Promise.all(attendeesToRecheck.map(checkCalendar));
  const conflictingParticipants = attendeesToRecheck.filter((_, i) => checks[i] === "busy");
  const unreadableParticipants = attendeesToRecheck.filter((_, i) => checks[i] === "unreadable");

  // The organizer can be busy because of this very meeting, when the calendar shows it late.
  if (conflictingParticipants.includes(req.organizer_id)) {
    const lateBooking = await findLostBooking(db, actorUserId, loaded, organizerCreds, options);
    if (lateBooking) return lateBooking;
  }

  if (conflictingParticipants.length > 0) {
    return {
      outcome: "conflict",
      request: await saveConflict(db, actorUserId, loaded),
      conflictingParticipants,
      reason: "Somebody is busy at this time",
    };
  }
  if (unreadableParticipants.length > 0) {
    return {
      outcome: "calendar_unavailable",
      request: mapRequest(req, responses),
      unreadableParticipants,
    };
  }

  // 4. Create exactly ONE event using the stable bookingKey, reconciling on uncertain failure.
  const { accountEmail } = organizerCreds.connection;
  const tried = await rememberBookingAccount(db, actorUserId, loaded, accountEmail);
  try {
    const created = await options.bookingProvider.createEvent({
      organizerEmail: accountEmail,
      accessToken: organizerCreds.tokens.accessToken,
      bookingKey: req.booking_key,
      title: req.title,
      slotStart: slotStartIso,
      slotEnd: slotEndIso,
      attendeeEmails,
    });
    const bookedRequest = await saveBooked(db, actorUserId, loaded, created.eventId);
    return {
      outcome: "booked",
      request: bookedRequest,
      externalEventId: created.eventId,
    };
  } catch {
    // When this fails too, the request stays 'approved', so a retry finds the event.
    const found = await findLostBooking(db, actorUserId, tried, organizerCreds, options).catch(
      () => null,
    );
    if (found) return found;
    throw new UncertainBookingError(
      "Calendar provider response was uncertain; retry will reconcile by bookingKey without duplicates",
    );
  }
}
