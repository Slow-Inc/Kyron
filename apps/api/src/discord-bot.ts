import type { SqlExecutor } from "@kyron/database";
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
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";
import {
  type DiscordCommand,
  type DiscordCommandEvent,
  runDiscordCommand,
  suggestProjects,
} from "./discord-commands.ts";

export const DISCORD_COMMANDS: readonly ChatInputApplicationCommandData[] = [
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

function readCommand({ commandName, options }: ChatInputCommandInteraction): DiscordCommand | null {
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

export async function handleInteraction(db: SqlExecutor, interaction: Interaction): Promise<void> {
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
      reply = await runDiscordCommand(db, {
        discordUserId: interaction.user.id,
        channel: readChannel(interaction),
        canManageChannel:
          interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false,
        command,
      });
    } catch (error) {
      logDiscordError("command", error);
      reply = "KYRON ทำคำสั่งนี้ไม่สำเร็จ กรุณาลองใหม่";
    }
    await interaction.editReply(reply);
  } catch (error) {
    logDiscordError("reply", error);
  }
}

/** Sets up the bot. It connects at login, and connects again by itself after a short drop. */
export function createDiscordBot(db: SqlExecutor): Client {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    allowedMentions: { parse: [] },
  });
  client.on(Events.Error, (error) => logDiscordError("client", error));
  client.on(Events.ShardError, (error) => logDiscordError("connection", error));
  // discord.js sends this only for its UNRECOVERABLE_CLOSE_CODES, when it will not connect again,
  // for example after the token was replaced. A short drop sends ShardReconnecting instead.
  client.on(Events.ShardDisconnect, ({ code }) => {
    console.error(`Discord bot stopped (close code ${code}). Start the API again to reconnect.`);
  });
  client.on(Events.InteractionCreate, (interaction) => void handleInteraction(db, interaction));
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
