import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  DiscordChannelBinding,
  DiscordLinkCode,
  SchedulingRequestRecord,
  SchedulingResponseAction,
} from "@kyron/contracts";
import { ConflictError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { requireProjectManager, requireProjectWorkspace } from "./project-helpers.ts";

/** Crockford's base 32: no I, L, O or U, so a code is easy to read and type. */
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;

function hashCode(code: string): string {
  const typed = code.trim().toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  return createHash("sha256").update(typed).digest("hex");
}

/** Makes a code that works once within ten minutes, and cancels the person's earlier code. */
export async function createDiscordLinkCode(
  db: SqlExecutor,
  userId: string,
): Promise<DiscordLinkCode> {
  const code = Array.from(randomBytes(CODE_LENGTH), (byte) => CODE_ALPHABET[byte % 32]).join("");
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<{ expires_at: Date | string }>(
      `INSERT INTO discord_link_codes (user_id, code_hash, expires_at)
       VALUES ($1, $2, now() + interval '10 minutes')
       ON CONFLICT (user_id) DO UPDATE
         SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at
       RETURNING expires_at`,
      [userId, hashCode(code)],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Unable to save the link code");
    return { code, expiresAt: new Date(row.expires_at).toISOString() };
  });
}

/**
 * Links the Discord account that sent the code. Call it only with an ID that Discord itself
 * reported. Returns the name of the KYRON account, or null when the code does not work.
 */
export async function redeemDiscordLinkCode(
  db: SqlExecutor,
  code: string,
  discordUserId: string,
): Promise<string | null> {
  return withUserContext(db, null, async (tx) => {
    const result = await tx.query<{ display_name: string | null }>(
      `SELECT kyron_redeem_discord_link_code($1, $2) AS display_name`,
      [hashCode(code), discordUserId],
    );
    return result.rows[0]?.display_name ?? null;
  });
}

/** The KYRON users of these Discord accounts, or none when any account has no proven link. */
export async function resolveDiscordUsers(
  db: SqlExecutor,
  discordUserIds: readonly string[],
): Promise<string[]> {
  return withUserContext(db, null, async (tx) => {
    const result = await tx.query<{ id: string | null }>(
      `SELECT u.id
       FROM unnest($1::text[]) AS account(id)
       LEFT JOIN LATERAL kyron_resolve_user_by_identity('discord', account.id) AS u ON true`,
      [[...discordUserIds]],
    );
    const userIds = result.rows.flatMap(({ id }) => id ?? []);
    return userIds.length === result.rows.length ? userIds : [];
  });
}

/**
 * Connects a channel to one project and returns the project's name. A channel of another project
 * must be disconnected first.
 */
export async function connectDiscordChannel(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  channel: { guildId: string; channelId: string; name: string },
): Promise<string> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectManager(tx, projectId);
      await tx.query(
        `DELETE FROM discord_channel_bindings WHERE channel_id = $1 AND project_id = $2`,
        [channel.channelId, projectId],
      );
      await tx.query(
        `INSERT INTO discord_channel_bindings
           (channel_id, guild_id, channel_name, workspace_id, project_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [channel.channelId, channel.guildId, channel.name, workspaceId, projectId],
      );
      // Keep ADR 0002 Provider Registry in sync, as for GitHub repositories.
      await tx.query(
        `INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status)
         VALUES ($1, $2, $3, 'discord', ARRAY['chat_qa'], 'connected')
         ON CONFLICT (project_id, provider) DO UPDATE
           SET status = 'connected', updated_at = now(),
               capabilities = array_append(array_remove(integrations.capabilities, 'chat_qa'), 'chat_qa')`,
        [`int-${randomUUID()}`, workspaceId, projectId],
      );
      const project = await tx.query<{ name: string }>(`SELECT name FROM projects WHERE id = $1`, [
        projectId,
      ]);
      return project.rows[0]?.name ?? projectId;
    });
  } catch (error: unknown) {
    if (error instanceof Error && /discord_channel_bindings_pkey/.test(error.message)) {
      throw new ConflictError("Channel is connected to another project");
    }
    throw error;
  }
}

/** Keeps the project's Discord label true once its last channel is gone. */
async function closeDiscordWithoutChannels(tx: SqlExecutor, projectId: string): Promise<boolean> {
  const closed = await tx.query(
    `UPDATE integrations SET status = 'disconnected', updated_at = now()
     WHERE project_id = $1 AND provider = 'discord'
       AND NOT EXISTS (SELECT 1 FROM discord_channel_bindings WHERE project_id = $1)
     RETURNING id`,
    [projectId],
  );
  return closed.rows.length > 0;
}

/**
 * Returns null when the channel is not connected to a project that this person leads. Without any
 * channel left, the project also gets no scheduling cards.
 */
export async function disconnectDiscordChannel(
  db: SqlExecutor,
  userId: string,
  channelId: string,
): Promise<{ wasLastChannel: boolean } | null> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<{ project_id: string }>(
      `DELETE FROM discord_channel_bindings WHERE channel_id = $1 RETURNING project_id`,
      [channelId],
    );
    const removed = result.rows[0];
    if (!removed) return null;
    return { wasLastChannel: await closeDiscordWithoutChannels(tx, removed.project_id) };
  });
}

/** The same from the page of one project, where other projects' channels must stay as they are. */
export async function disconnectProjectDiscordChannel(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  channelId: string,
): Promise<boolean> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectManager(tx, projectId);
    const result = await tx.query(
      `DELETE FROM discord_channel_bindings
       WHERE channel_id = $1 AND project_id = $2
       RETURNING channel_id`,
      [channelId, projectId],
    );
    await closeDiscordWithoutChannels(tx, projectId);
    return result.rows.length > 0;
  });
}

/**
 * The project whose questions may be answered in a channel, or null when the channel has none, when
 * this person is not in the project, or when the project turned its Discord connection off.
 */
export async function findDiscordChannelProject(
  db: SqlExecutor,
  userId: string,
  channelId: string,
): Promise<{ id: string; name: string } | null> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<{ id: string; name: string }>(
      `SELECT p.id, p.name
       FROM discord_channel_bindings b
       JOIN projects p ON p.id = b.project_id
       JOIN integrations i ON i.project_id = b.project_id AND i.provider = 'discord'
       WHERE b.channel_id = $1 AND i.status = 'connected' AND 'chat_qa' = ANY(i.capabilities)`,
      [channelId],
    );
    return result.rows[0] ?? null;
  });
}

export async function listProjectDiscordChannels(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<DiscordChannelBinding[]> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<{ guild_id: string; channel_id: string; channel_name: string }>(
      `SELECT guild_id, channel_id, channel_name
       FROM discord_channel_bindings
       WHERE project_id = $1
       ORDER BY channel_name, channel_id`,
      [projectId],
    );
    return result.rows.map((row) => ({
      guildId: row.guild_id,
      channelId: row.channel_id,
      channelName: row.channel_name,
    }));
  });
}

export interface DiscordSchedulingCard {
  deliveryId: string;
  requestId: string;
  projectId: string;
  projectName: string;
  organizerName: string;
  title: string;
  slotStart: string;
  slotEnd: string;
  expiresAt: string;
  status: SchedulingRequestRecord["status"];
  requestVersion: number;
  /** The version that the card asks about. */
  cardVersion: number;
  /** What this person answered to that version. */
  myAction: SchedulingResponseAction | null;
  /** The person's proven Discord account, or null without one. */
  discordUserId: string | null;
}

/**
 * A Discord card read with the access of the person it was made for. Returns null for anyone else,
 * and when that person left the project or the project has no connected Discord.
 */
export async function findDiscordSchedulingCard(
  db: SqlExecutor,
  recipientUserId: string,
  deliveryId: string,
): Promise<DiscordSchedulingCard | null> {
  return withUserContext(db, recipientUserId, async (tx) => {
    const result = await tx.query<
      Omit<DiscordSchedulingCard, "slotStart" | "slotEnd" | "expiresAt"> &
        Record<"slotStart" | "slotEnd" | "expiresAt", Date | string>
    >(
      `SELECT d.id AS "deliveryId", r.id AS "requestId", p.id AS "projectId",
              p.name AS "projectName", organizer.display_name AS "organizerName", r.title,
              r.slot_start AS "slotStart", r.slot_end AS "slotEnd", r.expires_at AS "expiresAt",
              r.status, r.version AS "requestVersion", d.request_version AS "cardVersion",
              answer.action AS "myAction", account.external_id AS "discordUserId"
       FROM scheduling_deliveries d
       JOIN scheduling_requests r ON r.id = d.request_id AND r.project_id = d.project_id
       JOIN projects p ON p.id = r.project_id
       JOIN users organizer ON organizer.id = r.organizer_id
       JOIN integrations i
         ON i.project_id = p.id AND i.provider = 'discord' AND i.status = 'connected'
       LEFT JOIN scheduling_responses answer
         ON answer.request_id = r.id AND answer.request_version = d.request_version
         AND answer.actor_user_id = d.recipient_user_id
       LEFT JOIN user_identities account
         ON account.user_id = d.recipient_user_id AND account.provider = 'discord'
         AND account.verified_at IS NOT NULL
       WHERE d.id = $1 AND d.recipient_user_id = $2 AND d.channel = 'discord_card'`,
      [deliveryId, recipientUserId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      ...row,
      slotStart: new Date(row.slotStart).toISOString(),
      slotEnd: new Date(row.slotEnd).toISOString(),
      expiresAt: new Date(row.expiresAt).toISOString(),
    };
  });
}
