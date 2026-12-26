import type { ToolCitation } from "@kyron/mcp-tools";
import {
  ButtonStyle,
  type ComponentInContainerData,
  ComponentType,
  type ContainerComponentData,
  MessageFlags,
  type TextDisplayComponentData,
} from "discord.js";

/**
 * The colour at the side of a message, only for a result. Everything else has none. Discord does
 * not tell which theme a reader uses, so each is a middle tone with a contrast of at least 3:1 on
 * both, and the text always says the same in words.
 */
export const COLORS = { success: 0x15945a, warning: 0xc27803, danger: 0xe5395c } as const;

/** One message of the bot: a box with text, lines and buttons. */
export interface BotMessage {
  flags: MessageFlags.IsComponentsV2;
  components: [ContainerComponentData<ComponentInContainerData>];
}

/** The most text that Discord accepts in all parts of one message together. */
const MAX_TEXT = 4000;
/**
 * An address that a button can open, and its host. One that Discord does not accept would make it
 * refuse the whole message, and one with a user name can look like another site. A name with
 * `xn--` has no button, because Node versions do not agree on which of these names are valid.
 */
const BUTTON_ADDRESS =
  /^https?:\/\/((?:(?!xn--)[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,})(?::\d{1,5})?(?:[/?#]\S*)?$/i;
const MAX_BUTTON_ADDRESS = 512;
/** Shown as it is, also with `_` or `~`: a backslash before them would become part of the address. */
const PLAIN_ADDRESS = /^https?:\/\/[^\s<>()[\]\\`*|]{1,200}$/;
/** An address inside KYRON, which nothing outside the web app can open. */
const KYRON_ADDRESS = /^kyron:\/\/projects\/[^/]+\/(features|documents|decisions)\//;
/** The titles of the pages in the web app that show these sources. */
const KYRON_PAGES: Record<string, string> = {
  features: "หน้าภาพรวมและงาน บนเว็บ KYRON",
  documents: "หน้าคลังความรู้และมติ บนเว็บ KYRON",
  decisions: "หน้าคลังความรู้และมติ บนเว็บ KYRON",
};

export const LINE = { type: ComponentType.Separator } as const;

export function textBlock(content: string): TextDisplayComponentData {
  return { type: ComponentType.TextDisplay, content };
}

export function boxMessage(components: ComponentInContainerData[], accentColor?: number) {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [{ type: ComponentType.Container, accentColor, components }],
  } satisfies BotMessage;
}

/** A short message of the bot itself. */
export function notice(
  kind: "info" | keyof typeof COLORS,
  title: string,
  description: string,
): BotMessage {
  const color = kind === "info" ? undefined : COLORS[kind];
  return boxMessage([textBlock(`**${title}**\n${description}`)], color);
}

/** People write names, titles, IDs and addresses, and one could hide a link in them. */
export function toPlainText(text: string, max = 200): string {
  const letters = Array.from(text.replace(/\s+/g, " "));
  const short = letters.length > max ? `${letters.slice(0, max).join("")}…` : letters.join("");
  return short.replace(/[\\`*_~|<>[\](]/g, "\\$&");
}

/** Shortens a long title in "title · facts", so that the facts after it stay. */
function shortenTitle(label: string): string {
  return label.replace(/^(.{99}).{2,}( · [^·]*)$/su, "$1…$2");
}

/** Discord shows this in the reader's own language and time zone. */
export function toDiscordTime(iso: string, style: "F" | "f" | "t" | "d"): string {
  return `<t:${Math.floor(Date.parse(iso) / 1000)}:${style}>`;
}

/**
 * An answer, which has at most 2,000 characters, and below a line its numbered sources. Sources
 * that do not fit get a message of their own.
 */
export function formatAnswer({
  answer,
  citations,
  observedAt,
  projectName,
}: {
  answer: string;
  citations: readonly ToolCitation[];
  observedAt: string;
  projectName: string;
}): BotMessage[] {
  let text = answer;
  let sourcesLength = 0;
  // KYRON allows at most five sources, and Discord 40 parts in a message.
  const sources = citations.map(({ id, label, url, observedAt: updatedAt }, index) => {
    const mark = `[${index + 1}]`;
    text = text.replaceAll(`[${id}]`, mark);
    const canOpen = url.length <= MAX_BUTTON_ADDRESS && URL.canParse(url);
    const host = canOpen && BUTTON_ADDRESS.exec(url)?.[1];
    const page = KYRON_PAGES[KYRON_ADDRESS.exec(url)?.[1] ?? ""];
    // The host shows where the button goes, because people write the names of sources.
    const place = host || page || (PLAIN_ADDRESS.test(url) ? url : toPlainText(url));
    const block = textBlock(
      `**${mark}** ${toPlainText(shortenTitle(label), 160)}\n-# ${place} · ข้อมูล ณ ${toDiscordTime(updatedAt, "d")}`,
    );
    sourcesLength += block.content.length;
    if (!host) return block;
    return {
      type: ComponentType.Section as const,
      components: [block],
      accessory: {
        type: ComponentType.Button as const,
        style: ButtonStyle.Link as const,
        label: "เปิด",
        url,
      },
    };
  });
  // A model can repeat a hidden link that it read.
  text = text.replaceAll("](", "]\\(");

  const heading = `-# ${toPlainText(projectName, 100)} · ข้อมูล ณ ${toDiscordTime(observedAt, "f")}`;
  const answerParts = [textBlock(heading), textBlock(text)];
  if (!sources.length) return [boxMessage(answerParts)];
  return heading.length + text.length + sourcesLength > MAX_TEXT
    ? [boxMessage(answerParts), boxMessage(sources)]
    : [boxMessage([...answerParts, LINE, ...sources])];
}
