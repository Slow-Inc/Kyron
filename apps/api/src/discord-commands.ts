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
import {
  type BotMessage,
  boxMessage,
  LINE,
  notice,
  textBlock,
  toPlainText,
} from "./discord-messages.ts";

export type DiscordCommand =
  | { name: "help" }
  | { name: "link"; code: string }
  | { name: "connect"; projectId: string }
  | { name: "disconnect" };

/** What Discord itself reported about a command. Nothing here is typed by the person but `command`. */
export interface DiscordCommandEvent {
  discordUserId: string;
  /** The server text channel where the command was sent, or null anywhere else. */
  channel: { guildId: string; channelId: string; name: string } | null;
  canManageChannel: boolean;
  command: DiscordCommand;
}

export const LINK_FIRST = notice(
  "info",
  "เชื่อมบัญชีก่อนใช้งาน",
  "บัญชี Discord นี้ยังไม่ได้เชื่อมกับ KYRON ขอรหัสที่หน้าเริ่มต้นใช้งานบนเว็บ แล้วใช้คำสั่ง `/kyron-link`",
);

export const TEXT_CHANNEL_ONLY = notice(
  "warning",
  "ใช้ตรงนี้ไม่ได้",
  "ใช้ได้เฉพาะในห้องข้อความของ server ที่ KYRON มองเห็น",
);

/** How to use the bot. A command that is added to the bot needs a line here. */
const HELP = boxMessage([
  textBlock("### วิธีใช้ KYRON\nถามเรื่องงาน GitHub มติ และเอกสารของโครงการได้ คำตอบมีแหล่งอ้างอิงให้เปิดตรวจ"),
  LINE,
  textBlock(
    [
      "**ถามเรื่องโครงการ** ในห้องที่ผูกกับโครงการแล้ว",
      "`/kyron` ตามด้วยคำถาม คำตอบเห็นเฉพาะคุณ",
      "`@KYRON` ตามด้วยคำถาม ทุกคนในห้องเห็นคำตอบ ให้เลือกชื่อที่มีป้าย APP",
      "-# แบบ @KYRON จะได้คำตอบเมื่อทุกคนที่อ่านห้องนี้ได้ เชื่อมบัญชีและมีสิทธิ์ดูโครงการแล้ว",
      "-# ตัวอย่างคำถาม: งานไหนยังไม่เสร็จ · ทำไมทีมเลือกใช้ webhook",
    ].join("\n"),
  ),
  LINE,
  textBlock(
    [
      "**ใช้ครั้งแรก**",
      "1. ขอรหัสที่หน้าเริ่มต้นใช้งานบนเว็บ KYRON",
      "2. ใช้ `/kyron-link` แล้ววางรหัสภายใน 10 นาที",
      "-# ใช้เฉพาะรหัสที่คุณขอเอง และอย่าส่งรหัสให้คนอื่น",
    ].join("\n"),
  ),
  LINE,
  textBlock(
    [
      "**ตั้งค่าห้อง** สำหรับ Owner หรือ Maintainer ที่มีสิทธิ์ Manage Channels",
      "`/kyron-channel connect` ผูกห้องนี้กับโครงการ",
      "`/kyron-channel disconnect` ยกเลิกการผูก",
    ].join("\n"),
  ),
  LINE,
  textBlock("**คำขอนัดหมาย**\nKYRON ส่งการ์ดให้คุณทางข้อความส่วนตัว กดตอบรับ ขอคุยเพิ่ม หรือปฏิเสธได้ในการ์ด"),
]);

const cannotConnect = (reason: string) => notice("warning", "ผูกห้องไม่สำเร็จ", reason);

/** Runs one command and returns the reply, which only the sender may see. */
export async function runDiscordCommand(
  db: SqlExecutor,
  { discordUserId, channel, canManageChannel, command }: DiscordCommandEvent,
): Promise<BotMessage> {
  if (command.name === "help") return HELP;
  if (command.name === "link") {
    const displayName = await redeemDiscordLinkCode(db, command.code, discordUserId);
    return displayName === null
      ? notice(
          "danger",
          "เชื่อมบัญชีไม่สำเร็จ",
          "รหัสไม่ถูกต้องหรือหมดอายุแล้ว ขอรหัสใหม่ที่หน้าเริ่มต้นใช้งานบนเว็บ KYRON",
        )
      : notice(
          "success",
          "เชื่อมบัญชีแล้ว",
          `บัญชี Discord นี้เชื่อมกับบัญชี KYRON ของ **${toPlainText(displayName)}** ถ้าไม่ใช่บัญชีของคุณ ให้ขอรหัสจากบัญชีของคุณเองแล้วเชื่อมใหม่`,
        );
  }

  if (!channel) return TEXT_CHANNEL_ONLY;
  if (!canManageChannel) {
    return notice("warning", "ไม่มีสิทธิ์จัดการห้องนี้", "ต้องมีสิทธิ์ Manage Channels ในห้องนี้");
  }
  const user = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!user) return LINK_FIRST;

  if (command.name === "disconnect") {
    const disconnected = await disconnectDiscordChannel(db, user.id, channel.channelId);
    if (!disconnected) {
      return notice("warning", "ไม่มีการผูกให้ยกเลิก", "ห้องนี้ไม่ได้ผูกกับโครงการที่คุณเป็น Owner หรือ Maintainer");
    }
    return notice(
      "success",
      "ยกเลิกการผูกห้องแล้ว",
      disconnected.wasLastChannel
        ? "KYRON จะไม่ตอบคำถามเรื่องโครงการในห้องนี้ โครงการไม่เหลือห้องที่ผูกไว้ การ์ดนัดหมายใน Discord จึงหยุดทำงานด้วย"
        : "KYRON จะไม่ตอบคำถามเรื่องโครงการในห้องนี้",
    );
  }

  try {
    const project = await connectDiscordChannel(db, user.id, command.projectId, channel);
    return notice(
      "success",
      "ผูกห้องแล้ว",
      `ห้องนี้ผูกกับโครงการ **${toPlainText(project)}** ถามได้ด้วย \`/kyron\` หรือเรียก KYRON ในห้อง`,
    );
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return cannotConnect("เลือกโครงการจากรายการ คุณต้องเป็น Owner หรือ Maintainer ของโครงการนั้น");
    }
    if (error instanceof ConflictError) {
      return cannotConnect("ห้องนี้ผูกกับโครงการอื่นอยู่แล้ว ต้องยกเลิกการผูกเดิมก่อน");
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
