import { createHash } from "node:crypto";
import {
  type CardDeliveryTransport,
  findDiscordSchedulingCard,
  type SqlExecutor,
} from "@kyron/database";
import type { OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import {
  ApplicationCommandOptionType,
  type ButtonInteraction,
  ChannelType,
  type ChatInputApplicationCommandData,
  type ChatInputCommandInteraction,
  Client,
  ComponentType,
  DiscordAPIError,
  Events,
  GatewayIntentBits,
  type Interaction,
  InteractionContextType,
  type Message,
  MessageFlags,
  type ModalSubmitInteraction,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type TextChannel,
  TextInputStyle,
} from "discord.js";
import {
  answerSchedulingCard,
  CARD_ACTIONS,
  formatSchedulingCard,
  readCardId,
} from "./discord-cards.ts";
import {
  type DiscordCommand,
  type DiscordCommandEvent,
  runDiscordCommand,
  suggestProjects,
  TEXT_CHANNEL_ONLY,
} from "./discord-commands.ts";
import { answerDiscordQuestion } from "./discord-handler.ts";
import { type BotMessage, notice } from "./discord-messages.ts";

export interface DiscordBotDeps {
  db: SqlExecutor;
  /** Without it the bot still links accounts and channels, but cannot answer. */
  transport?: OpenCodeSessionTransport;
  quota?: UsageQuotaTracker;
}

const NO_QUESTION = notice(
  "info",
  "อยากรู้เรื่องอะไร",
  "พิมพ์คำถามเรื่องโครงการต่อท้าย `@KYRON` หรือ `/kyron` ในข้อความเดียวกัน เช่น `งานไหนยังไม่เสร็จ` ดูวิธีใช้ทั้งหมดด้วย `/kyron-help`",
);
const FAILED = notice("danger", "ทำไม่สำเร็จ", "เกิดข้อผิดพลาดใน KYRON กรุณาลองใหม่");
const roleMentioned = (botId: string) =>
  `ข้อความนี้เรียก role ที่ชื่อเดียวกับบอต KYRON จึงอ่านคำถามไม่ได้ ตอนพิมพ์ \`@KYRON\` ให้เลือก <@${botId}> ที่มีป้าย APP หรือใช้ \`/kyron\` แทน`;
/** For a message that only one person sees. */
const PRIVATE = [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] as const;
/** The most people that Discord lists in one request. */
const MAX_MEMBERS = 1000;

export const DISCORD_COMMANDS: readonly ChatInputApplicationCommandData[] = [
  {
    name: "kyron",
    description: "ถาม KYRON เรื่องโครงการของห้องนี้ คำตอบเห็นเฉพาะคุณ",
    contexts: [InteractionContextType.Guild],
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: "question",
        description: "คำถามเรื่องโครงการ",
        required: true,
      },
    ],
  },
  { name: "kyron-help", description: "ดูวิธีใช้ KYRON และคำสั่งทั้งหมด" },
  {
    name: "kyron-link",
    description: "เชื่อมบัญชี Discord นี้กับบัญชี KYRON ของคุณ",
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: "code",
        description: "รหัสที่คุณขอเองบนเว็บ KYRON อย่าใช้รหัสที่คนอื่นส่งให้",
        required: true,
      },
    ],
  },
  {
    name: "kyron-channel",
    description: "ผูกห้องนี้กับโครงการใน KYRON",
    contexts: [InteractionContextType.Guild],
    defaultMemberPermissions: PermissionFlagsBits.ManageChannels,
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "connect",
        description: "ผูกห้องนี้กับโครงการที่คุณเป็น Owner หรือ Maintainer",
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: "project",
            description: "เลือกโครงการจากรายการ",
            required: true,
            autocomplete: true,
          },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "disconnect",
        description: "ยกเลิกการผูกห้องนี้กับโครงการ",
      },
    ],
  },
];

/** Logs only the kind of error: messages from discord.js can contain a URL with a token. */
export function logDiscordError(action: string, error: unknown): void {
  console.error(`Discord ${action} failed: ${error instanceof Error ? error.name : "unknown"}`);
}

function readCommand({
  commandName,
  options,
}: ChatInputCommandInteraction): DiscordCommand | { name: "ask"; question: string } | null {
  if (commandName === "kyron") {
    return { name: "ask", question: options.getString("question", true).trim() };
  }
  if (commandName === "kyron-help") return { name: "help" };
  if (commandName === "kyron-link") {
    return { name: "link", code: options.getString("code", true) };
  }
  if (commandName !== "kyron-channel") return null;
  const subcommand = options.getSubcommand();
  if (subcommand === "connect") {
    return { name: "connect", projectId: options.getString("project", true) };
  }
  return subcommand === "disconnect" ? { name: "disconnect" } : null;
}

function readChannel(interaction: ChatInputCommandInteraction): DiscordCommandEvent["channel"] {
  if (!interaction.inCachedGuild() || interaction.channel?.type !== ChannelType.GuildText) {
    return null;
  }
  const { guildId, channelId, channel } = interaction;
  return { guildId, channelId, name: channel.name };
}

/** Everyone but this bot who can read the channel, or null when Discord does not tell. */
async function listReaders(channel: TextChannel): Promise<string[] | null> {
  try {
    // Needs the Server Members Intent in the application's settings. The bot does not ask for it
    // when it connects, because Discord would refuse the whole connection when it is turned off.
    const [members, , current] = await Promise.all([
      channel.guild.members.list({ limit: MAX_MEMBERS, cache: false }),
      // The bot's own copy of the roles, the owner and the permissions can be old after a drop.
      channel.guild.fetch(),
      channel.fetch(),
    ]);
    if (members.size >= MAX_MEMBERS) return null;
    // A channel that changed its type is a new object, and the old one is not kept up to date.
    if (current.type !== ChannelType.GuildText) return null;
    return members
      .filter((member) => current.permissionsFor(member).has(PermissionFlagsBits.ViewChannel))
      .map((member) => member.id)
      .filter((id) => id !== channel.client.user.id);
  } catch (error) {
    logDiscordError("member list", error);
    return null;
  }
}

/** What to reply to a message, or null when it is not for the bot. */
async function answerMessage(deps: DiscordBotDeps, message: Message): Promise<BotMessage[] | null> {
  const { author, channel, client, content, mentions } = message;
  if (author.bot || message.webhookId || message.system) return null;
  const question = content.replace(new RegExp(`<@!?${client.user.id}>`, "g"), "");
  const mentionsBot = question !== content;
  // Discord gives the bot a role with the same name, and people pick it by mistake.
  const mentionsRole = mentions.roles.some((role) => role.tags?.botId === client.user.id);
  if (!mentionsBot && !mentionsRole) return null;

  if (!mentionsBot) return [notice("info", "เรียกบอตแทน role", roleMentioned(client.user.id))];
  if (channel.type !== ChannelType.GuildText) return [TEXT_CHANNEL_ONLY];
  if (!question.trim()) return [NO_QUESTION];
  try {
    return await answerDiscordQuestion(deps, {
      discordUserId: author.id,
      channelId: channel.id,
      question: question.trim(),
      listReaders: () => listReaders(channel),
    });
  } catch (error) {
    logDiscordError("answer", error);
    return [FAILED];
  }
}

/** Answers a message that mentions the bot. Everyone in the channel sees the reply. */
async function handleMessage(deps: DiscordBotDeps, message: Message): Promise<void> {
  try {
    const parts = (await answerMessage(deps, message)) ?? [];
    for (const [index, part] of parts.entries()) {
      await message.reply({
        ...part,
        failIfNotExists: false,
        // Discord sends one message for each nonce, even when two processes answer.
        nonce: `${message.id}-${index}`,
        enforceNonce: true,
      });
    }
  } catch (error) {
    logDiscordError("reply", error);
  }
}

/** Answers a scheduling card. Every check uses the account that Discord reports for the click. */
async function handleCard(
  db: SqlExecutor,
  interaction: ButtonInteraction | ModalSubmitInteraction,
): Promise<void> {
  const { customId } = interaction;
  const card = readCardId(customId);
  if (!card) return;
  const { action, deliveryId } = card;
  if (interaction.isButton() && action !== "accept") {
    // Discord takes a form only as the first answer, within three seconds.
    await interaction.showModal({
      custom_id: customId,
      title: CARD_ACTIONS[action],
      components: [
        {
          type: ComponentType.Label,
          label: "เหตุผล",
          component: {
            type: ComponentType.TextInput,
            custom_id: "reason",
            style: TextInputStyle.Paragraph,
            required: action === "decline",
            max_length: 500,
          },
        },
      ],
    });
    return;
  }
  await interaction.deferUpdate();
  let result: Awaited<ReturnType<typeof answerSchedulingCard>>;
  try {
    result = await answerSchedulingCard(db, {
      discordUserId: interaction.user.id,
      deliveryId,
      action,
      reason: interaction.isModalSubmit()
        ? interaction.fields.getTextInputValue("reason")
        : undefined,
    });
  } catch (error) {
    logDiscordError("scheduling card", error);
    result = { notice: FAILED };
  }
  if ("notice" in result) {
    // The card stays as it is, so that its owner can still use it.
    await interaction.followUp({ ...result.notice, flags: PRIVATE });
    return;
  }
  // A card from before this design has its text here, and Discord does not allow both.
  const oldText = interaction.message?.content ? { content: null } : {};
  await interaction.editReply({ ...oldText, ...formatSchedulingCard(result.card) });
}

export async function handleInteraction(
  deps: DiscordBotDeps,
  interaction: Interaction,
): Promise<void> {
  const { db } = deps;
  try {
    if (interaction.isAutocomplete()) {
      if (interaction.commandName !== "kyron-channel") return;
      const typed = interaction.options.getFocused();
      await interaction.respond(await suggestProjects(db, interaction.user.id, typed));
      return;
    }
    if (!interaction.isChatInputCommand()) {
      if (interaction.isButton() || interaction.isModalSubmit()) await handleCard(db, interaction);
      return;
    }
    const command = readCommand(interaction);
    if (!command) return;

    // Discord waits only three seconds for the first answer.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let reply: BotMessage[];
    try {
      const discordUserId = interaction.user.id;
      const channel = readChannel(interaction);
      if (command.name !== "ask") {
        reply = [
          await runDiscordCommand(db, {
            discordUserId,
            channel,
            canManageChannel:
              interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false,
            command,
          }),
        ];
      } else if (!command.question) {
        reply = [NO_QUESTION];
      } else if (channel) {
        reply = await answerDiscordQuestion(deps, {
          discordUserId,
          channelId: channel.channelId,
          question: command.question,
          // The answer is ephemeral, so the sender is its only reader.
          listReaders: async () => [discordUserId],
        });
      } else {
        reply = [TEXT_CHANNEL_ONLY];
      }
    } catch (error) {
      logDiscordError("command", error);
      reply = [FAILED];
    }
    const allowedMentions = { parse: [] };
    const [first, ...rest] = reply;
    await interaction.editReply({ ...first, allowedMentions });
    for (const part of rest) {
      await interaction.followUp({ ...part, flags: PRIVATE, allowedMentions });
    }
  } catch (error) {
    logDiscordError("reply", error);
  }
}

/** Sets up the bot. It connects at login, and connects again by itself after a short drop. */
export function createDiscordBot(deps: DiscordBotDeps): Client {
  const client = new Client({
    // Discord includes the text of a message that mentions the bot without a privileged intent.
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
    allowedMentions: { parse: [] },
  });
  client.on(Events.Error, (error) => logDiscordError("client", error));
  client.on(Events.ShardError, (error) => logDiscordError("connection", error));
  // discord.js sends this only for its UNRECOVERABLE_CLOSE_CODES, when it will not connect again,
  // for example after the token was replaced. A short drop sends ShardReconnecting instead.
  client.on(Events.ShardDisconnect, ({ code }) => {
    console.error(`Discord bot stopped (close code ${code}). Start the API again to reconnect.`);
  });
  client.on(Events.InteractionCreate, (interaction) => void handleInteraction(deps, interaction));
  const received = new Set<string>();
  client.on(Events.MessageCreate, (message) => {
    // Discord can send a message again after a reconnect.
    if (received.has(message.id)) return;
    received.add(message.id);
    for (const id of received) {
      if (received.size <= 1000) break;
      received.delete(id);
    }
    void handleMessage(deps, message);
  });
  client.once(Events.ClientReady, async ({ application }) => {
    try {
      // Adds or updates each command by its name, and leaves the application's other commands.
      for (const command of DISCORD_COMMANDS) await application.commands.create(command);
      console.log("Discord bot is ready");
    } catch (error) {
      logDiscordError("command registration", error);
    }
  });
  return client;
}

/** The web app works without the bot, so a login that fails is logged and does not stop the API. */
export async function loginDiscordBot(bot: Client, token: string): Promise<void> {
  await bot.login(token).catch((error: unknown) => logDiscordError("login", error));
}

/** Sends scheduling cards. The reasons it throws are shown to the people of the project. */
export function createSchedulingCardTransport(
  db: SqlExecutor,
  bot: Client | undefined,
): CardDeliveryTransport {
  return {
    async sendCard({ channel, deliveryId, recipientUserId }) {
      // The inbox on the web reads the request itself, so there is nothing to send.
      if (channel === "web_inbox") return { externalMessageId: null };
      if (channel !== "discord_card") throw new Error("This delivery channel is not supported");
      if (!bot) throw new Error("The Discord bot is not set up");
      const card = await findDiscordSchedulingCard(db, recipientUserId, deliveryId).catch(
        (error: unknown) => {
          logDiscordError("scheduling card", error);
          throw new Error("KYRON could not read the card");
        },
      );
      if (!card) {
        throw new Error("The project has no connected Discord, or the recipient left the project");
      }
      if (!card.discordUserId) throw new Error("The recipient has not linked a Discord account");
      try {
        // Only this person can read their direct messages with the bot.
        const message = await bot.users.send(card.discordUserId, {
          ...formatSchedulingCard(card),
          // A retry after a lost answer gives the message that Discord already has. Its nonce can
          // have at most 25 characters.
          nonce: createHash("sha256").update(deliveryId).digest("hex").slice(0, 25),
          enforceNonce: true,
        });
        return { externalMessageId: message.id };
      } catch (error) {
        logDiscordError("scheduling card", error);
        throw new Error(
          error instanceof DiscordAPIError &&
            error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser
            ? "The recipient does not accept direct messages from the bot"
            : "The bot could not send the card through Discord",
        );
      }
    },
  };
}
