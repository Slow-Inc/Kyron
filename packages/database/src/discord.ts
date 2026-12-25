import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DiscordChannelBinding, DiscordLinkCode } from "@kyron/contracts";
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

/** Returns false when the channel is not connected to a project that this person leads. */
export async function disconnectDiscordChannel(
  db: SqlExecutor,
  userId: string,
  channelId: string,
): Promise<boolean> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query(
      `DELETE FROM discord_channel_bindings WHERE channel_id = $1 RETURNING channel_id`,
      [channelId],
    );
    return result.rows.length > 0;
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
): Promise<string | null> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<{ project_id: string }>(
      `SELECT b.project_id
       FROM discord_channel_bindings b
       JOIN integrations i ON i.project_id = b.project_id AND i.provider = 'discord'
       WHERE b.channel_id = $1 AND i.status = 'connected' AND 'chat_qa' = ANY(i.capabilities)`,
      [channelId],
    );
    return result.rows[0]?.project_id ?? null;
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
