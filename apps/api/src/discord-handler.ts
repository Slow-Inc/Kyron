import { resolveUserByIdentity, type SqlExecutor } from "@kyron/database";
import type { OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import { type AskKyronResult, askKyron } from "./kyron-qa.ts";

export interface DiscordMessageEvent {
  botUserId: string;
  authorExternalId: string;
  channelId: string;
  projectId: string;
  content: string;
  audienceExternalIds?: readonly string[];
}

export interface DiscordSlashCommandEvent {
  commandName: string;
  authorExternalId: string;
  channelId: string;
  projectId: string;
  question: string;
  audienceExternalIds?: readonly string[];
}

export type DiscordHandlerResult =
  { ignored: true } | { ignored: false; reply: string; result: AskKyronResult };

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractMentionQuestion(content: string, botUserId: string): string | null {
  const mentionPattern = new RegExp(`<@!?${escapeRegExp(botUserId)}>`, "g");
  if (!mentionPattern.test(content)) return null;
  const cleaned = content.replace(mentionPattern, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

async function resolveAndAsk(params: {
  db: SqlExecutor;
  transport: OpenCodeSessionTransport;
  quota?: UsageQuotaTracker;
  authorExternalId: string;
  channelId: string;
  projectId: string;
  question: string;
  audienceExternalIds?: readonly string[];
}): Promise<DiscordHandlerResult> {
  const author = await resolveUserByIdentity(params.db, "discord", params.authorExternalId);
  if (!author) {
    const withheld: AskKyronResult = {
      status: "withheld_private",
      safeMessage: "บัญชี Discord นี้ยังไม่ได้เชื่อมกับ KYRON หรือไม่มีสิทธิ์เข้าถึงโครงการนี้",
    };
    return { ignored: false, reply: withheld.safeMessage, result: withheld };
  }

  let audienceUserIds: string[] | undefined;
  if (params.audienceExternalIds && params.audienceExternalIds.length > 0) {
    audienceUserIds = [];
    for (const extId of params.audienceExternalIds) {
      const resolved = await resolveUserByIdentity(params.db, "discord", extId);
      if (!resolved) {
        const withheld: AskKyronResult = {
          status: "withheld_private",
          safeMessage:
            "งดตอบข้อมูลโครงการส่วนตัวในห้องที่มีผู้ที่ยังไม่ได้ยืนยันสิทธิ์ กรุณาถามในห้องที่ได้รับอนุญาตหรือบนเว็บ KYRON",
        };
        return { ignored: false, reply: withheld.safeMessage, result: withheld };
      }
      audienceUserIds.push(resolved.id);
    }
  }

  const result = await askKyron({
    db: params.db,
    transport: params.transport,
    quota: params.quota,
    actorUserId: author.id,
    projectId: params.projectId,
    conversationId: `discord:${params.channelId}`,
    question: params.question,
    channel: "shared",
    audienceUserIds,
  });

  const reply =
    result.status === "answered" || result.status === "unknown"
      ? result.formattedReply
      : result.safeMessage;

  return { ignored: false, reply, result };
}

export async function handleDiscordMessage(
  event: DiscordMessageEvent,
  deps: { db: SqlExecutor; transport: OpenCodeSessionTransport; quota?: UsageQuotaTracker },
): Promise<DiscordHandlerResult> {
  const question = extractMentionQuestion(event.content, event.botUserId);
  if (!question) {
    return { ignored: true };
  }
  return resolveAndAsk({
    ...deps,
    authorExternalId: event.authorExternalId,
    channelId: event.channelId,
    projectId: event.projectId,
    question,
    audienceExternalIds: event.audienceExternalIds,
  });
}

export async function handleDiscordSlashCommand(
  event: DiscordSlashCommandEvent,
  deps: { db: SqlExecutor; transport: OpenCodeSessionTransport; quota?: UsageQuotaTracker },
): Promise<DiscordHandlerResult> {
  if (event.commandName !== "kyron" || !event.question.trim()) {
    return { ignored: true };
  }
  return resolveAndAsk({
    ...deps,
    authorExternalId: event.authorExternalId,
    channelId: event.channelId,
    projectId: event.projectId,
    question: event.question.trim(),
    audienceExternalIds: event.audienceExternalIds,
  });
}
