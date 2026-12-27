import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  ALLOWED_GOOGLE_CALENDAR_SCOPES,
  type CalendarConnectionSummary,
  CalendarConnectionSummarySchema,
  type ConnectGoogleCalendarRequest,
} from "@kyron/contracts";
import { AccessDeniedError, ValidationError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

const FREEBUSY_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy";
const ALLOWED_SCOPE_SET = new Set<string>(ALLOWED_GOOGLE_CALENDAR_SCOPES);

export interface StoredCalendarTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
}

/** Gets new tokens, or null when the person took the permission away. Rejects when it is unknown. */
export type CalendarTokenRefresher = (
  tokens: StoredCalendarTokens,
) => Promise<StoredCalendarTokens | null>;

/** Nobody knows whether the permission is still there, because the calendar service did not say. */
export class CalendarUnavailableError extends Error {
  override name = "CalendarUnavailableError";
}

const REFRESH_MARGIN_MS = 60_000;

interface CalendarConnectionRow {
  id: string;
  user_id: string;
  provider: string;
  account_email: string;
  scopes: string[];
  encrypted_tokens: string;
  status: string;
  connected_at: Date | string;
  revoked_at: Date | string | null;
}

function deriveAesKey(secret: string): Buffer {
  if (!secret || secret.length < 32) {
    throw new ValidationError("Calendar encryption secret must be at least 32 characters");
  }
  return createHash("sha256").update(secret, "utf8").digest();
}

export function encryptCalendarTokens(tokens: StoredCalendarTokens, secret: string): string {
  const key = deriveAesKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = JSON.stringify(tokens);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptCalendarTokens(payload: string, secret: string): StoredCalendarTokens {
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new AccessDeniedError("Stored calendar credentials are missing or corrupted");
  }
  const [ivB64, tagB64, cipherB64] = parts;
  if (!ivB64 || !tagB64 || !cipherB64) {
    throw new AccessDeniedError("Stored calendar credentials are missing or corrupted");
  }
  try {
    const key = deriveAesKey(secret);
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherB64, "base64")),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(decrypted) as StoredCalendarTokens;
  } catch {
    throw new AccessDeniedError("Stored calendar credentials are missing or corrupted");
  }
}

function mapSummary(row: CalendarConnectionRow): CalendarConnectionSummary {
  return CalendarConnectionSummarySchema.parse({
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    accountEmail: row.account_email,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    status: row.status,
    connectedAt:
      row.connected_at instanceof Date ? row.connected_at.toISOString() : String(row.connected_at),
    revokedAt:
      row.revoked_at === null
        ? null
        : row.revoked_at instanceof Date
          ? row.revoked_at.toISOString()
          : String(row.revoked_at),
  });
}

/** Null when the tokens were stored with another secret. */
function tryDecryptCalendarTokens(stored: string, secret: string): StoredCalendarTokens | null {
  try {
    return decryptCalendarTokens(stored, secret);
  } catch {
    return null;
  }
}

export function validateMinimalGoogleCalendarScopes(scopes: readonly string[]): string[] {
  const normalized = Array.from(new Set(scopes.map((s) => s.trim()).filter(Boolean)));
  if (normalized.length === 0) {
    throw new ValidationError("At least one minimal Google Calendar scope is required");
  }
  for (const scope of normalized) {
    if (!ALLOWED_SCOPE_SET.has(scope)) {
      throw new ValidationError(
        `Scope not permitted (minimal free/busy & events scopes only): ${scope}`,
      );
    }
  }
  if (!normalized.includes(FREEBUSY_SCOPE)) {
    throw new ValidationError(`Required minimal scope missing: ${FREEBUSY_SCOPE}`);
  }
  return normalized;
}

/**
 * `replaced` is the permission of another account that this connection took the place of, for the
 * caller to give back. For the same account it is null: Google withdraws all permissions of an
 * account together, so giving the old one back would end the new one.
 */
export async function connectGoogleCalendar(
  db: SqlExecutor,
  userId: string,
  input: ConnectGoogleCalendarRequest,
  encryptionSecret: string,
): Promise<{ connection: CalendarConnectionSummary; replaced: StoredCalendarTokens | null }> {
  const accountEmail = input.accountEmail.trim().toLowerCase();
  const scopes = validateMinimalGoogleCalendarScopes(input.scopes);
  const encryptedTokens = encryptCalendarTokens(
    {
      accessToken: input.accessToken,
      refreshToken: input.refreshToken,
      expiresAt: input.expiresAt,
    },
    encryptionSecret,
  );

  return withUserContext(db, userId, async (tx) => {
    const id = `cal-${randomUUID()}`;
    // Two connections of one person take turns, also the first two, when there is no row to lock.
    // So each one sees the permission that it replaces.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `kyron:calendar:${userId}`,
    ]);
    const previous = await tx.query<{ account_email: string; encrypted_tokens: string }>(
      `SELECT account_email, encrypted_tokens FROM calendar_connections
       WHERE user_id = $1 AND provider = 'google_calendar'
       FOR UPDATE`,
      [userId],
    );
    const result = await tx.query<CalendarConnectionRow>(
      `INSERT INTO calendar_connections
         (id, user_id, provider, account_email, scopes, encrypted_tokens, status, connected_at, revoked_at)
       VALUES ($1, $2, 'google_calendar', $3, $4, $5, 'connected', now(), NULL)
       ON CONFLICT (user_id, provider) DO UPDATE
       SET account_email = EXCLUDED.account_email,
           scopes = EXCLUDED.scopes,
           encrypted_tokens = EXCLUDED.encrypted_tokens,
           status = 'connected',
           connected_at = now(),
           revoked_at = NULL
       RETURNING id, user_id, provider, account_email, scopes, encrypted_tokens, status, connected_at, revoked_at`,
      [id, userId, accountEmail, scopes, encryptedTokens],
    );
    const row = result.rows[0];
    if (!row) throw new AccessDeniedError("Unable to store Google Calendar connection");
    const old = previous.rows[0];
    const isReplaced = old && old.account_email !== accountEmail;
    return {
      connection: mapSummary(row),
      replaced: isReplaced
        ? tryDecryptCalendarTokens(old.encrypted_tokens, encryptionSecret)
        : null,
    };
  });
}

export async function getCalendarConnectionStatus(
  db: SqlExecutor,
  userId: string,
  provider: "google_calendar" | "outlook_calendar" = "google_calendar",
): Promise<CalendarConnectionSummary | null> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<CalendarConnectionRow>(
      `SELECT id, user_id, provider, account_email, scopes, encrypted_tokens, status, connected_at, revoked_at
       FROM calendar_connections
       WHERE user_id = $1 AND provider = $2`,
      [userId, provider],
    );
    const row = result.rows[0];
    return row ? mapSummary(row) : null;
  });
}

export async function assertActiveCalendarCredentials(
  db: SqlExecutor,
  userId: string,
  encryptionSecret: string,
  provider: "google_calendar" | "outlook_calendar" = "google_calendar",
  refresh?: CalendarTokenRefresher,
  now: () => Date = () => new Date(),
  /** Asks the calendar service also while the token still works, to learn about the permission. */
  mustAsk = false,
): Promise<{ connection: CalendarConnectionSummary; tokens: StoredCalendarTokens }> {
  const active = await withUserContext(db, userId, async (tx) => {
    const result = await tx.query<CalendarConnectionRow>(
      `SELECT id, user_id, provider, account_email, scopes, encrypted_tokens, status, connected_at, revoked_at
       FROM calendar_connections
       WHERE user_id = $1 AND provider = $2 AND status = 'connected' AND revoked_at IS NULL`,
      [userId, provider],
    );
    const row = result.rows[0];
    if (!row?.encrypted_tokens) {
      throw new AccessDeniedError("Google Calendar access is not connected or has been revoked");
    }
    const tokens = decryptCalendarTokens(row.encrypted_tokens, encryptionSecret);
    return { connection: mapSummary(row), tokens, stored: row.encrypted_tokens };
  });
  const { connection, tokens, stored } = active;
  const { expiresAt } = tokens;
  // Without an end time nobody knows whether the token still works.
  const isFresh =
    expiresAt !== undefined && Date.parse(expiresAt) - REFRESH_MARGIN_MS > now().getTime();
  if (!refresh || (isFresh && !mustAsk)) {
    return { connection, tokens };
  }
  const hasEnded = expiresAt !== undefined && Date.parse(expiresAt) <= now().getTime();
  if (!tokens.refreshToken && !hasEnded) {
    // Google cannot be asked, so nobody knows. Connecting again repairs it.
    throw new CalendarUnavailableError("Calendar access cannot be renewed");
  }

  const renewed = await refresh(tokens).catch((cause: unknown) => {
    throw new CalendarUnavailableError("Calendar access could not be renewed", { cause });
  });
  const saved = await withUserContext(db, userId, (tx) =>
    renewed
      ? tx.query(
          `UPDATE calendar_connections SET encrypted_tokens = $3
           WHERE user_id = $1 AND provider = $2 AND encrypted_tokens = $4
           RETURNING id`,
          [userId, provider, encryptCalendarTokens(renewed, encryptionSecret), stored],
        )
      : tx.query(
          `UPDATE calendar_connections
           SET status = 'revoked', revoked_at = now(), encrypted_tokens = ''
           WHERE user_id = $1 AND provider = $2 AND encrypted_tokens = $3
           RETURNING id`,
          [userId, provider, stored],
        ),
  );
  // Somebody renewed, connected again or disconnected meanwhile, so the stored tokens are new.
  if (saved.rows.length === 0) {
    return assertActiveCalendarCredentials(db, userId, encryptionSecret, provider);
  }
  if (!renewed) {
    throw new AccessDeniedError("Google Calendar access is not connected or has been revoked");
  }
  return { connection, tokens: renewed };
}

export async function revokeCalendarConnection(
  db: SqlExecutor,
  userId: string,
  provider: "google_calendar" | "outlook_calendar" = "google_calendar",
): Promise<boolean> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<{ id: string }>(
      `UPDATE calendar_connections
       SET status = 'revoked',
           revoked_at = now(),
           encrypted_tokens = ''
       WHERE user_id = $1 AND provider = $2 AND status = 'connected'
       RETURNING id`,
      [userId, provider],
    );
    return result.rows.length > 0;
  });
}
