import {
  findDiscordChannelProject,
  resolveUserByIdentity,
  type SqlExecutor,
} from "@kyron/database";
import type { OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import { LINK_FIRST } from "./discord-commands.ts";
import { askKyron, formatCitedReply } from "./kyron-qa.ts";

export interface DiscordQuestion {
  discordUserId: string;
  channelId: string;
  question: string;
  /** The Discord IDs of everyone who will be able to read the answer, or null when not known. */
  listReaders: () => Promise<readonly string[] | null>;
}

const NOT_CONNECTED =
  "ห้องนี้ไม่ได้ผูกกับโครงการที่คุณเข้าถึงได้ หรือโครงการนั้นปิดการเชื่อมต่อ Discord อยู่ ให้ Owner หรือ Maintainer ใช้ /kyron-channel connect";
const WITHHELD =
  "งดตอบในห้องนี้ เพราะมีคนที่อ่านห้องได้แต่ไม่มีสิทธิ์ดูโครงการ หรือตรวจไม่ได้ว่าใครอ่านห้องนี้ได้บ้าง ใช้ /kyron เพื่อรับคำตอบที่เห็นเฉพาะคุณ";
const NO_ASSISTANT = "KYRON ยังตอบคำถามไม่ได้ เพราะ server ยังไม่ได้ตั้งค่า AI";

const PLAIN_ADDRESS = /^(https?|kyron):\/\/[^\s<>()[\]\\`*|]{1,500}$/;

/** People write the titles, IDs and addresses of sources, and one could hide a link in them. */
function toPlainText(text: string): string {
  const letters = Array.from(text.replace(/\s+/g, " "));
  const short = letters.length > 200 ? `${letters.slice(0, 200).join("")}…` : letters.join("");
  return short.replace(/[\\`*_~|<>[\](]/g, "\\$&");
}

/** Answers a question from a connected channel, only when every reader may see the project. */
export async function answerDiscordQuestion(
  deps: { db: SqlExecutor; transport?: OpenCodeSessionTransport; quota?: UsageQuotaTracker },
  { discordUserId, channelId, question, listReaders }: DiscordQuestion,
): Promise<string> {
  const { db, transport, quota } = deps;
  const asker = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!asker) return LINK_FIRST;
  const projectId = await findDiscordChannelProject(db, asker.id, channelId);
  if (!projectId) return NOT_CONNECTED;
  if (!transport) return NO_ASSISTANT;

  /** The KYRON users who can read the answer, or null unless all of them may see the project. */
  const findAudience = async (): Promise<string[] | null> => {
    const userIds: string[] = [];
    for (const reader of (await listReaders()) ?? []) {
      const user = await resolveUserByIdentity(db, "discord", reader);
      if (!user || (await findDiscordChannelProject(db, user.id, channelId)) !== projectId) {
        return null;
      }
      userIds.push(user.id);
    }
    return userIds.length > 0 ? userIds : null;
  };
  const audienceUserIds = await findAudience();
  if (!audienceUserIds) return WITHHELD;

  const result = await askKyron({
    db,
    transport,
    quota,
    actorUserId: asker.id,
    projectId,
    conversationId: `discord:${channelId}`,
    question,
    channel: "shared",
    audienceUserIds,
  });
  if (result.status === "withheld_private") return WITHHELD;
  if (result.status === "rejected") return result.safeMessage;

  // An answer can take most of a minute, and people, access or the connection may have changed.
  if (!(await findAudience())) return WITHHELD;

  const citations = result.citations.map((citation) => ({
    ...citation,
    id: toPlainText(citation.id),
    label: toPlainText(citation.label),
    url: PLAIN_ADDRESS.test(citation.url) ? citation.url : toPlainText(citation.url),
  }));
  // The same for the answer, because a model can repeat what it read.
  const answer = result.answer.replaceAll("](", "]\\(");
  return formatCitedReply(answer, citations, result.observedAt);
}
