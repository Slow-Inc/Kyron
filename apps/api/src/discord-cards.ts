import {
  SCHEDULING_STATUS_LABELS,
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
import { ButtonStyle, ComponentType, type InteractionButtonComponentData } from "discord.js";
import { LINK_FIRST } from "./discord-commands.ts";
import {
  type BotMessage,
  boxMessage,
  COLORS,
  LINE,
  notice,
  textBlock,
  toDiscordTime,
  toPlainText,
} from "./discord-messages.ts";

export const CARD_ACTIONS: Record<SchedulingResponseAction, string> = {
  accept: "ตอบรับ",
  discuss: "ขอคุยเพิ่ม",
  decline: "ปฏิเสธ",
};

/** A status without a colour here has no result yet, or no longer needs one. */
const STATUS_COLORS: Partial<Record<keyof typeof SCHEDULING_STATUS_LABELS, number>> = {
  approved: COLORS.success,
  booked: COLORS.success,
  discuss: COLORS.warning,
  conflict: COLORS.warning,
  declined: COLORS.danger,
};
const DAY = 86_400_000;

const NOT_YOURS = notice(
  "warning",
  "ใช้การ์ดนี้ไม่ได้",
  "การ์ดนี้ใช้กับบัญชีของคุณไม่ได้ หรือโครงการปิดการเชื่อมต่อ Discord อยู่ เปิดหน้านัดหมายบนเว็บ KYRON แทน",
);
const NEEDS_REASON = notice(
  "warning",
  "ยังไม่ได้บันทึกคำตอบ",
  "ต้องบอกเหตุผลที่ปฏิเสธ กดปุ่มปฏิเสธอีกครั้งแล้วพิมพ์เหตุผล",
);

const ACTIONS = SchedulingResponseActionSchema.options;

/** The action and the delivery of a card's button or its form, or null for anything else. */
export function readCardId(
  customId: string,
): { action: SchedulingResponseAction; deliveryId: string } | null {
  const [prefix, name, deliveryId, ...rest] = customId.split(":");
  const action = ACTIONS.find((known) => known === name);
  return prefix === "kyron-card" && action && deliveryId && !rest.length
    ? { action, deliveryId }
    : null;
}

/** The card as it is now. It has buttons only while this person can still answer. */
export function formatSchedulingCard(card: DiscordSchedulingCard) {
  const { slotStart, slotEnd, myAction } = card;
  const isOpen = card.status === "pending" || card.status === "approved";
  const isOver = isOpen && Date.now() > Date.parse(card.expiresAt);
  const status = isOver ? "expired" : card.status;
  const canAnswer = status === "pending" && !myAction && card.requestVersion === card.cardVersion;

  const request = textBlock(
    `-# คำขอนัดหมาย · ${toPlainText(card.projectName, 100)}\n### ${toPlainText(card.title)}\nจัดโดย ${toPlainText(card.organizerName, 100)}`,
  );
  const isShort = Date.parse(slotEnd) - Date.parse(slotStart) < DAY;
  const time = `${toDiscordTime(slotStart, "F")} ถึง ${toDiscordTime(slotEnd, isShort ? "t" : "F")}`;
  const deadline = `\nตอบภายใน ${toDiscordTime(card.expiresAt, "f")}`;
  const answer = myAction ? ` · คุณเลือก${CARD_ACTIONS[myAction]}` : "";
  return {
    ...boxMessage(
      [
        request,
        LINE,
        textBlock(canAnswer ? time + deadline : time),
        LINE,
        textBlock(`**${SCHEDULING_STATUS_LABELS[status]}**${answer}`),
        ...(canAnswer
          ? [
              {
                type: ComponentType.ActionRow as const,
                components: ACTIONS.map(
                  (action): InteractionButtonComponentData => ({
                    type: ComponentType.Button,
                    // One main button. A refusal opens a form first, so it needs no red.
                    style: action === "accept" ? ButtonStyle.Primary : ButtonStyle.Secondary,
                    label: CARD_ACTIONS[action],
                    customId: `kyron-card:${action}:${card.deliveryId}`,
                  }),
                ),
              },
            ]
          : []),
      ],
      STATUS_COLORS[status],
    ),
    allowedMentions: { parse: [] },
  };
}

/**
 * Records the answer of the person whom the card was sent to. Returns the card as it is now, or a
 * notice that explains why the card cannot be used.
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
): Promise<{ card: DiscordSchedulingCard } | { notice: BotMessage }> {
  const { discordUserId, deliveryId, action, reason } = answer;
  const user = await resolveUserByIdentity(db, "discord", discordUserId);
  if (!user) return { notice: LINK_FIRST };
  const card = await findDiscordSchedulingCard(db, user.id, deliveryId);
  if (!card) return { notice: NOT_YOURS };
  try {
    await respondToSchedulingCard(db, user.id, card.projectId, card.requestId, {
      action,
      expectedVersion: card.cardVersion,
      reason,
    });
  } catch (error) {
    if (error instanceof ValidationError && action === "decline") {
      return { notice: NEEDS_REASON };
    }
    if (error instanceof AccessDeniedError) return { notice: NOT_YOURS };
    // Answered before, too late or changed by someone else. The card below shows which.
    if (!(error instanceof ConflictError)) throw error;
  }
  const current = await findDiscordSchedulingCard(db, user.id, deliveryId);
  return current ? { card: current } : { notice: NOT_YOURS };
}
