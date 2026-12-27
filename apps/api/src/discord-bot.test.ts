import { EventEmitter } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { applyMigrations, createDiscordLinkCode, resolveUserByIdentity } from "@kyron/database";
import {
  ApplicationCommandOptionType,
  ChannelType,
  Events,
  GatewayIntentBits,
  type Interaction,
  PermissionFlagsBits,
  PermissionsBitField,
} from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDiscordBot,
  DISCORD_COMMANDS,
  handleInteraction,
  loginDiscordBot,
} from "./discord-bot.ts";
import { textOf } from "./discord-test-text.ts";

let db: PGlite;

/** The parts of a discord.js interaction that the bot reads, and what it answered. */
function command(
  commandName: string,
  { options = {}, subcommand, ...rest }: Record<string, unknown> = {},
) {
  const values = options as Record<string, string>;
  const interaction = {
    commandName,
    user: { id: "disc-lead" },
    inCachedGuild: () => true,
    guildId: "guild-1",
    channelId: "chan-1",
    channel: { type: ChannelType.GuildText, name: "atlas-dev" },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageChannels),
    options: {
      getString: (name: string) => values[name],
      getSubcommand: () => subcommand,
      getFocused: () => values.project ?? "",
    },
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    deferReply: vi.fn(async () => {}),
    editReply: vi.fn(async (_reply: object) => {}),
    respond: vi.fn(async () => {}),
    ...rest,
  };
  return {
    ...interaction,
    send: () => handleInteraction({ db }, interaction as unknown as Interaction),
  };
}
const replyTo = async (interaction: ReturnType<typeof command>) => {
  await interaction.send();
  // Discord hides the reply from everyone else only when the first answer asks for it.
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: 64 });
  return textOf(interaction.editReply.mock.calls[0]?.[0]);
};
const connect = (rest: Record<string, unknown> = {}) =>
  command("kyron-channel", {
    subcommand: "connect",
    options: { project: "proj-alpha" },
    ...rest,
  });
const channels = async () => (await db.query(`SELECT * FROM discord_channel_bindings`)).rows;

beforeEach(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
    INSERT INTO users (id, email, display_name) VALUES ('user-lead', 'lead@example.com', 'Mina');
    INSERT INTO projects (id, workspace_id, slug, name)
      VALUES ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
      VALUES ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner');
  `);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.close();
});

describe("Discord commands from Discord to KYRON (#107)", () => {
  it("links the sender, then connects and disconnects the channel", async () => {
    const { code } = await createDiscordLinkCode(db, "user-lead");
    expect(await replyTo(command("kyron-link", { options: { code } }))).toContain("Mina");
    expect((await resolveUserByIdentity(db, "discord", "disc-lead"))?.id).toBe("user-lead");

    const typing = command("kyron-channel", {
      options: { project: "atl" },
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
    });
    await typing.send();
    expect(typing.respond).toHaveBeenCalledWith([{ name: "Atlas Auth", value: "proj-alpha" }]);

    expect(await replyTo(connect())).toContain("Atlas Auth");
    expect(await channels()).toMatchObject([
      { guild_id: "guild-1", channel_id: "chan-1", channel_name: "atlas-dev" },
    ]);
    expect(await replyTo(command("kyron-channel", { subcommand: "disconnect" }))).toContain(
      "ยกเลิก",
    );
    expect(await channels()).toEqual([]);
  });

  it("explains every command to anyone, anywhere, even when the database does not work", async () => {
    await db.exec(`DROP TABLE user_identities CASCADE`);
    const help = await replyTo(
      command("kyron-help", {
        user: { id: "disc-nobody" },
        channel: null,
        memberPermissions: null,
      }),
    );
    for (const { name, options = [] } of DISCORD_COMMANDS) {
      if (name === "kyron-help") continue;
      const parts = options.filter(({ type }) => type === ApplicationCommandOptionType.Subcommand);
      const usages = parts.length ? parts.map((part) => `/${name} ${part.name}`) : [`/${name}`];
      for (const usage of usages) expect(help).toContain(`\`${usage}\``);
    }
    expect(help).toContain("`@KYRON`");
    // Without a place where it works, Discord offers it in direct messages too.
    expect(DISCORD_COMMANDS.find(({ name }) => name === "kyron-help")).not.toHaveProperty(
      "contexts",
    );
  });

  it("connects only a server text channel that the sender manages", async () => {
    const { code } = await createDiscordLinkCode(db, "user-lead");
    await command("kyron-link", { options: { code } }).send();
    for (const refused of [
      connect({ memberPermissions: new PermissionsBitField(PermissionFlagsBits.SendMessages) }),
      connect({ memberPermissions: null }),
      connect({ channel: { type: ChannelType.PublicThread, name: "thread" } }),
      connect({ channel: null }),
      connect({ inCachedGuild: () => false }),
    ]) {
      expect(await replyTo(refused)).not.toContain("Atlas");
      expect(await channels()).toEqual([]);
    }
  });

  it("leaves commands that it does not know alone", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { code } = await createDiscordLinkCode(db, "user-lead");
    await command("kyron-link", { options: { code } }).send();
    await connect().send();
    const typing = { isAutocomplete: () => true, isChatInputCommand: () => false };
    for (const unknown of [
      command("other"),
      command("other", typing),
      command("kyron-channel", { subcommand: "other" }),
    ]) {
      await unknown.send();
      expect(unknown.deferReply).not.toHaveBeenCalled();
      expect(unknown.respond).not.toHaveBeenCalled();
    }
    expect(await channels()).toHaveLength(1);
    expect(log).not.toHaveBeenCalled();
  });

  it("answers safely and logs no detail when a command fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = connect({ user: undefined });
    expect(await replyTo(failing)).toContain("ลองใหม่");
    const unreachable = connect({
      deferReply: vi.fn(async () => {
        throw new Error("POST https://discord.com/api/interactions/1/secret-token/callback");
      }),
    });
    await expect(unreachable.send()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-token");
  });

  it("registers the commands, answers them and reports a lost connection", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const bot = createDiscordBot({ db });
    try {
      const create = vi.fn(async (_command: { name: string }) => {});
      bot.emit(Events.ClientReady, { application: { commands: { create } } } as never);
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(4));
      const names = create.mock.calls.map(([item]) => item.name);
      expect(names).toEqual(["kyron", "kyron-help", "kyron-link", "kyron-channel"]);

      const wrongCode = command("kyron-link", { options: { code: "nope" } });
      bot.emit(Events.InteractionCreate, wrongCode as unknown as Interaction);
      await vi.waitFor(() => expect(wrongCode.editReply).toHaveBeenCalledOnce());

      bot.emit(Events.Error, new Error("Bad token: secret-token"));
      bot.emit(Events.ShardError, new Error("wss://gateway/?token=secret-token"), 0);
      // 4004: Discord no longer accepts the token, so the bot does not connect again.
      bot.emit(Events.ShardDisconnect, { code: 4004 } as never, 0);
      const logged = log.mock.calls.flat().join("\n");
      expect(logged).toContain("client failed");
      expect(logged).toContain("connection failed");
      expect(logged).toContain("4004");
      expect(logged).not.toContain("secret-token");
    } finally {
      await bot.destroy();
    }
  });

  it("says that it stopped only when discord.js will not connect again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createDiscordBot({ db });
    // The library's own handling of a closed connection, on a connection that is not real.
    const connection = Object.assign(new EventEmitter(), { destroy: async () => {} });
    const manager = bot.ws as unknown as {
      _ws: EventEmitter;
      attachEvents: () => void;
      shards: Map<number, object>;
    };
    manager._ws = connection;
    manager.attachEvents();
    manager.shards.set(0, new EventEmitter());
    try {
      // 1001 and 4009 are short drops.
      for (const code of [1001, 4009]) connection.emit("closed", { code, shardId: 0 });
      expect(log).not.toHaveBeenCalled();
      connection.emit("closed", { code: 4004, shardId: 0 });
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0]?.[0]).toContain("bot stopped (close code 4004)");
    } finally {
      await bot.destroy();
    }
  });

  it("logs that the commands could not be registered, whatever was thrown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createDiscordBot({ db });
    try {
      const create = vi.fn().mockRejectedValue("401 for secret-token");
      bot.emit(Events.ClientReady, { application: { commands: { create } } } as never);
      await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
      expect(log).toHaveBeenCalledWith("Discord command registration failed: unknown");
    } finally {
      await bot.destroy();
    }
  });

  it("logs a refused login without the token and carries on", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createDiscordBot({ db });
    try {
      vi.spyOn(bot, "login").mockRejectedValue(new Error("Refused: secret-token"));
      await expect(loginDiscordBot(bot, "secret-token")).resolves.toBeUndefined();
      const logged = log.mock.calls.flat().join("\n");
      expect(logged).toContain("login failed");
      expect(logged).not.toContain("secret-token");

      // The setup runbook tells people to look for this code from discord.js.
      vi.mocked(bot.login).mockRestore();
      await loginDiscordBot(bot, "");
      expect(log).toHaveBeenLastCalledWith(expect.stringContaining("[TokenInvalid]"));
    } finally {
      await bot.destroy();
    }
  });

  it("registers the same options that it reads, and asks for no privileged intent", async () => {
    // The interactions in these tests are made by hand, so check the names that Discord gets.
    const project = { name: "project", required: true, autocomplete: true };
    expect(DISCORD_COMMANDS).toMatchObject([
      { name: "kyron", contexts: [0], options: [{ name: "question", required: true }] },
      { name: "kyron-help" },
      { name: "kyron-link", options: [{ name: "code", required: true }] },
      {
        name: "kyron-channel",
        options: [{ name: "connect", options: [project] }, { name: "disconnect" }],
      },
    ]);
    const bot = createDiscordBot({ db });
    // The server list tells it the channel of a command, and the messages who mentions it.
    expect(bot.options.intents.bitfield).toBe(
      GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages,
    );
    await bot.destroy();
  });

  it("offers the channel command only in servers, to people who manage channels", () => {
    const channel = DISCORD_COMMANDS.find((item) => item.name === "kyron-channel");
    expect(channel?.defaultMemberPermissions).toBe(PermissionFlagsBits.ManageChannels);
    expect(channel?.contexts).toEqual([0]);
  });
});
