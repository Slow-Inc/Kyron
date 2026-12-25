import type { SqlExecutor } from "@kyron/database";
import type { OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import {
  ApplicationCommandOptionType,
  ChannelType,
  type ChatInputApplicationCommandData,
  type ChatInputCommandInteraction,
  Client,
  Events,
  GatewayIntentBits,
  type Interaction,
  InteractionContextType,
  type Message,
  MessageFlags,
  PermissionFlagsBits,
  type TextChannel,
} from "discord.js";
import {
  type DiscordCommand,
  type DiscordCommandEvent,
  runDiscordCommand,
  suggestProjects,
  TEXT_CHANNEL_ONLY,
} from "./discord-commands.ts";
import { answerDiscordQuestion } from "./discord-handler.ts";

export interface DiscordBotDeps {
  db: SqlExecutor;
  /** Without it the bot still links accounts and channels, but cannot answer. */
  transport?: OpenCodeSessionTransport;
  quota?: UsageQuotaTracker;
}

const NO_QUESTION = "พิมพ์คำถามเรื่องโครงการหลัง /kyron";
const FAILED = "KYRON ทำคำสั่งนี้ไม่สำเร็จ กรุณาลองใหม่";
const MAX_MESSAGE = 2000;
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

/** Cuts a reply into parts that Discord accepts, at the end of a line where possible. */
export function splitReply(reply: string): string[] {
  const parts: string[] = [];
  let rest = reply;
  while (rest.length > MAX_MESSAGE) {
    const lineEnd = rest.lastIndexOf("\n", MAX_MESSAGE);
    let end = lineEnd > 0 ? lineEnd : MAX_MESSAGE;
    // An emoji can take two places. Do not cut between them.
    if (lineEnd <= 0 && /[\uD800-\uDBFF]/.test(rest.charAt(end - 1))) end -= 1;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return rest ? [...parts, rest] : parts;
}

function readCommand({
  commandName,
  options,
}: ChatInputCommandInteraction): DiscordCommand | { name: "ask"; question: string } | null {
  if (commandName === "kyron") {
    return { name: "ask", question: options.getString("question", true).trim() };
  }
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

/** The text of a message without the mention of the bot, or null when it does not ask the bot. */
function readQuestion({ author, webhookId, system, content, client }: Message): string | null {
  if (author.bot || webhookId || system) return null;
  const text = content.replace(new RegExp(`<@!?${client.user?.id}>`, "g"), "");
  return text === content ? null : text.trim();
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

/** Answers a message that mentions the bot. Everyone in the channel sees the reply. */
async function handleMessage(deps: DiscordBotDeps, message: Message): Promise<void> {
  try {
    const question = readQuestion(message);
    if (!question) return;
    const { channel } = message;
    let reply: string;
    try {
      reply =
        channel.type === ChannelType.GuildText
          ? await answerDiscordQuestion(deps, {
              discordUserId: message.author.id,
              channelId: message.channelId,
              question,
              listReaders: () => listReaders(channel),
            })
          : TEXT_CHANNEL_ONLY;
    } catch (error) {
      logDiscordError("answer", error);
      reply = FAILED;
    }
    for (const [index, content] of splitReply(reply).entries()) {
      await message.reply({
        content,
        flags: MessageFlags.SuppressEmbeds,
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
    if (!interaction.isChatInputCommand()) return;
    const command = readCommand(interaction);
    if (!command) return;

    // Discord waits only three seconds for the first answer.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let reply: string;
    try {
      const discordUserId = interaction.user.id;
      const channel = readChannel(interaction);
      if (command.name !== "ask") {
        reply = await runDiscordCommand(db, {
          discordUserId,
          channel,
          canManageChannel:
            interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false,
          command,
        });
      } else if (!command.question) {
        reply = NO_QUESTION;
      } else if (channel) {
        reply = await answerDiscordQuestion(deps, {
          discordUserId,
          channelId: channel.channelId,
          question: command.question,
          // The answer is ephemeral, so the sender is its only reader.
          listReaders: async () => [discordUserId],
        });
      } else {
        reply = TEXT_CHANNEL_ONLY;
      }
    } catch (error) {
      logDiscordError("command", error);
      reply = FAILED;
    }
    const [first = "", ...rest] = splitReply(reply);
    const allowedMentions = { parse: [] };
    await interaction.editReply({
      content: first,
      flags: MessageFlags.SuppressEmbeds,
      allowedMentions,
    });
    for (const content of rest) {
      await interaction.followUp({
        content,
        flags: MessageFlags.Ephemeral | MessageFlags.SuppressEmbeds,
        allowedMentions,
      });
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
