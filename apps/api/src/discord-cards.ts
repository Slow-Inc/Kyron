import {
  type SchedulingRequestRecord,
  type SchedulingResponseAction,
  SchedulingResponseActionSchema,
} from "@kyron/contracts";
import {
  AccessDeniedError,
  ConflictError,
  type DiscordSchedulingCard,
  findDiscordSchedulingCard,
  resolveUserByIdentity,
  respondToSchedulingCard,
  type SqlExecutor,
  ValidationError,
} from "@kyron/database";
import { ButtonStyle, ComponentType, MessageFlags } from "discord.js";
import { LINK_FIRST } from "./discord-commands.ts";
import { toPlainText } from "./discord-handler.ts";

const STATUS: Record<SchedulingRequestRecord["status"], string> = {
  pending: "รอตอบรับ",
  approved: "ตอบรับครบแล้ว รอจอง",
  discuss: "ขอคุยเพิ่ม",
  declined: "ปฏิเสธ",
  booked: "จองแล้ว",
  expired: "หมดเวลาตอบ",
  conflict: "เวลาชนกัน",
};

export const CARD_ACTIONS: Record<SchedulingResponseAction, string> = {
  accept: "ตอบรับ",
  discuss: "ขอคุยเพิ่ม",
  decline: "ปฏิเสธ",
};

const BUTTON_STYLES = {
  accept: ButtonStyle.Success,
  discuss: ButtonStyle.Secondary,
  decline: ButtonStyle.Danger,
} as const;

const NOT_YOURS =
  "การ์ดนี้ใช้กับบัญชีของคุณไม่ได้ หรือโครงการปิดการเชื่อมต่อ Discord อยู่ เปิดหน้านัดหมายบนเว็บ KYRON แทน";
const NEEDS_REASON = "ต้องบอกเหตุผลที่ปฏิเสธ กดปุ่มปฏิเสธอีกครั้งแล้วพิมพ์เหตุผล";

const ACTIONS = SchedulingResponseActionSchema.options;

/** The action and the delivery of a card's button or its form, or null for anything else. */
export function readCardId(
  customId: string,
): { action: SchedulingResponseAction; deliveryId: string } | null {
  const [prefix, name, deliveryId] = customId.split(":");
  const action = ACTIONS.find((known) => known === name);
  return prefix === "kyron-card" && action && deliveryId ? { action, deliveryId } : null;
}

/** The card as it is now. It has buttons only while this person can still answer. */
export function formatSchedulingCard(card: DiscordSchedulingCard) {
  // Discord shows these in the reader's own language and time zone.
  const time = (iso: string) => `<t:${Math.floor(Date.parse(iso) / 1000)}:F>`;
  const isOver = card.status === "pending" && Date.now() > Date.parse(card.expiresAt);
  const status = isOver ? "expired" : card.status;
  const canAnswer =
    status === "pending" && !card.myAction && card.requestVersion === card.cardVersion;
  return {
    content: [
      `**คำขอนัดหมาย: ${toPlainText(card.title)}**`,
      `โครงการ: ${toPlainText(card.projectName)}`,
      `ผู้จัด: ${toPlainText(card.organizerName)}`,
      `เวลา: ${time(card.slotStart)} ถึง ${time(card.slotEnd)}`,
      `ตอบภายใน: ${time(card.expiresAt)}`,
      `สถานะ: ${STATUS[status]}`,
      ...(card.myAction ? [`คำตอบของคุณ: ${CARD_ACTIONS[card.myAction]}`] : []),
    ].join("\n"),
    components: canAnswer
      ? [
          {
            type: ComponentType.ActionRow as const,
            components: ACTIONS.map((action) => ({
              type: ComponentType.Button as const,
              style: BUTTON_STYLES[action],
              label: CARD_ACTIONS[action],
              customId: `kyron-card:${action}:${card.deliveryId}`,
            })),
          },
        ]
      : [],
    allowedMentions: { parse: [] },
    flags: MessageFlags.SuppressEmbeds as const,
  };
}

/**
 * Records the answer of the person whom the card was sent to. Returns the card as it is now, or a
 * text that explains why the card cannot be used.
 */
export async function answerSchedulingCard(
  db: SqlExecutor,
  answer: {
    /** The account that Discord itself reported for the click. */
    discordUserId: string;
    deliveryId: string;
    action: SchedulingResponseAction;
    reason?: string;
  },
): Promise<DiscordSchedulingCard | string> {
  const { discordUserId, deliveryId, action, reason } = answer;
  const user = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!user) return LINK_FIRST;
  const card = await findDiscordSchedulingCard(db, user.id, deliveryId);
  if (!card) return NOT_YOURS;
  try {
    await respondToSchedulingCard(db, user.id, card.projectId, card.requestId, {
      action,
      expectedVersion: card.cardVersion,
      reason,
    });
  } catch (error) {
    if (error instanceof ValidationError) return NEEDS_REASON;
    if (error instanceof AccessDeniedError) return NOT_YOURS;
    // Answered before, too late or changed by someone else. The card below shows which.
    if (!(error instanceof ConflictError)) throw error;
  }
  return (await findDiscordSchedulingCard(db, user.id, deliveryId)) ?? NOT_YOURS;
}
