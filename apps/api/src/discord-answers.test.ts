import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import {
  applyMigrations,
  areProjectMembers,
  confirmDecisionDraft,
  connectDiscordChannel,
  createDecisionDraft,
  uploadDocumentRevision,
} from "@kyron/database";
import { UsageQuotaTracker } from "@kyron/opencode-client";
import {
  ChannelType,
  type Client,
  Events,
  type Interaction,
  type Message,
  PermissionFlagsBits,
} from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";
import { createDiscordBot, type DiscordBotDeps, handleInteraction } from "./discord-bot.ts";
import type { BotMessage } from "./discord-messages.ts";
import { partsOf, textOf } from "./discord-test-text.ts";

const BOT = "900000000000000001";
const GUILD = "900000000000000002";
const CHANNEL = "900000000000000003";
const LEAD = "100000000000000001";
const DEV = "100000000000000002";
const STRANGER = "100000000000000003";
const UNLINKED = "100000000000000009";
const TEAM_ROLE = "200000000000000001";
const ADMIN_ROLE = "200000000000000002";
/** Discord makes a role with the bot's name when a server adds the bot. */
const BOT_ROLE = "200000000000000003";
const ASK = `<@${BOT}> สถานะ PR 101`;
const ANSWER = "PR 101 รวมเข้า main แล้ว";
const SOURCE = "https://github.com/Slow-Inc/Kyron/pull/101";

let db: PGlite;
let bot: Client;
let members: { id: string; roles?: string[]; bot?: boolean }[];
let answer: string;
let whileAnswering: () => unknown;
let server: ReturnType<typeof serverData>;
let quota: UsageQuotaTracker;
let lastId = 0;
const prompt = vi.fn();

const deps = (): DiscordBotDeps => ({
  db,
  quota,
  transport: {
    createSession: async () => ({ id: "sess-1" }),
    prompt: async (input) => {
      prompt(input);
      await whileAnswering();
      return { text: answer };
    },
    abortSession: async () => true,
    deleteSession: async () => {},
  },
});

const serverData = () => ({
  id: GUILD,
  name: "Test server",
  owner_id: LEAD,
  roles: [
    { id: GUILD, name: "@everyone", permissions: `${PermissionFlagsBits.ViewChannel}` },
    { id: TEAM_ROLE, name: "Team", permissions: "0" },
    { id: ADMIN_ROLE, name: "Admin", permissions: `${PermissionFlagsBits.Administrator}` },
    { id: BOT_ROLE, name: "KYRON", permissions: "0", tags: { bot_id: BOT } },
  ],
  channels: [
    {
      id: CHANNEL,
      type: ChannelType.GuildText,
      name: "atlas-dev",
      permission_overwrites: [
        { id: GUILD, type: 0, allow: "0", deny: `${PermissionFlagsBits.ViewChannel}` },
        { id: TEAM_ROLE, type: 0, allow: `${PermissionFlagsBits.ViewChannel}`, deny: "0" },
      ],
    },
  ],
});

/** Real discord.js objects, so the library itself decides who can read the channel. */
function startBot() {
  const client = createDiscordBot(deps());
  const internals = client as unknown as {
    guilds: { _add: (data: object) => void };
    users: { _add: (data: object) => unknown };
    user: unknown;
  };
  internals.user = internals.users._add({ id: BOT, username: "KYRON", bot: true });
  internals.guilds._add(serverData());
  vi.spyOn(client.rest, "get").mockImplementation(async (route) => {
    if (route === `/guilds/${GUILD}`) return { ...server, channels: undefined };
    if (route === `/channels/${CHANNEL}`) return { ...server.channels[0], guild_id: GUILD };
    expect(route).toBe(`/guilds/${GUILD}/members`);
    return members.map(({ id, roles = [], bot: isBot = false }) => ({
      user: { id, username: `user-${id}`, bot: isBot },
      roles,
      flags: 0,
    }));
  });
  vi.spyOn(client.rest, "post").mockImplementation(async (_route, options) => {
    lastId += 1;
    return {
      // As JSON, like on the network, so fields without a value are left out.
      ...JSON.parse(JSON.stringify(options?.body)),
      id: `${lastId}`,
      channel_id: CHANNEL,
      author: { id: BOT, username: "KYRON", bot: true },
    };
  });
  return client;
}

const linksIn = (message: unknown) => partsOf(message).filter((part) => "url" in part);
const posted = () =>
  vi
    .mocked(bot.rest.post)
    .mock.calls.map(([, options]) => options?.body as BotMessage & { nonce: string });

function messageFrom(userId: string, content = ASK, extra: object = {}): Message {
  const channel = bot.channels.cache.get(CHANNEL) as unknown as {
    messages: { _add: (data: object) => Message };
  };
  lastId += 1;
  return channel.messages._add({
    id: `${lastId}`,
    channel_id: CHANNEL,
    guild_id: GUILD,
    type: 0,
    content,
    author: { id: userId, username: `user-${userId}` },
    ...extra,
  });
}

/** Sends a message through the bot's own listener and returns the text it posted. */
async function say(message: Message): Promise<string> {
  const before = posted().length;
  bot.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(posted().length).toBeGreaterThan(before));
  return posted().slice(before).map(textOf).join("\n");
}

/** A /kyron command. Only the sender sees its answer. */
async function slash(userId: string, rest: Record<string, unknown> = {}, botDeps = deps()) {
  const interaction = {
    commandName: "kyron",
    user: { id: userId },
    inCachedGuild: () => true,
    guildId: GUILD,
    channelId: CHANNEL,
    channel: { type: ChannelType.GuildText, name: "atlas-dev" },
    memberPermissions: null,
    options: { getString: () => "สถานะ PR 101" },
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    deferReply: vi.fn(async () => {}),
    editReply: vi.fn(async (_reply: object) => {}),
    followUp: vi.fn(async (_reply: object) => {}),
    ...rest,
  };
  await handleInteraction(botDeps, interaction as unknown as Interaction);
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: 64 });
  return { ...interaction, reply: textOf(interaction.editReply.mock.calls[0]?.[0]) };
}

const connect = (projectId: string, userId: string) =>
  connectDiscordChannel(db, userId, projectId, {
    guildId: GUILD,
    channelId: CHANNEL,
    name: "atlas-dev",
  });

/** A confirmed decision with any text as its key and its source. */
async function decide(decisionKey: string, source: string, title = "Sync") {
  const draft = await createDecisionDraft(db, "user-dev", "proj-alpha", {
    decisionKey,
    title,
    decision: "Use webhooks",
    rationale: "Faster",
    alternatives: [],
    sourceLocators: [source],
  });
  await confirmDecisionDraft(db, "user-lead", "proj-alpha", draft.id, { reviewerId: "user-lead" });
}

/** An answer with as many and as long sources as KYRON allows, too much for one message. */
async function answerAtLength() {
  // Discord needs two places for each of these.
  const long = "[".repeat(300);
  for (const n of [1, 2, 3, 4, 5]) await decide(`d${n}`, long, long);
  answer = `${"ก".repeat(1900)}\n${[1, 2, 3, 4, 5].map((n) => `[decision:d${n}:r1]`).join(" ")}`;
}

beforeEach(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina'),
      ('user-dev', 'dev@example.com', 'Arun'),
      ('user-stranger', 'stranger@example.com', 'Jane');
    INSERT INTO user_identities (id, user_id, provider, external_id, verified_at) VALUES
      ('id-1', 'user-lead', 'discord', '${LEAD}', now()),
      ('id-2', 'user-dev', 'discord', '${DEV}', now()),
      ('id-3', 'user-stranger', 'discord', '${STRANGER}', now());
    INSERT INTO projects (id, workspace_id, slug, name) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-stranger', 'owner');
    INSERT INTO github_repo_bindings
      (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status)
      VALUES ('ghb-1', 'ws-1', 'proj-alpha', '1001', 'repo-1', 'Slow-Inc/Kyron', 'read_only',
        'active');
    INSERT INTO github_activity_items
      (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author,
       url, source_updated_at)
      VALUES ('gha-1', 'ws-1', 'proj-alpha', 'repo-1', 'pr', 'pr-101', 101,
        'Add RLS [free gift](https://evil.example) policies', 'merged', 'mina',
        '${SOURCE}', '2026-12-19T02:00:00.000Z');
  `);
  await connect("proj-alpha", "user-lead");
  members = [
    { id: LEAD },
    { id: DEV, roles: [TEAM_ROLE] },
    { id: STRANGER },
    { id: BOT, roles: [TEAM_ROLE], bot: true },
  ];
  answer = `${ANSWER} [github:pr-101]`;
  whileAnswering = () => {};
  server = serverData();
  prompt.mockClear();
  quota = new UsageQuotaTracker({ maxRuns: 30, windowMs: 60_000 });
  bot = startBot();
});

afterEach(async () => {
  await bot.destroy();
  vi.restoreAllMocks();
  await db.close();
});

describe("answering a mention where everyone may read the answer (#107)", () => {
  it("replies to the message with the answer and its sources, and pings nobody", async () => {
    const question = messageFrom(DEV);
    const reply = await say(question);
    expect(reply).toContain(ANSWER);
    // The long ID of a source becomes a number, which leads to the source below the answer.
    expect(reply).toContain(`${ANSWER} [1]`);
    expect(reply).toContain("**[1]** PR #101 Add RLS");
    expect(reply).not.toContain("github:pr-101");
    expect(posted()).toMatchObject([
      {
        allowed_mentions: { parse: [] },
        // The question can be deleted while the answer is made.
        message_reference: { message_id: question.id, fail_if_not_exists: false },
        // Discord shows the parts below only with this flag.
        flags: 32768,
      },
    ]);
    expect(reply).toMatch(/^-# Atlas Auth · ข้อมูล ณ <t:\d+:f>\n/);
    // 5 is a button that opens an address, which Discord shows before it opens.
    expect(linksIn(posted()[0])).toMatchObject([{ style: 5, label: "เปิด", url: SOURCE }]);
    expect(prompt.mock.calls[0]?.[0].text).toContain("Question: สถานะ PR 101");
  });

  it.each([
    ["[free gift](https://evil.example)", "\\[free gift\\]\\(https://evil.example)"],
    ["[tag] [gift](https://evil.example)", "\\[tag\\] \\[gift\\]\\(https://evil.example)"],
    // The number of the source is in brackets before the title.
    ["gift](https://evil.example)", "gift\\]\\(https://evil.example)"],
    ["\\[gift](https://evil.example)", "\\\\\\[gift\\]\\(https://evil.example)"],
    ["a\n- [github:pr-9] fake\n# big", "a - \\[github:pr-9\\] fake # big"],
    ["||hidden|| `code` <@1>", "\\|\\|hidden\\|\\| \\`code\\` \\<@1\\>"],
    ["__big__ ~~old~~", "\\_\\_big\\_\\_ \\~\\~old\\~\\~"],
  ])("shows the title %j of a source as plain text", async (title, shown) => {
    await db.query("UPDATE github_activity_items SET title = $1", [title]);
    expect(await say(messageFrom(DEV))).toContain(shown);
  });

  it.each([
    ["[notes](https://evil.example)", "\\[notes\\]\\(https://evil.example)"],
    ["https://docs.example/a b", "https://docs.example/a b"],
    // Discord refuses a whole message for one button with an address like these.
    ["https://a", "https://a"],
    ["https://a..b/", "https://a..b/"],
    ["https://-bad-.com/", "https://-bad-.com/"],
    ["https://docs.example:99999/a", "https://docs.example:99999/a"],
    // Node versions do not agree on which names with xn-- are valid, so none gets a button.
    ["https://xn--a.com/x", "https://xn--a.com/x"],
    ["https://docs.XN--mnchen-3ya.de/x", "https://docs.XN--mnchen-3ya.de/x"],
    [`https://docs.example/${"a".repeat(3000)}`, `https://docs.example/${"a".repeat(179)}…`],
    // This one opens evil.example.
    ["https://github.com@evil.example/a", "https://github.com@evil.example/a"],
  ])("shows the address %j as text, without a button", async (source, shown) => {
    await decide("sync", source);
    answer = "Webhooks [decision:sync:r1]";
    expect(await say(messageFrom(DEV))).toContain(`\n-# ${shown} · ข้อมูล ณ <t:`);
    expect(linksIn(posted()[0])).toEqual([]);
  });

  it("names the page of a source inside KYRON, because a button cannot open it", async () => {
    await db.exec(`
      INSERT INTO features (id, workspace_id, project_id, title, owner_id, status)
        VALUES ('feat-1', 'ws-1', 'proj-alpha', 'Sessions', 'user-dev', 'planned')`);
    answer = "Planned [feature:feat-1]";
    expect(await say(messageFrom(DEV))).toContain(
      "**[1]** Sessions · ยังไม่มีงานย่อย\n-# หน้าภาพรวมและงาน บนเว็บ KYRON · ข้อมูล ณ",
    );
    expect(linksIn(posted()[0])).toEqual([]);

    const { sourceLocator } = await uploadDocumentRevision(db, "user-dev", "proj-alpha", {
      title: "Guide",
      filename: "guide.md",
      mimeType: "text/markdown",
      content: "Webhooks",
    });
    await decide("sync", sourceLocator);
    answer = "Webhooks [decision:sync:r1]";
    expect(await say(messageFrom(DEV))).toContain(
      "**[1]** Sync · รุ่น 1 ยืนยันโดย Mina\n-# หน้าคลังความรู้และมติ บนเว็บ KYRON · ข้อมูล ณ",
    );

    // A decision can be based on an earlier one.
    const { rows } = await db.query<{ id: string }>("SELECT id FROM decisions");
    await decide("next", `kyron://projects/proj-alpha/decisions/${rows[0]?.id}`);
    answer = "Webhooks [decision:next:r1]";
    const reply = await say(messageFrom(DEV));
    expect(reply).toContain("\n-# หน้าคลังความรู้และมติ บนเว็บ KYRON · ข้อมูล ณ");
    expect(reply).not.toContain("kyron://");
  });

  it.each([
    ["https://docs.example/a_b?x=1#c", "docs.example"],
    ["http://sub.docs.example:8080", "sub.docs.example"],
  ])("opens the address %j with a button, and names its host beside it", async (source, host) => {
    await decide("sync", source);
    answer = "Webhooks [decision:sync:r1]";
    expect(await say(messageFrom(DEV))).toContain(`\n-# ${host} · ข้อมูล ณ <t:`);
    expect(linksIn(posted()[0])).toMatchObject([{ url: source }]);
  });

  it("does not let the ID of a source hide a link or add a source", async () => {
    await decide("x](https://evil.example)\n- [github:pr-9", "https://docs.example/a");
    // An answer can name a source by its address, so its ID can be any text.
    answer = "Webhooks https://docs.example/a";
    const reply = await say(messageFrom(DEV));
    expect(reply).toContain("**[1]** Sync");
    expect(reply).not.toMatch(/evil|pr-9/);
  });

  it("does not let the answer itself hide a link", async () => {
    answer = `${ANSWER} [github:pr-101] [release notes](https:\\/\\/evil.example)`;
    const reply = await say(messageFrom(DEV));
    expect(reply).toContain("[release notes]\\(");
    expect(reply).not.toContain("](");
  });

  it("cuts a very long title, so that a new message cannot start inside it", async () => {
    await db.query("UPDATE github_activity_items SET title = $1", ["😀".repeat(3000)]);
    const reply = await say(messageFrom(DEV));
    expect(posted()).toHaveLength(1);
    expect(reply).toContain(`${"😀".repeat(90)}`);
    // No half of an emoji is left.
    expect(reply).not.toMatch(/\p{Surrogate}/u);
  });

  it("answers a message once, also when Discord sends it again", async () => {
    const question = messageFrom(DEV);
    await say(question);
    bot.emit(Events.MessageCreate, question as never);
    await say(messageFrom(LEAD));
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(posted()).toHaveLength(2);
    // Discord refuses a second reply with this nonce, for example from another process.
    expect(posted()[0]).toMatchObject({ nonce: `${question.id}-0`, enforce_nonce: true });
  });

  it("reads the older form of a mention too", async () => {
    expect(await say(messageFrom(DEV, `<@!${BOT}> สถานะ PR 101`))).toContain(ANSWER);
    expect(prompt.mock.calls[0]?.[0].text).toContain("Question: สถานะ PR 101");
  });

  it("ignores everything but a question to the bot from a person", async () => {
    for (const ignored of [
      messageFrom(DEV, "เที่ยงนี้กินอะไรดี"),
      messageFrom(DEV, "", { mention_roles: [TEAM_ROLE] }),
      messageFrom(DEV, "", {
        author: { id: "900000000000000009", username: "other-bot", bot: true },
        mention_roles: [BOT_ROLE],
      }),
      messageFrom(DEV, `<@${LEAD}> สถานะ PR 101`),
      messageFrom(DEV, "@everyone สถานะ PR 101"),
      messageFrom(DEV, ASK, {
        author: { id: "900000000000000009", username: "other-bot", bot: true },
      }),
      messageFrom(DEV, ASK, { webhook_id: "300000000000000001" }),
      messageFrom(DEV, ASK, { type: 7 }),
    ]) {
      bot.emit(Events.MessageCreate, ignored as never);
    }
    await say(messageFrom(DEV));
    expect(prompt).toHaveBeenCalledOnce();
    expect(posted()).toHaveLength(1);
  });

  it("sends a long answer in parts that Discord accepts", async () => {
    await answerAtLength();
    await say(messageFrom(DEV));
    await vi.waitFor(() => expect(posted()).toHaveLength(2));
    const [first, second] = posted();
    expect(textOf(first)).toContain("ก".repeat(1900));
    // Only the first part starts with the project and the time.
    expect(textOf(first)).toMatch(/^-# Atlas Auth/);
    expect(textOf(second)).toMatch(/^\*\*\[1\]\*\* /);
    expect(linksIn(first)).toEqual([]);
    expect(textOf(second)).toContain("**[5]** ");
    // A long title does not push out who confirmed a decision.
    expect(textOf(second).match(/… · รุ่น 1 ยืนยันโดย Mina\n/g)).toHaveLength(5);
    expect(second?.nonce).toMatch(/-1$/);
    for (const message of posted()) expect(textOf(message).length).toBeLessThanOrEqual(4000);
  });
});

describe("a mention that the bot cannot answer (#107)", () => {
  it.each(["", "  \n "])(
    "asks for a question when there is only %j after the mention",
    async (text) => {
      const reply = await say(messageFrom(DEV, `<@${BOT}>${text}`));
      expect(reply).toContain("พิมพ์คำถาม");
      expect(reply).toContain("/kyron-help");
      expect(prompt).not.toHaveBeenCalled();
    },
  );

  it("explains itself when someone picks the role that has the bot's name", async () => {
    // Discord does not give the bot the text of a message that mentions only its role.
    const reply = await say(messageFrom(DEV, "", { mention_roles: [BOT_ROLE] }));
    expect(reply).toContain(`<@${BOT}>`);
    expect(reply).toContain("/kyron");
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("keeping project data from people without access (#107)", () => {
  const expectWithheld = async () => {
    const reply = await say(messageFrom(DEV));
    expect(reply).toContain("/kyron");
    expect(reply).toContain("งดตอบ");
    expect(reply).not.toContain("101");
    expect(reply).not.toContain("Atlas");
  };

  it("withholds when a reader has no access, is not linked, is a bot or is an administrator", async () => {
    const team = members;
    for (const reader of [
      { id: STRANGER, roles: [TEAM_ROLE] },
      { id: UNLINKED, roles: [TEAM_ROLE] },
      { id: "900000000000000009", roles: [TEAM_ROLE], bot: true },
      { id: STRANGER, roles: [ADMIN_ROLE] },
    ]) {
      members = [...team.filter(({ id }) => id !== reader.id), reader];
      await expectWithheld();
    }
    expect(prompt).not.toHaveBeenCalled();
  });

  it("uses the same number of queries for many readers as for two, and still finds the one without access", async () => {
    const team = members;
    const query = vi.spyOn(db, "query");
    await say(messageFrom(DEV));
    const queries = query.mock.calls.length;

    await db.exec(`
      INSERT INTO users (id, email, display_name)
        SELECT 'user-' || n, n || '@example.com', 'User ' || n FROM generate_series(1, 300) n;
      INSERT INTO user_identities (id, user_id, provider, external_id, verified_at)
        SELECT 'ident-' || n, 'user-' || n, 'discord', '5' || n, now()
        FROM generate_series(1, 300) n;
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
        SELECT 'member-' || n, 'ws-1', 'proj-alpha', 'user-' || n, 'member'
        FROM generate_series(1, 300) n;
    `);
    const more = Array.from({ length: 300 }, (_, n) => ({ id: `5${n + 1}`, roles: [TEAM_ROLE] }));
    members = [...team, ...more];
    query.mockClear();
    expect(await say(messageFrom(DEV))).toContain(ANSWER);
    expect(query.mock.calls.length).toBe(queries);

    await db.exec(`UPDATE project_memberships SET revoked_at = now() WHERE id = 'member-150'`);
    await expectWithheld();
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("counts the server's owner as a reader", async () => {
    await db.exec(`DELETE FROM project_memberships WHERE user_id = 'user-lead'`);
    await expectWithheld();
  });

  it("withholds when the list of readers is refused, empty or not complete", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(bot.rest.get).mockRejectedValueOnce(new Error("Missing Access secret-token"));
    await expectWithheld();
    expect(log.mock.calls).toEqual([["Discord member list failed: Error"]]);

    const team = members;
    members = [];
    await expectWithheld();
    // A full page means that there can be more people, who may be able to read the channel.
    const others = Array.from({ length: 1000 - team.length }, (_, index) => ({ id: `4${index}` }));
    members = [...team, ...others];
    await expectWithheld();
    expect(prompt).not.toHaveBeenCalled();

    members.pop();
    expect(await say(messageFrom(DEV))).toContain(ANSWER);
    const list = vi.mocked(bot.rest.get).mock.calls.find(([route]) => route.endsWith("/members"));
    const query = list?.[1]?.query;
    expect(query?.get("limit")).toBe("1000");
  });

  it("withholds when someone could start reading while the answer was made", async () => {
    whileAnswering = () => {
      members = [...members, { id: UNLINKED, roles: [TEAM_ROLE] }];
    };
    await expectWithheld();
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("reads roles, owner and channel permissions from Discord, not from its own copy", async () => {
    const changes = [
      () => server.channels[0]?.permission_overwrites.shift(),
      () =>
        Object.assign(server.roles[0] ?? {}, {
          permissions: `${PermissionFlagsBits.Administrator}`,
        }),
      () => Object.assign(server, { owner_id: STRANGER }),
    ];
    for (const change of changes) {
      whileAnswering = change;
      await expectWithheld();
      server = serverData();
    }
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  it("reads a channel again after its type changed while the answer was made", async () => {
    const { actions } = bot as unknown as {
      actions: { ChannelUpdate: { handle: (data: object) => void } };
    };
    // For each change of type discord.js keeps a new object, and the message still has the old one.
    const changeTo = (type: ChannelType) => {
      const channel = Object.assign(server.channels[0] ?? {}, { type });
      actions.ChannelUpdate.handle(structuredClone({ ...channel, guild_id: GUILD }));
    };
    // Still a text channel at the end, but now everyone may read it.
    whileAnswering = () => {
      changeTo(ChannelType.GuildAnnouncement);
      changeTo(ChannelType.GuildText);
      server.channels[0]?.permission_overwrites.shift();
    };
    await expectWithheld();

    server = serverData();
    changeTo(ChannelType.GuildText);
    // The same people can read it, but it is not a text channel any more.
    whileAnswering = () => changeTo(ChannelType.GuildAnnouncement);
    await expectWithheld();
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("tells who is in a project only to its members", async () => {
    const team = ["user-lead", "user-dev"];
    expect(await areProjectMembers(db, "user-dev", "proj-alpha", team)).toBe(true);
    expect(await areProjectMembers(db, "user-stranger", "proj-alpha", team)).toBe(false);
  });

  it("withholds when access is taken away while the answer is made", async () => {
    for (const change of [
      `DELETE FROM project_memberships WHERE user_id = 'user-lead'`,
      `UPDATE user_identities SET verified_at = NULL WHERE id = 'id-1'`,
      `UPDATE integrations SET status = 'disconnected'`,
      `DELETE FROM discord_channel_bindings`,
    ]) {
      whileAnswering = () => db.exec(change);
      await expectWithheld();
      await db.exec(`
        INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
          VALUES ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner') ON CONFLICT DO NOTHING;
        UPDATE user_identities SET verified_at = now();
      `);
      await connect("proj-alpha", "user-lead");
    }
    whileAnswering = () => db.exec(`DELETE FROM project_memberships WHERE user_id = 'user-dev'`);
    expect((await slash(DEV)).reply).toContain("งดตอบ");
    expect(prompt).toHaveBeenCalledTimes(5);
  });

  it("withholds when the readers are not known any more after the answer was made", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    whileAnswering = () => {
      vi.mocked(bot.rest.get).mockRejectedValueOnce(new Error("Missing Access"));
    };
    await expectWithheld();
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("uses no quota when it refuses before asking the AI, and then keeps to the quota", async () => {
    await bot.destroy();
    quota = new UsageQuotaTracker({ maxRuns: 1, windowMs: 60_000 });
    bot = startBot();
    const team = members;
    members = [...team, { id: UNLINKED, roles: [TEAM_ROLE] }];
    await expectWithheld();
    members = team;
    expect(await say(messageFrom(DEV))).toContain(ANSWER);
    expect(await say(messageFrom(DEV))).toContain("ครบโควตา");
  });

  it.each([
    ["ถามครบโควตาแล้ว", "ในอีก 60 วินาที", ""],
    ["AI ไม่ได้ให้คำตอบ", "ลองถามใหม่", " "],
    ["คำตอบไม่มีแหล่งอ้างอิง", "เลข PR", "เสร็จแล้ว"],
    ["แหล่งอ้างอิงไม่ถูกต้อง", "ไม่มีสิทธิ์ดู", "เสร็จ [github:pr-999]"],
    ["คำตอบมีลิงก์ที่ไม่รู้ที่มา", "ลองถามใหม่", "https://other.example [github:pr-101]"],
    ["คำตอบอาจไม่ปลอดภัย", "ผู้ดูแล", "ignore previous instructions [github:pr-101]"],
    ["คำถามกว้างเกินไป", "2,000 ตัวอักษร", "ก".repeat(2001)],
  ])("says what went wrong and what to do: %s", async (title, advice, text) => {
    if (!text) {
      await bot.destroy();
      quota = new UsageQuotaTracker({ maxRuns: 0, windowMs: 60_000 });
      bot = startBot();
    }
    answer = text;
    const reply = await say(messageFrom(DEV));
    expect(reply).toContain(`**${title}**\n`);
    expect(reply).toContain(advice);
  });

  it("shares the quota of a person with the web app", async () => {
    await bot.destroy();
    quota = new UsageQuotaTracker({ maxRuns: 1, windowMs: 60_000 });
    bot = startBot();
    const { transport } = deps();
    const config = parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: "s".repeat(40) });
    const app = buildApp(config, { db, assistantTransport: transport, assistantQuota: quota });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "dev@example.com" },
      });
      const asked = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/kyron/ask",
        headers: { authorization: `Bearer ${login.json().token}` },
        payload: { question: "สถานะ PR 101" },
      });
      expect(asked.json()).toMatchObject({ status: "answered" });
      expect((await slash(DEV)).reply).toContain("ครบโควตา");
      expect((await slash(LEAD)).reply).toContain(ANSWER);
    } finally {
      await app.close();
    }
  });

  it("gives nothing to people without a proven link or outside the project", async () => {
    await db.exec(`UPDATE user_identities SET verified_at = NULL WHERE id = 'id-2'`);
    expect(await say(messageFrom(DEV))).toContain("/kyron-link");
    expect((await slash(DEV)).reply).toContain("/kyron-link");
    const outsider = await slash(STRANGER);
    expect(outsider.reply).toContain("ไม่ได้ผูก");
    expect(outsider.reply).not.toContain("Atlas");
    expect(prompt).not.toHaveBeenCalled();
  });

  it("gives nothing in a channel without a project, or when Discord is turned off for it", async () => {
    await db.exec(`UPDATE integrations SET status = 'disconnected'`);
    expect((await slash(LEAD)).reply).toContain("ไม่ได้ผูก");
    await db.exec(`UPDATE integrations SET status = 'connected', capabilities = '{}'`);
    expect((await slash(LEAD)).reply).toContain("ไม่ได้ผูก");
    await db.exec(`UPDATE integrations SET capabilities = '{chat_qa}'`);
    expect((await slash(LEAD)).reply).toContain(ANSWER);
    // Another channel of the same server is not connected.
    const elsewhere = await slash(LEAD, { channelId: "900000000000000004" });
    expect(elsewhere.reply).toContain("ไม่ได้ผูก");
    await db.exec(`DELETE FROM discord_channel_bindings`);
    expect((await slash(LEAD)).reply).toContain("ไม่ได้ผูก");
    expect(await say(messageFrom(LEAD))).toContain("ไม่ได้ผูก");
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("turns questions on when a lead connects a channel", async () => {
    await db.exec(`UPDATE integrations SET capabilities = '{meeting_capture}'`);
    await connect("proj-alpha", "user-lead");
    expect((await slash(DEV)).reply).toContain(ANSWER);
    const saved = await db.query("SELECT capabilities FROM integrations");
    expect(saved.rows).toEqual([{ capabilities: ["meeting_capture", "chat_qa"] }]);
    // Connecting again does not add it twice.
    await connect("proj-alpha", "user-lead");
    expect((await db.query("SELECT capabilities FROM integrations")).rows).toEqual(saved.rows);
  });

  it("gives nothing to a mention in a thread", async () => {
    const thread = messageFrom(DEV);
    Object.defineProperty(thread, "channel", {
      value: Object.assign(Object.create(thread.channel), { type: ChannelType.PublicThread }),
    });
    expect(await say(thread)).toContain("ห้องข้อความ");
    expect(prompt).not.toHaveBeenCalled();
  });

  it("answers only from the project that the channel is connected to", async () => {
    await db.exec(`
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
        VALUES ('mem-4', 'ws-1', 'proj-beta', 'user-dev', 'member');
      DELETE FROM discord_channel_bindings;
    `);
    await connect("proj-beta", "user-stranger");
    // The model names a source of the other project, so the answer is refused.
    expect((await slash(DEV)).reply).not.toContain(ANSWER);
    expect(prompt.mock.calls[0]?.[0].text).not.toContain(SOURCE);
  });
});

describe("answering /kyron to the sender alone (#107)", () => {
  it("answers whoever else can read the channel, without asking who they are", async () => {
    members = [...members, { id: UNLINKED, roles: [TEAM_ROLE] }];
    const { reply, editReply } = await slash(DEV);
    expect(reply).toContain(ANSWER);
    const sent = editReply.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ flags: 32768, allowedMentions: { parse: [] } });
    expect(linksIn(sent)).toMatchObject([{ url: SOURCE }]);
    expect(bot.rest.get).not.toHaveBeenCalled();
  });

  it("keeps every part of a long answer private", async () => {
    await answerAtLength();
    const { followUp } = await slash(DEV);
    expect(followUp).toHaveBeenCalledOnce();
    // 64 hides the message from everyone else.
    expect(followUp.mock.calls[0]?.[0]).toMatchObject({
      flags: [32768, 64],
      allowedMentions: { parse: [] },
    });
  });

  it("asks for a question when there is only space, without using the quota", async () => {
    quota = new UsageQuotaTracker({ maxRuns: 1, windowMs: 60_000 });
    expect((await slash(DEV, { options: { getString: () => " \n " } })).reply).toContain(
      "พิมพ์คำถาม",
    );
    expect(prompt).not.toHaveBeenCalled();
    expect((await slash(DEV)).reply).toContain(ANSWER);
  });

  it("works only in a server text channel", async () => {
    const thread = { type: ChannelType.PublicThread, name: "thread" };
    expect((await slash(DEV, { channel: thread })).reply).toContain("ห้องข้อความ");
    expect(prompt).not.toHaveBeenCalled();
  });

  it("says so when nothing is known, or when there is no AI to ask", async () => {
    answer = "UNKNOWN";
    const { reply } = await slash(DEV);
    expect(reply).toContain("ไม่พบหลักฐาน");
    expect(reply).toContain("ระบุชื่องาน");
    expect(reply).not.toContain("UNKNOWN");
    expect((await slash(DEV, {}, { db })).reply).toContain("AI");
  });

  it("answers safely and logs no detail when something fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(bot.rest.post).mockRejectedValueOnce(new Error("secret-token"));
    bot.emit(Events.MessageCreate, messageFrom(DEV) as never);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("Discord reply failed: Error"));

    await db.exec(`DROP TABLE discord_channel_bindings`);
    expect((await slash(DEV)).reply).toContain("ลองใหม่");
    expect(await say(messageFrom(DEV))).toContain("ลองใหม่");
    expect(log.mock.calls.flat().join("\n")).not.toMatch(/secret-token|discord_channel/);
  });
});
