import {
  areProjectMembers,
  findDiscordChannelProject,
  resolveDiscordUsers,
  resolveUserByIdentity,
  type SqlExecutor,
} from "@kyron/database";
import type {
  OpenCodeSessionTransport,
  UsageQuotaTracker,
  ValidationFailureCode,
} from "@kyron/opencode-client";
import { LINK_FIRST } from "./discord-commands.ts";
import { type BotMessage, formatAnswer, notice } from "./discord-messages.ts";
import { askKyron } from "./kyron-qa.ts";

export interface DiscordQuestion {
  discordUserId: string;
  channelId: string;
  question: string;
  /** The Discord IDs of everyone who will be able to read the answer, or null when not known. */
  listReaders: () => Promise<readonly string[] | null>;
}

const NOT_CONNECTED = notice(
  "warning",
  "ห้องนี้ยังถามไม่ได้",
  "ห้องนี้ไม่ได้ผูกกับโครงการที่คุณเข้าถึงได้ หรือโครงการนั้นปิดการเชื่อมต่อ Discord อยู่ ให้ Owner หรือ Maintainer ใช้ `/kyron-channel connect`",
);
const WITHHELD = notice(
  "warning",
  "งดตอบในห้องนี้",
  "มีคนที่อ่านห้องได้แต่ไม่มีสิทธิ์ดูโครงการ หรือตรวจไม่ได้ว่าใครอ่านห้องนี้ได้บ้าง ใช้ `/kyron` เพื่อรับคำตอบที่เห็นเฉพาะคุณ",
);
const NO_ASSISTANT = notice("warning", "ยังตอบคำถามไม่ได้", "server ของ KYRON ยังไม่ได้ตั้งค่า AI");
/** The heading of each refusal. The text below it says what to do. */
const REFUSALS: Record<ValidationFailureCode, string> = {
  empty_output: "AI ไม่ได้ให้คำตอบ",
  missing_citation: "คำตอบไม่มีแหล่งอ้างอิง",
  unpermitted_citation: "แหล่งอ้างอิงไม่ถูกต้อง",
  bad_link: "คำตอบมีลิงก์ที่ไม่รู้ที่มา",
  injection_or_secret_detected: "คำตอบอาจไม่ปลอดภัย",
  budget_exceeded: "คำถามกว้างเกินไป",
  quota_exceeded: "ถามครบโควตาแล้ว",
  provider_outage: "AI ยังตอบไม่ได้",
  cancelled: "ยกเลิกคำถามแล้ว",
};

/** Answers a question from a connected channel, only when every reader may see the project. */
export async function answerDiscordQuestion(
  deps: { db: SqlExecutor; transport?: OpenCodeSessionTransport; quota?: UsageQuotaTracker },
  { discordUserId, channelId, question, listReaders }: DiscordQuestion,
): Promise<BotMessage[]> {
  const { db, transport, quota } = deps;
  const asker = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!asker) return [LINK_FIRST];
  const project = await findDiscordChannelProject(db, asker.id, channelId);
  if (!project) return [NOT_CONNECTED];
  if (!transport) return [NO_ASSISTANT];

  /** The KYRON users who can read the answer, or none when one of them is not known. */
  const findAudience = async () => resolveDiscordUsers(db, (await listReaders()) ?? []);

  // It withholds the answer when there is no audience, or when someone in it is not in the project.
  const result = await askKyron({
    db,
    transport,
    quota,
    actorUserId: asker.id,
    projectId: project.id,
    conversationId: `discord:${channelId}`,
    question,
    channel: "shared",
    audienceUserIds: await findAudience(),
  });
  if (result.status === "withheld_private") return [WITHHELD];
  if (result.status === "rejected") {
    return [notice("warning", REFUSALS[result.code], result.safeMessage)];
  }

  // An answer can take most of a minute, and people, access or the connection may have changed.
  const audience = await findAudience();
  if ((await findDiscordChannelProject(db, asker.id, channelId))?.id !== project.id) {
    return [WITHHELD];
  }
  if (!(await areProjectMembers(db, asker.id, project.id, audience))) return [WITHHELD];

  return formatAnswer({ ...result, projectName: project.name });
}
