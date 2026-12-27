import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type {
  CreateSchedulingRequest,
  SchedulingDeliveryRecord,
  SchedulingRequestRecord,
} from "@kyron/contracts";
import {
  applyMigrations,
  createSchedulingRequest,
  listSchedulingRequests,
  respondToSchedulingCard,
} from "@kyron/database";
import { type Client, DiscordAPIError } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";
import { createDiscordBot, createSchedulingCardTransport } from "./discord-bot.ts";
import { COLORS } from "./discord-messages.ts";
import { partsOf, textOf } from "./discord-test-text.ts";

const BOT = "900000000000000001";
const DEV = "100000000000000002";
const LEAD = "100000000000000001";
const OTHER = "100000000000000005";
const SECRET = "test-discord-cards-secret-0123456789";
const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

interface Button {
  custom_id: string;
  label: string;
}
interface Sent {
  nonce: string;
  enforce_nonce: boolean;
  allowed_mentions: object;
  flags: number;
  content?: string;
  components: { accent_color?: number }[];
}

let db: PGlite;
let bot: Client;
let app: ReturnType<typeof buildApp>;
let refuse: (route: string) => void;
let lastId = 0;

/** A real discord.js client. Only its requests to Discord are replaced. */
function startBot() {
  const client = createDiscordBot({ db });
  const internals = client as unknown as {
    users: { _add: (data: object) => unknown };
    user: unknown;
    application: { id: string };
  };
  internals.user = internals.users._add({ id: BOT, username: "KYRON", bot: true });
  const answer = async (route: string, body: unknown) => {
    refuse(route);
    lastId += 1;
    if (route === "/users/@me/channels") {
      const { recipient_id } = body as { recipient_id: string };
      return { id: `7${recipient_id}`, type: 1, recipients: [{ id: recipient_id, username: "u" }] };
    }
    return {
      // As JSON, like on the network, so fields without a value are left out.
      ...JSON.parse(JSON.stringify(body)),
      id: `${lastId}`,
      channel_id: "1",
      author: { id: BOT, username: "KYRON", bot: true },
    };
  };
  vi.spyOn(client.rest, "post").mockImplementation((route, options) =>
    answer(route, options?.body),
  );
  vi.spyOn(client.rest, "patch").mockImplementation((route, options) =>
    answer(route, options?.body),
  );
  return client;
}

const calls = (method: "post" | "patch", route: RegExp) =>
  vi
    .mocked(bot.rest[method])
    .mock.calls.filter(([path]) => route.test(path))
    .map(([path, options]) => ({ path, body: options?.body as Sent }));
/** The cards that were sent, each to the direct messages of one account. */
const cards = () => calls("post", /^\/channels\/\d+\/messages$/);
const cardOf = (account: string) =>
  cards().find(({ path }) => path === `/channels/7${account}/messages`)?.body;
const buttons = (sent?: Sent) =>
  partsOf(sent).filter((part): part is Button => "custom_id" in part);

const propose = (rest: Partial<CreateSchedulingRequest> = {}) =>
  createSchedulingRequest(db, "user-lead", "proj-alpha", {
    title: "Security review",
    slotStart: "2099-12-22T14:00:00.000Z",
    slotEnd: "2099-12-22T15:00:00.000Z",
    participantIds: ["user-dev"],
    expiresAt: inHours(24),
    ...rest,
  });

async function login(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/session",
    payload: { email },
  });
  return (res.json() as { token: string }).token;
}

async function deliver(requestId: string, channels = ["discord_card"]) {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/proj-alpha/scheduling/requests/${requestId}/deliver`,
    headers: { authorization: `Bearer ${await login("lead@example.com")}` },
    payload: { channels },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    delivered: number;
    failed: number;
    skippedAlreadyDelivered: number;
    deliveries: SchedulingDeliveryRecord[];
  };
}

/** Clicks a button, or sends its form, as Discord reports it from a direct message. */
async function interact(
  data: object,
  { account = DEV, message }: { account?: string; message?: Sent } = {},
) {
  lastId += 1;
  const id = `${lastId}`;
  const internals = bot as unknown as {
    actions: { InteractionCreate: { handle: (packet: object) => void } };
  };
  internals.actions.InteractionCreate.handle({
    id,
    application_id: BOT,
    token: `secret-token-${id}`,
    version: 1,
    channel_id: `7${account}`,
    channel: { id: `7${account}`, type: 1 },
    user: { id: account, username: `user-${account}` },
    message: {
      ...JSON.parse(JSON.stringify(message ?? {})),
      id: "1",
      channel_id: `7${account}`,
      author: { id: BOT, username: "KYRON", bot: true },
    },
    entitlements: [],
    authorizing_integration_owners: { 0: "0" },
    context: 1,
    ...data,
  });
  const about = (method: "post" | "patch", route: string) =>
    calls(method, /./).find(({ path }) => path === route)?.body;
  const webhook = `/webhooks/${BOT}/secret-token-${id}`;
  const result = () => ({
    /** The first answer: 6 changes the card later, 9 opens a form. */
    first: about("post", `/interactions/${id}/secret-token-${id}/callback`) as unknown as
      | { type: number; data?: { custom_id: string; components: { component: object }[] } }
      | undefined,
    card: about("patch", `${webhook}/messages/%40original`),
    note: about("post", webhook),
  });
  return { result };
}

const click = (sent: Sent | undefined, label: string, options?: { account?: string }) =>
  interact(
    {
      type: 3,
      data: {
        component_type: 2,
        custom_id: buttons(sent).find((button) => button.label === label)?.custom_id,
      },
    },
    { message: sent, ...options },
  );

const sendForm = (customId: string | undefined, reason: string, options?: { account?: string }) =>
  interact(
    {
      type: 5,
      data: {
        custom_id: customId,
        components: [
          { type: 18, id: 1, component: { type: 4, id: 2, custom_id: "reason", value: reason } },
        ],
      },
    },
    options,
  );

const requestNow = async (id: string): Promise<SchedulingRequestRecord | undefined> =>
  (await listSchedulingRequests(db, "user-lead", "proj-alpha")).find((item) => item.id === id);

function startApp(client: Client | undefined) {
  return buildApp(parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET }), {
    db,
    sessionSecret: SECRET,
    schedulingCardTransport: client && createSchedulingCardTransport(db, client),
  });
}

beforeEach(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina'),
      ('user-dev', 'dev@example.com', 'Arun'),
      ('user-new', 'new@example.com', 'Jane');
    INSERT INTO user_identities (id, user_id, provider, external_id, verified_at) VALUES
      ('id-1', 'user-lead', 'discord', '${LEAD}', now()),
      ('id-2', 'user-dev', 'discord', '${DEV}', now()),
      ('id-3', 'user-new', 'discord', '${OTHER}', NULL);
    INSERT INTO projects (id, workspace_id, slug, name) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-new', 'member');
    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', ARRAY['chat_qa'], 'connected');
  `);
  refuse = () => {};
  bot = startBot();
  app = startApp(bot);
});

afterEach(async () => {
  await app.close();
  await bot.destroy();
  vi.restoreAllMocks();
  await db.close();
});

describe("sending a scheduling card (#107)", () => {
  it("sends each participant a private message with the request and three buttons", async () => {
    const { id } = await propose({ participantIds: ["user-lead", "user-dev"] });
    expect(await deliver(id)).toMatchObject({ delivered: 2, failed: 0 });

    expect(
      cards()
        .map(({ path }) => path)
        .sort(),
    ).toEqual([`/channels/7${LEAD}/messages`, `/channels/7${DEV}/messages`]);
    const card = cards()[0]?.body;
    for (const text of ["Security review", "Atlas Auth", "Mina", "รอตอบรับ"]) {
      expect(textOf(card)).toContain(text);
    }
    // Discord shows this in the reader's own time zone.
    expect(textOf(card)).toContain(`<t:${Date.parse("2099-12-22T14:00:00.000Z") / 1000}:F> ถึง`);
    expect(buttons(card).map(({ label }) => label)).toEqual(["ตอบรับ", "ขอคุยเพิ่ม", "ปฏิเสธ"]);
    // Discord already shows the bot's picture beside its name.
    expect(partsOf(card).some((part) => "media" in part)).toBe(false);
    // 32768 is the flag that turns on the parts of the card.
    expect(card).toMatchObject({
      flags: 32768,
      enforce_nonce: true,
      allowed_mentions: { parse: [] },
    });
  });

  it("shows the day of the end only when it is another day, and the last day to answer", async () => {
    const stamp = (iso: string, style: string) =>
      `<t:${Math.floor(Date.parse(iso) / 1000)}:${style}>`;
    const slotStart = "2099-12-22T14:00:00.000Z";
    const expiresAt = inHours(24);
    for (const [slotEnd, style] of [
      ["2099-12-22T15:00:00.000Z", "t"],
      ["2099-12-24T15:00:00.000Z", "F"],
    ] as const) {
      await deliver((await propose({ slotEnd, expiresAt })).id);
      expect(textOf(cards().at(-1)?.body)).toContain(
        `\n${stamp(slotStart, "F")} ถึง ${stamp(slotEnd, style)}\nตอบภายใน ${stamp(expiresAt, "f")}\n`,
      );
    }
  });

  it("sends a card once, and tries a failed one again with the same nonce", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = await propose();
    refuse = (route) => {
      if (route.endsWith("/messages")) throw new Error("https://discord.com/secret-detail");
    };
    const failed = await deliver(id);
    expect(failed).toMatchObject({ delivered: 0, failed: 1 });
    expect(failed.deliveries[0]?.lastError).toContain("could not send the card");
    expect(JSON.stringify([failed, log.mock.calls])).not.toContain("secret-detail");

    refuse = () => {};
    expect(await deliver(id)).toMatchObject({ delivered: 1, failed: 0 });
    expect(await deliver(id)).toMatchObject({ delivered: 0, skippedAlreadyDelivered: 1 });
    const nonces = cards().map(({ body }) => body.nonce);
    expect(nonces).toHaveLength(2);
    expect(new Set(nonces).size).toBe(1);
    expect(nonces[0]).toMatch(/^.{20,25}$/);
  });

  it.each([
    [50007, "The recipient does not accept direct messages from the bot"],
    [50013, "The bot could not send the card through Discord"],
  ])("explains the Discord error %i", async (code, reason) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = await propose();
    refuse = (route) => {
      const error = { code, message: "Refused" };
      if (route.endsWith("/messages")) throw new DiscordAPIError(error, code, 403, "POST", "", {});
    };
    expect((await deliver(id)).deliveries[0]?.lastError).toBe(reason);
  });

  it("does not take an account of another service for a Discord account", async () => {
    await db.exec(`UPDATE user_identities SET provider = 'slack' WHERE user_id = 'user-dev'`);
    const { id } = await propose();
    expect((await deliver(id)).deliveries[0]?.lastError).toBe(
      "The recipient has not linked a Discord account",
    );
    expect(cards()).toEqual([]);
  });

  it("shows no detail of a database error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = await propose();
    const query = db.query.bind(db);
    vi.spyOn(db, "query").mockImplementation((sql, ...rest) => {
      if (sql.includes('AS "cardVersion"')) throw new Error("connect 10.1.2.3 secret-detail");
      return query(sql, ...rest) as never;
    });
    const result = await deliver(id);
    expect(result.deliveries[0]?.lastError).toBe("KYRON could not read the card");
    expect(JSON.stringify([result, log.mock.calls])).not.toContain("secret-detail");
  });

  it("sends nothing without a proven account, and still reaches the others", async () => {
    const { id } = await propose({ participantIds: ["user-new", "user-dev"] });
    const result = await deliver(id);
    expect(result).toMatchObject({ delivered: 1, failed: 1 });
    expect(result.deliveries.find((item) => item.status === "failed")).toMatchObject({
      recipientUserId: "user-new",
      lastError: "The recipient has not linked a Discord account",
    });
    expect(cards().map(({ path }) => path)).toEqual([`/channels/7${DEV}/messages`]);
  });

  it.each([
    ["the project has no connected Discord", `UPDATE integrations SET status = 'disconnected'`],
    [
      "the recipient left the project",
      `UPDATE project_memberships SET revoked_at = now() WHERE user_id = 'user-dev'`,
    ],
  ])("sends nothing when %s", async (_name, change) => {
    const { id } = await propose();
    await db.exec(change);
    const result = await deliver(id);
    expect(result).toMatchObject({ delivered: 0, failed: 1 });
    expect(result.deliveries[0]?.lastError).toContain("no connected Discord");
    expect(bot.rest.post).not.toHaveBeenCalled();
  });

  it("serves the web inbox without a bot, and says why it cannot send the rest", async () => {
    await app.close();
    app = startApp(undefined);
    const { id } = await propose();
    const result = await deliver(id, ["web_inbox", "discord_card", "email"]);
    expect(
      Object.fromEntries(result.deliveries.map((item) => [item.channel, item.lastError])),
    ).toEqual({
      web_inbox: null,
      discord_card: "The Discord bot is not set up",
      email: "This delivery channel is not supported",
    });
  });

  it("does not let a title or a name hide a link or add a line", async () => {
    const trick = `[free gift](https://evil.example)\n**จองแล้ว** @everyone ${"ก".repeat(3000)}`;
    await db.query(`UPDATE projects SET name = $1`, [trick]);
    await db.query(`UPDATE users SET display_name = $1`, [trick]);
    const { id } = await propose({ title: trick });
    await deliver(id);
    const content = textOf(cards()[0]?.body);
    expect(content.match(/free gift/g)).toHaveLength(3);
    expect(content).not.toMatch(/(?<!\\)\]\(/);
    expect(content.split("\n").filter((line) => line.startsWith("**"))).toEqual(["**รอตอบรับ**"]);
    expect(content.length).toBeLessThan(4000);
  });

  it("has no buttons when there is nothing left to answer", async () => {
    const { id } = await propose();
    await respondToSchedulingCard(db, "user-dev", "proj-alpha", id, {
      action: "accept",
      expectedVersion: 1,
    });
    await deliver(id);
    expect(textOf(cards()[0]?.body)).toContain("**ตอบรับครบแล้ว รอจอง**");
    expect(textOf(cards()[0]?.body)).not.toContain("ตอบภายใน");
    expect(buttons(cards()[0]?.body)).toEqual([]);
  });
});

describe("answering a scheduling card (#107)", () => {
  it("says that the time is over for a request that nobody booked", async () => {
    const { id } = await propose();
    await deliver(id);
    await db.exec(`UPDATE scheduling_requests
      SET status = 'approved', expires_at = now() - interval '1 minute'`);
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain("**หมดเวลาตอบ**");
    expect(result().card?.components[0]?.accent_color).toBeUndefined();
  });

  it("records an acceptance and shows the new status without buttons", async () => {
    const { id } = await propose();
    await deliver(id);
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());

    expect(result().first?.type).toBe(6);
    expect(textOf(result().card)).toContain("**ตอบรับครบแล้ว รอจอง**");
    expect(textOf(result().card)).toContain("คุณเลือกตอบรับ");
    expect(buttons(result().card)).toEqual([]);
    expect(result().card?.content).toBeUndefined();
    // The colour follows the status.
    expect(cardOf(DEV)?.components[0]?.accent_color).toBeUndefined();
    expect(result().card?.components[0]?.accent_color).toBe(COLORS.success);
    expect(await requestNow(id)).toMatchObject({
      status: "approved",
      responses: [{ actorUserId: "user-dev", action: "accept" }],
    });
  });

  it("clears the text of a card from before this design, which Discord does not allow beside the parts", async () => {
    await deliver((await propose()).id);
    const card = cardOf(DEV);
    const { result } = await click(card && { ...card, content: "Security review" }, "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    // discord.js sends its `null` as an empty text.
    expect(result().card).toMatchObject({ content: "" });
    expect(textOf(result().card)).toContain("**ตอบรับครบแล้ว รอจอง**");
  });

  it("takes a click after the bot started again", async () => {
    const { id } = await propose();
    await deliver(id);
    bot.channels.cache.clear();
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(await requestNow(id)).toMatchObject({ status: "approved" });
  });

  it("asks for a reason before it declines", async () => {
    const { id } = await propose();
    await deliver(id);
    const opened = await click(cardOf(DEV), "ปฏิเสธ");
    await vi.waitFor(() => expect(opened.result().first).toBeDefined());
    const form = opened.result().first;
    expect(form?.type).toBe(9);
    expect(form?.data?.components[0]?.component).toMatchObject({
      custom_id: "reason",
      required: true,
    });
    expect(await requestNow(id)).toMatchObject({ status: "pending", responses: [] });

    const { result } = await sendForm(form?.data?.custom_id, "ติดประชุมลูกค้า");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain("คุณเลือกปฏิเสธ");
    expect(buttons(result().card)).toEqual([]);
    expect(await requestNow(id)).toMatchObject({
      status: "declined",
      responses: [{ actorUserId: "user-dev", action: "decline", reason: "ติดประชุมลูกค้า" }],
    });
  });

  it.each([
    ["the status of a closed request, also after its time limit", "status = 'declined'", "ปฏิเสธ"],
    ["no buttons for a newer version of the request", "version = 2", "รอตอบรับ"],
  ])("shows %s", async (_name, change, status) => {
    const { id } = await propose();
    await deliver(id);
    const limit = change.startsWith("status") ? ", expires_at = now() - interval '1 minute'" : "";
    await db.exec(`UPDATE scheduling_requests SET ${change}${limit}`);
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain(`**${status}**`);
    expect(buttons(result().card)).toEqual([]);
    expect(await requestNow(id)).toMatchObject({ responses: [] });
  });

  it("takes a wish to talk without a reason", async () => {
    const { id } = await propose();
    await deliver(id);
    const opened = await click(cardOf(DEV), "ขอคุยเพิ่ม");
    await vi.waitFor(() => expect(opened.result().first).toBeDefined());
    const form = opened.result().first?.data;
    expect(form?.components[0]?.component).toMatchObject({ required: false });
    const { result } = await sendForm(form?.custom_id, "");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(await requestNow(id)).toMatchObject({
      status: "discuss",
      responses: [{ action: "discuss", reason: null }],
    });
  });

  it("does not decline with a reason of only spaces, and keeps the card", async () => {
    const { id } = await propose();
    await deliver(id);
    const customId = buttons(cardOf(DEV))[2]?.custom_id;
    const { result } = await sendForm(customId, "   ");
    await vi.waitFor(() => expect(result().note).toBeDefined());
    expect(textOf(result().note)).toContain("เหตุผล");
    expect(result().note?.flags).toBe(32768 | 64);
    expect(result().card).toBeUndefined();
    expect(await requestNow(id)).toMatchObject({ status: "pending", responses: [] });
  });

  it("waits for the others after one person accepted", async () => {
    const { id } = await propose({ participantIds: ["user-dev", "user-lead"] });
    await deliver(id);
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain("**รอตอบรับ**");
    expect(textOf(result().card)).toContain("คุณเลือกตอบรับ");
    expect(buttons(result().card)).toEqual([]);
    expect(await requestNow(id)).toMatchObject({ status: "pending", version: 1 });
  });

  it("changes nothing when the card is clicked again, also before the first answer is back", async () => {
    const { id } = await propose({ participantIds: ["user-dev", "user-lead"] });
    await deliver(id);
    const card = cardOf(DEV);
    // PGlite runs one transaction at a time, so this does not test the lock on the request.
    const clicks = await Promise.all([click(card, "ตอบรับ"), click(card, "ตอบรับ")]);
    for (const { result } of clicks) await vi.waitFor(() => expect(result().card).toBeDefined());
    const before = await requestNow(id);
    expect(before?.responses).toHaveLength(1);

    const { result } = await sendForm(buttons(card)[2]?.custom_id, "เปลี่ยนใจ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain("คุณเลือกตอบรับ");
    expect(await requestNow(id)).toEqual(before);
  });

  it("changes nothing when the time is over", async () => {
    const { id } = await propose();
    await deliver(id);
    await db.exec(`UPDATE scheduling_requests SET expires_at = now() - interval '1 minute'`);
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain("**หมดเวลาตอบ**");
    expect(buttons(result().card)).toEqual([]);
    expect(await requestNow(id)).toMatchObject({ status: "pending", responses: [] });
  });

  it("changes nothing when someone else closed the request first", async () => {
    const { id } = await propose({ participantIds: ["user-dev", "user-lead"] });
    await deliver(id);
    await respondToSchedulingCard(db, "user-lead", "proj-alpha", id, {
      action: "decline",
      expectedVersion: 1,
      reason: "Busy",
    });
    const before = await requestNow(id);
    const card = cardOf(DEV);
    const { result } = await click(card, "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    expect(textOf(result().card)).toContain("**ปฏิเสธ**");
    expect(textOf(result().card)).not.toContain("Busy");
    expect(textOf(result().card)).not.toContain("คุณเลือก");
    expect(buttons(result().card)).toEqual([]);
    expect(await requestNow(id)).toEqual(before);
  });

  it.each([
    ["another participant", LEAD, ""],
    ["an account without a proven link", OTHER, ""],
    [
      "an account that was linked to another participant since",
      DEV,
      `UPDATE user_identities SET user_id = 'user-x' WHERE external_id = '${DEV}'`,
    ],
    [
      "a participant who left the project",
      DEV,
      `UPDATE project_memberships SET revoked_at = now() WHERE user_id = 'user-dev'`,
    ],
    [
      "a member who is not in the request any more",
      DEV,
      `UPDATE scheduling_requests SET participant_ids = array_remove(participant_ids, 'user-dev')`,
    ],
    ["a project that turned Discord off", DEV, `UPDATE integrations SET status = 'disconnected'`],
  ])("refuses %s and leaves the card alone", async (_name, account, change) => {
    await db.exec(`
      INSERT INTO users (id, email, display_name) VALUES ('user-x', 'x@example.com', 'Kai');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
        VALUES ('mem-4', 'ws-1', 'proj-alpha', 'user-x', 'member');
    `);
    const { id } = await propose({ participantIds: ["user-dev", "user-lead", "user-x"] });
    await deliver(id);
    const card = cardOf(DEV);
    await db.exec(change);
    const { result } = await click(card, "ตอบรับ", { account });
    await vi.waitFor(() => expect(result().note).toBeDefined());
    expect(result().note?.flags).toBe(32768 | 64);
    // An account without a link can do something about it, so it gets another text.
    expect(textOf(result().note)).toContain(
      account === OTHER ? "ยังไม่ได้เชื่อมกับ KYRON" : "ใช้กับบัญชีของคุณไม่ได้",
    );
    expect(textOf(result().note)).not.toMatch(/Security review|Atlas/);
    expect(result().card).toBeUndefined();
    expect(await requestNow(id)).toMatchObject({ status: "pending", responses: [] });
  });

  it("does not take a delivery to the web inbox for a card", async () => {
    const { id } = await propose();
    const inbox = (await deliver(id, ["web_inbox"])).deliveries[0];
    expect(inbox).toMatchObject({ status: "delivered", externalMessageId: null });
    const { result } = await interact({
      type: 3,
      data: { component_type: 2, custom_id: `kyron-card:accept:${inbox?.id}` },
    });
    await vi.waitFor(() => expect(result().note).toBeDefined());
    expect(textOf(result().note)).toContain("ใช้กับบัญชีของคุณไม่ได้");
    expect(await requestNow(id)).toMatchObject({ status: "pending", responses: [] });
  });

  it("shows no card when access ends just after the answer", async () => {
    const { id } = await propose();
    await deliver(id);
    await db.exec(`
      CREATE FUNCTION turn_discord_off() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN UPDATE integrations SET status = 'disconnected'; RETURN NULL; END $$;
      CREATE TRIGGER turn_discord_off AFTER INSERT ON scheduling_responses
        EXECUTE FUNCTION turn_discord_off();
    `);
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().note).toBeDefined());
    expect(textOf(result().note)).toContain("ใช้กับบัญชีของคุณไม่ได้");
    expect(result().card).toBeUndefined();
    expect(await requestNow(id)).toMatchObject({ status: "approved" });
  });

  it("answers safely and logs no detail when something fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = await propose();
    await deliver(id);
    const query = vi.spyOn(db, "query").mockRejectedValue(new Error("secret-detail"));
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().note).toBeDefined());
    query.mockRestore();
    expect(textOf(result().note)).toContain("ลองใหม่");
    expect(result().card).toBeUndefined();
    expect(JSON.stringify(log.mock.calls)).toContain("scheduling card");
    expect(JSON.stringify([result().note, log.mock.calls])).not.toMatch(/secret-detail|token/);
  });

  it("does not hide an error while it records the answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = await propose();
    await deliver(id);
    const query = db.query.bind(db);
    const failing = vi.spyOn(db, "query").mockImplementation((sql, ...rest) => {
      if (sql.includes("FOR UPDATE")) throw new Error("secret-detail");
      return query(sql, ...rest) as never;
    });
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().note ?? result().card).toBeDefined());
    failing.mockRestore();
    expect(textOf(result().note)).toContain("ลองใหม่");
    expect(result().card).toBeUndefined();
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-detail");
    expect(await requestNow(id)).toMatchObject({ status: "pending", responses: [] });
  });

  it("leaves buttons that are not a card's alone", async () => {
    const { id } = await propose();
    await deliver(id);
    const others = [];
    for (const custom_id of [
      "other",
      "kyron-card:book:sdel-1",
      "kyron-card:accept",
      "kyron-card:accept:sdel-1:extra",
      "x:accept:1",
    ]) {
      others.push(await interact({ type: 3, data: { component_type: 2, custom_id } }));
    }
    // This click comes last, so the bot is done with the others when its card is back.
    const { result } = await click(cardOf(DEV), "ตอบรับ");
    await vi.waitFor(() => expect(result().card).toBeDefined());
    for (const other of others) {
      expect(other.result()).toEqual({ first: undefined, card: undefined, note: undefined });
    }
  });
});
