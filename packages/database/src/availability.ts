import {
  type FindMutualAvailabilityRequest,
  type LocalSlotView,
  type MutualAvailabilityResponse,
  MutualAvailabilityResponseSchema,
  type MutualSlot,
  type ParticipantAvailabilityStatus,
} from "@kyron/contracts";
import { AccessDeniedError, ValidationError } from "./access.ts";
import {
  assertActiveCalendarCredentials,
  type CalendarTokenRefresher,
  CalendarUnavailableError,
} from "./calendar-connections.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

export interface BusyTimeBlock {
  start: string;
  end: string;
}

export type FreeBusyLookupResult =
  { ok: true; busy: readonly BusyTimeBlock[] } | { ok: false; reason: string };

export interface FreeBusyProvider {
  getBusyIntervals(params: {
    userId: string;
    accountEmail: string;
    accessToken: string;
    windowStart: string;
    windowEnd: string;
  }): Promise<FreeBusyLookupResult>;
}

interface ParsedInterval {
  startMs: number;
  endMs: number;
}

function assertValidTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new ValidationError(`Invalid IANA time zone: ${timeZone}`);
  }
}

const TIMEZONE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const MAX_AVAILABILITY_PARTICIPANTS = 25;
const MAX_AVAILABILITY_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
const MAX_AVAILABILITY_SLOTS = 2000;

function getTimeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = TIMEZONE_FORMATTER_CACHE.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    TIMEZONE_FORMATTER_CACHE.set(timeZone, formatter);
  }
  return formatter;
}

function getLocalClockParts(
  utcMs: number,
  timeZone: string,
): { year: string; month: string; day: string; hour: number; minute: number; formatted: string } {
  const formatter = getTimeZoneFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(utcMs));
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const year = map.get("year") ?? "0000";
  const month = map.get("month") ?? "01";
  const day = map.get("day") ?? "01";
  const hourStr = map.get("hour") ?? "00";
  const minuteStr = map.get("minute") ?? "00";
  const hour = Number.parseInt(hourStr, 10);
  const minute = Number.parseInt(minuteStr, 10);
  return {
    year,
    month,
    day,
    hour,
    minute,
    formatted: `${year}-${month}-${day} ${hourStr}:${minuteStr}`,
  };
}

function isWithinWorkingHours(
  startMs: number,
  endMs: number,
  timeZone: string,
  workStartHour: number,
  workEndHour: number,
): boolean {
  const startParts = getLocalClockParts(startMs, timeZone);
  const endParts = getLocalClockParts(endMs, timeZone);
  const sameLocalDay =
    startParts.year === endParts.year &&
    startParts.month === endParts.month &&
    startParts.day === endParts.day;
  const startMinutes = startParts.hour * 60 + startParts.minute;
  const endMinutes = endParts.hour * 60 + endParts.minute;
  const minStart = workStartHour * 60;
  const maxEnd = workEndHour * 60;

  if (sameLocalDay) {
    // Compare UTC timestamps (endMs > startMs) so DST fall-back repeated local hours stay valid.
    return startMinutes >= minStart && endMinutes <= maxEnd && endMs > startMs;
  }
  // Allow slot ending cleanly at local midnight only when workEndHour === 24.
  if (workEndHour === 24 && endParts.hour === 0 && endParts.minute === 0) {
    return startMinutes >= minStart;
  }
  return false;
}

function overlapsAny(startMs: number, endMs: number, busy: readonly ParsedInterval[]): boolean {
  for (const block of busy) {
    if (startMs < block.endMs && endMs > block.startMs) {
      return true;
    }
  }
  return false;
}

export function intersectMutualSlots(params: {
  participantIds: readonly string[];
  participantTimeZones: Readonly<Record<string, string>>;
  busyByParticipant: ReadonlyMap<string, readonly BusyTimeBlock[]>;
  windowStart: string;
  windowEnd: string;
  durationMinutes: number;
  stepMinutes: number;
  workStartHour: number;
  workEndHour: number;
}): MutualSlot[] {
  const windowStartMs = Date.parse(params.windowStart);
  const windowEndMs = Date.parse(params.windowEnd);
  if (Number.isNaN(windowStartMs) || Number.isNaN(windowEndMs) || windowEndMs <= windowStartMs) {
    throw new ValidationError("windowEnd must be strictly after windowStart");
  }
  if (
    params.participantIds.length === 0 ||
    params.participantIds.length > MAX_AVAILABILITY_PARTICIPANTS
  ) {
    throw new ValidationError(
      `participantIds must contain between 1 and ${MAX_AVAILABILITY_PARTICIPANTS} participants`,
    );
  }
  if (windowEndMs - windowStartMs > MAX_AVAILABILITY_WINDOW_MS) {
    throw new ValidationError("Availability window must not exceed 31 days");
  }
  if (params.workEndHour <= params.workStartHour) {
    throw new ValidationError("workEndHour must be greater than workStartHour");
  }
  const durationMs = params.durationMinutes * 60_000;
  const stepMs = params.stepMinutes * 60_000;
  if (stepMs <= 0 || durationMs <= 0) {
    throw new ValidationError("durationMinutes and stepMinutes must be positive");
  }
  const candidateSlotCount = Math.floor((windowEndMs - windowStartMs - durationMs) / stepMs) + 1;
  if (candidateSlotCount > MAX_AVAILABILITY_SLOTS) {
    throw new ValidationError(
      `Availability query exceeds maximum candidate slots (${MAX_AVAILABILITY_SLOTS})`,
    );
  }

  const normalizedBusy = new Map<string, ParsedInterval[]>();
  for (const userId of params.participantIds) {
    const tz = params.participantTimeZones[userId] ?? "UTC";
    assertValidTimeZone(tz);
    const rawBlocks = params.busyByParticipant.get(userId) ?? [];
    const parsed: ParsedInterval[] = [];
    for (const block of rawBlocks) {
      const s = Date.parse(block.start);
      const e = Date.parse(block.end);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
        // Intentionally store ONLY timestamps; never retain titles or descriptions.
        parsed.push({ startMs: s, endMs: e });
      }
    }
    normalizedBusy.set(userId, parsed);
  }

  const slots: MutualSlot[] = [];

  for (let cursor = windowStartMs; cursor + durationMs <= windowEndMs; cursor += stepMs) {
    const slotEnd = cursor + durationMs;
    let allFree = true;
    const localViews: Record<string, LocalSlotView> = {};

    for (const userId of params.participantIds) {
      const tz = params.participantTimeZones[userId] ?? "UTC";
      const busy = normalizedBusy.get(userId) ?? [];
      if (
        !isWithinWorkingHours(cursor, slotEnd, tz, params.workStartHour, params.workEndHour) ||
        overlapsAny(cursor, slotEnd, busy)
      ) {
        allFree = false;
        break;
      }
      localViews[userId] = {
        timeZone: tz,
        startLocal: getLocalClockParts(cursor, tz).formatted,
        endLocal: getLocalClockParts(slotEnd, tz).formatted,
      };
    }

    if (allFree) {
      slots.push({
        start: new Date(cursor).toISOString(),
        end: new Date(slotEnd).toISOString(),
        localViews,
      });
    }
  }

  return slots;
}

export async function findMutualAvailability(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  input: FindMutualAvailabilityRequest,
  options: {
    encryptionSecret: string;
    freeBusyProvider: FreeBusyProvider;
    refreshCalendarTokens?: CalendarTokenRefresher;
    now?: () => Date;
  },
): Promise<MutualAvailabilityResponse> {
  const participantIds = Array.from(new Set(input.participantIds.map((id) => id.trim())));
  if (participantIds.length === 0) {
    throw new ValidationError("At least one participant is required");
  }

  const windowStartMs = Date.parse(input.windowStart);
  const windowEndMs = Date.parse(input.windowEnd);
  if (Number.isNaN(windowStartMs) || Number.isNaN(windowEndMs) || windowEndMs <= windowStartMs) {
    throw new ValidationError("windowEnd must be strictly after windowStart");
  }
  if (input.workEndHour <= input.workStartHour) {
    throw new ValidationError("workEndHour must be greater than workStartHour");
  }
  if (participantIds.length === 0 || participantIds.length > MAX_AVAILABILITY_PARTICIPANTS) {
    throw new ValidationError(
      `participantIds must contain between 1 and ${MAX_AVAILABILITY_PARTICIPANTS} participants`,
    );
  }
  if (windowEndMs - windowStartMs > MAX_AVAILABILITY_WINDOW_MS) {
    throw new ValidationError("Availability window must not exceed 31 days");
  }
  const stepMs = input.stepMinutes * 60_000;
  const durationMs = input.durationMinutes * 60_000;
  if (
    stepMs <= 0 ||
    durationMs <= 0 ||
    Math.floor((windowEndMs - windowStartMs - durationMs) / stepMs) + 1 > MAX_AVAILABILITY_SLOTS
  ) {
    throw new ValidationError(
      `Availability query exceeds maximum candidate slots (${MAX_AVAILABILITY_SLOTS})`,
    );
  }
  for (const userId of participantIds) {
    assertValidTimeZone(input.participantTimeZones[userId] ?? "UTC");
  }

  // Verify actor access to project and that every requested participant is an active member.
  await withUserContext(db, actorUserId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    for (const participantId of participantIds) {
      const memRes = await tx.query<{ user_id: string }>(
        `SELECT user_id
         FROM project_memberships
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [projectId, participantId],
      );
      if (memRes.rows.length === 0) {
        throw new ValidationError(`Participant is not an active project member: ${participantId}`);
      }
    }
  });

  const participants: ParticipantAvailabilityStatus[] = [];
  const unavailableParticipants: string[] = [];
  const busyByParticipant = new Map<string, readonly BusyTimeBlock[]>();

  for (const userId of participantIds) {
    let activeCreds: Awaited<ReturnType<typeof assertActiveCalendarCredentials>>;
    try {
      activeCreds = await assertActiveCalendarCredentials(
        db,
        userId,
        options.encryptionSecret,
        "google_calendar",
        options.refreshCalendarTokens,
        options.now,
      );
    } catch (error: unknown) {
      if (error instanceof AccessDeniedError) {
        const reason = "Calendar not connected or revoked";
        participants.push({ userId, status: "disconnected", reason });
      } else if (error instanceof CalendarUnavailableError) {
        participants.push({ userId, status: "provider_error", reason: error.message });
      } else {
        throw error;
      }
      unavailableParticipants.push(userId);
      continue;
    }

    try {
      const lookup = await options.freeBusyProvider.getBusyIntervals({
        userId,
        accountEmail: activeCreds.connection.accountEmail,
        accessToken: activeCreds.tokens.accessToken,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
      });
      if (!lookup.ok) {
        participants.push({
          userId,
          status: "provider_error",
          reason: lookup.reason,
        });
        unavailableParticipants.push(userId);
        continue;
      }
      // Strip any extra properties so private titles never enter downstream state.
      busyByParticipant.set(
        userId,
        lookup.busy.map((block) => ({ start: block.start, end: block.end })),
      );
      participants.push({ userId, status: "available_checked" });
    } catch {
      participants.push({
        userId,
        status: "provider_error",
        reason: "Free/busy provider lookup failed",
      });
      unavailableParticipants.push(userId);
    }
  }

  // Unavailable access NEVER implies availability: return 0 slots if any participant could not be checked.
  if (unavailableParticipants.length > 0) {
    return MutualAvailabilityResponseSchema.parse({
      projectId,
      durationMinutes: input.durationMinutes,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      complete: false,
      unavailableParticipants,
      participants,
      slots: [],
    });
  }

  const slots = intersectMutualSlots({
    participantIds,
    participantTimeZones: input.participantTimeZones,
    busyByParticipant,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    durationMinutes: input.durationMinutes,
    stepMinutes: input.stepMinutes,
    workStartHour: input.workStartHour,
    workEndHour: input.workEndHour,
  });

  return MutualAvailabilityResponseSchema.parse({
    projectId,
    durationMinutes: input.durationMinutes,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    complete: true,
    unavailableParticipants: [],
    participants,
    slots,
  });
}
