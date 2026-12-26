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
  /** Null while an approved request may still have an event. */
  const move = (mayHaveEvent: boolean) =>
    withUserContext(db, actorUserId, async (tx) => {
      const found = await tx.query<SchedulingRequestRow>(
        `SELECT id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
              participant_ids, status, version, expires_at, booking_key, external_event_id,
              created_at, updated_at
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

      if (mayHaveEvent && req.status === "approved") return null;

      // A new booking key, so that booking never finds an event of the old time.
      const updated = await tx.query<SchedulingRequestRow>(
        `UPDATE scheduling_requests
       SET slot_start = $3::timestamptz, slot_end = $4::timestamptz, expires_at = $5::timestamptz,
           status = 'pending', version = version + 1, booking_key = $6, updated_at = now()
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
    const moved = await move(booking !== undefined);
    if (moved) return moved;
    if (booking) {
      const loaded = await loadForBooking(db, actorUserId, projectId, requestId);
      const calendar = await openOrganizerCalendar(db, loaded.req, booking).catch(
        (error: unknown) => {
          if (!(error instanceof AccessDeniedError)) throw error;
          throw new UncertainBookingError(
            "Connect the organizer's calendar again first, because it may have this meeting already",
          );
        },
      );
      if (await findLostBooking(db, actorUserId, loaded, calendar, booking)) {
        throw new ConflictError("This meeting is already booked in the calendar");
      }
    }
    const checked = await move(false);
    if (!checked) throw new ConflictError("Scheduling request was concurrently modified");
    return checked;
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
  }): Promise<{ found: boolean; eventId?: string }>;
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
      conflictingParticipants: string[];
      reason: string;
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
              created_at, updated_at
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

/** The calendar that holds the event. */
function openOrganizerCalendar(
  db: SqlExecutor,
  req: SchedulingRequestRow,
  options: BookingOptions,
): Promise<ActiveCalendar> {
  return assertActiveCalendarCredentials(
    db,
    req.organizer_id,
    options.encryptionSecret,
    "google_calendar",
    options.refreshCalendarTokens,
    options.now,
  ).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) throw error;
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
       WHERE id = $1 AND project_id = $2 AND status = 'approved'
       RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                 participant_ids, status, version, expires_at, booking_key, external_event_id,
                 created_at, updated_at`,
      [req.id, req.project_id, eventId],
    );
    const row = updated.rows[0];
    if (!row) throw new ConflictError("Scheduling request was concurrently booked or modified");
    return mapRequest(row, responses);
  });
}

/** Finds and saves an event that the calendar has already, but whose reply never arrived. */
async function findLostBooking(
  db: SqlExecutor,
  actorUserId: string,
  loaded: LoadedBooking,
  calendar: ActiveCalendar,
  options: BookingOptions,
): Promise<BookSchedulingOutcome | null> {
  let lookup: { found: boolean; eventId?: string };
  try {
    lookup = await options.bookingProvider.findEventByBookingKey({
      organizerEmail: calendar.connection.accountEmail,
      accessToken: calendar.tokens.accessToken,
      bookingKey: loaded.req.booking_key,
    });
  } catch {
    throw new UncertainBookingError(
      "Unable to reconcile booking key with calendar provider; retry safely later",
    );
  }
  if (!lookup.found || !lookup.eventId) return null;
  return {
    outcome: "reconciled",
    request: await saveBooked(db, actorUserId, loaded, lookup.eventId),
    externalEventId: lookup.eventId,
  };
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

  // 2. Look for an event of this booking BEFORE anything else, even when the request has expired:
  // the reply to an earlier try may have been lost. This prevents duplicates.
  const organizerCreds = await openOrganizerCalendar(db, req, options);
  const lostBooking = await findLostBooking(db, actorUserId, loaded, organizerCreds, options);
  if (lostBooking) return lostBooking;

  const nowMs = (options.now ? options.now() : new Date()).getTime();
  if (nowMs > Date.parse(toIso(req.expires_at))) {
    throw new ConflictError("Scheduling request has expired and cannot be booked");
  }
  const slotStartIso = toIso(req.slot_start);
  const slotEndIso = toIso(req.slot_end);
  const slotStartMs = Date.parse(slotStartIso);
  const slotEndMs = Date.parse(slotEndIso);
  if (nowMs >= slotStartMs) {
    throw new ConflictError("The meeting time has already begun");
  }

  // 3. Recheck free/busy availability for organizer and every participant right before booking.
  // A calendar that cannot be read counts as busy.
  const isFree = async (participantId: string): Promise<boolean> => {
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
      if (!lookup.ok) return false;
      return !lookup.busy.some((block) => {
        const bStart = Date.parse(block.start);
        const bEnd = Date.parse(block.end);
        return (
          !Number.isNaN(bStart) && !Number.isNaN(bEnd) && slotStartMs < bEnd && slotEndMs > bStart
        );
      });
    } catch {
      return false;
    }
  };
  const attendeesToRecheck = Array.from(new Set([req.organizer_id, ...req.participant_ids]));
  const free = await Promise.all(attendeesToRecheck.map(isFree));
  const conflictingParticipants = attendeesToRecheck.filter((_, index) => !free[index]);

  // The organizer can be busy because of this very meeting, when the calendar shows it late.
  if (conflictingParticipants.includes(req.organizer_id)) {
    const lateBooking = await findLostBooking(db, actorUserId, loaded, organizerCreds, options);
    if (lateBooking) return lateBooking;
  }

  if (conflictingParticipants.length > 0) {
    const conflictRequest = await withUserContext(db, actorUserId, async (tx) => {
      const updated = await tx.query<SchedulingRequestRow>(
        `UPDATE scheduling_requests
         SET status = 'conflict',
             version = version + 1,
             updated_at = now()
         WHERE id = $1 AND project_id = $2 AND status = 'approved'
         RETURNING id, workspace_id, project_id, organizer_id, title, slot_start, slot_end,
                   participant_ids, status, version, expires_at, booking_key, external_event_id,
                   created_at, updated_at`,
        [requestId, projectId],
      );
      const row = updated.rows[0];
      if (!row) throw new ConflictError("Scheduling request was concurrently booked or modified");
      return mapRequest(row, responses);
    });
    return {
      outcome: "conflict",
      request: conflictRequest,
      conflictingParticipants,
      reason: "Availability recheck detected a conflict or unavailable calendar",
    };
  }

  // 4. Create exactly ONE event using the stable bookingKey, reconciling on uncertain failure.
  try {
    const created = await options.bookingProvider.createEvent({
      organizerEmail: organizerCreds.connection.accountEmail,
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
    const found = await findLostBooking(db, actorUserId, loaded, organizerCreds, options).catch(
      () => null,
    );
    if (found) return found;
    throw new UncertainBookingError(
      "Calendar provider response was uncertain; retry will reconcile by bookingKey without duplicates",
    );
  }
}
