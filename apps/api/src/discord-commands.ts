import {
  AccessDeniedError,
  ConflictError,
  connectDiscordChannel,
  disconnectDiscordChannel,
  listAccessibleProjects,
  redeemDiscordLinkCode,
  resolveUserByIdentity,
  type SqlExecutor,
} from "@kyron/database";

export type DiscordCommand =
  { name: "link"; code: string } | { name: "connect"; projectId: string } | { name: "disconnect" };

/** What Discord itself reported about a command. Nothing here is typed by the person but `command`. */
export interface DiscordCommandEvent {
  discordUserId: string;
  /** The server text channel where the command was sent, or null anywhere else. */
  channel: { guildId: string; channelId: string; name: string } | null;
  canManageChannel: boolean;
  command: DiscordCommand;
}

export const LINK_FIRST =
  "บัญชี Discord นี้ยังไม่ได้เชื่อมกับ KYRON ขอรหัสที่หน้าเริ่มต้นใช้งานบนเว็บ แล้วใช้คำสั่ง /kyron-link";

export const TEXT_CHANNEL_ONLY = "ใช้คำสั่งนี้ได้เฉพาะในห้องข้อความของ server ที่ KYRON bot มองเห็น";

/** Runs one command and returns the reply, which only the sender may see. */
export async function runDiscordCommand(
  db: SqlExecutor,
  { discordUserId, channel, canManageChannel, command }: DiscordCommandEvent,
): Promise<string> {
  if (command.name === "link") {
    const displayName = await redeemDiscordLinkCode(db, command.code, discordUserId);
    return displayName === null
      ? "รหัสไม่ถูกต้องหรือหมดอายุแล้ว ขอรหัสใหม่ที่หน้าเริ่มต้นใช้งานบนเว็บ KYRON"
      : `เชื่อมบัญชี Discord นี้กับบัญชี KYRON ของ ${displayName} แล้ว ถ้าไม่ใช่บัญชีของคุณ ให้ขอรหัสจากบัญชีของคุณเองแล้วเชื่อมใหม่`;
  }

  if (!channel) return TEXT_CHANNEL_ONLY;
  if (!canManageChannel) return "ต้องมีสิทธิ์ Manage Channels ในห้องนี้";
  const user = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!user) return LINK_FIRST;

  if (command.name === "disconnect") {
    const disconnected = await disconnectDiscordChannel(db, user.id, channel.channelId);
    if (!disconnected) return "ห้องนี้ไม่ได้ผูกกับโครงการที่คุณเป็น Owner หรือ Maintainer";
    return disconnected.wasLastChannel
      ? "ยกเลิกการผูกห้องนี้กับโครงการแล้ว โครงการไม่เหลือห้องที่ผูกไว้ การ์ดนัดหมายใน Discord จึงหยุดทำงานด้วย"
      : "ยกเลิกการผูกห้องนี้กับโครงการแล้ว";
  }

  try {
    const project = await connectDiscordChannel(db, user.id, command.projectId, channel);
    return `ผูกห้องนี้กับโครงการ ${project} แล้ว`;
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return "เลือกโครงการจากรายการ คุณต้องเป็น Owner หรือ Maintainer ของโครงการนั้น";
    }
    if (error instanceof ConflictError) {
      return "ห้องนี้ผูกกับโครงการอื่นอยู่แล้ว ต้องยกเลิกการผูกเดิมก่อน";
    }
    throw error;
  }
}

/** The projects that a person may connect, for the list that Discord shows while they type. */
export async function suggestProjects(
  db: SqlExecutor,
  discordUserId: string,
  typed: string,
): Promise<{ name: string; value: string }[]> {
  const user = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!user) return [];
  const search = typed.trim().toLowerCase();
  return (
    (await listAccessibleProjects(db, user.id))
      .filter((project) => project.role === "owner" || project.role === "maintainer")
      .filter((project) => project.name.toLowerCase().includes(search))
      // Discord accepts at most 25 choices, with names of at most 100 characters.
      .slice(0, 25)
      .map((project) => ({ name: project.name.slice(0, 100), value: project.id }))
  );
}
