import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations, resolveUserByIdentity, withUserContext } from "@kyron/database";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { issueSessionToken, signProviderIdentity } from "./auth.ts";
import {
  type DiscordCommand,
  type DiscordCommandEvent,
  runDiscordCommand,
  suggestProjects,
} from "./discord-commands.ts";
import { textOf } from "./discord-test-text.ts";

const SECRET = "test-session-secret-0123456789abcdef";
let db: PGlite;
let app: ReturnType<typeof buildApp>;

const createApi = (env: Record<string, string> = { DISCORD_BOT_TOKEN: "synthetic-token" }) =>
  buildApp(parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET, ...env }), { db });

const call = (method: "GET" | "POST" | "DELETE", url: string, userId: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
    payload,
  });

const requestCode = async (userId: string) => {
  const res = await call("POST", "/identities/discord/code", userId);
  expect(res.statusCode).toBe(201);
  return res.json() as { code: string; expiresAt: string };
};

const run = async (command: DiscordCommand, event: Partial<DiscordCommandEvent> = {}) => {
  const reply = await runDiscordCommand(db, {
    discordUserId: "disc-lead",
    channel: { guildId: "guild-1", channelId: "chan-1", name: "atlas-dev" },
    canManageChannel: true,
    command,
    ...event,
  });
  return textOf(reply);
};

const link = async (userId: string, discordUserId: string) =>
  run({ name: "link", code: (await requestCode(userId)).code }, { discordUserId });
const linkedUser = async (discordUserId: string) =>
  (await resolveUserByIdentity(db, "discord", discordUserId))?.id;
const channelsOf = async (projectId: string, userId = "user-lead") =>
  (await call("GET", `/projects/${projectId}/discord/channels`, userId)).json().channels;

beforeEach(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');
    INSERT INTO projects (id, workspace_id, slug, name) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Billing'),
      ('proj-other', 'ws-1', 'other', 'Private Work');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-beta', 'user-lead', 'maintainer'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-4', 'ws-1', 'proj-other', 'user-other', 'owner');
  `);
  app = createApi();
});

afterEach(async () => {
  await app.close();
  await db.close();
});

describe("proving a Discord account (#107)", () => {
  it("links the account that sent the code, and names the KYRON account", async () => {
    const { code, expiresAt } = await requestCode("user-dev");
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    const minutes = (Date.parse(expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(8);
    expect(minutes).toBeLessThan(11);
    expect(await linkedUser("disc-dev")).toBeUndefined();

    const typed = ` ${code.toLowerCase()} `;
    const reply = await run({ name: "link", code: typed }, { discordUserId: "disc-dev" });
    expect(reply).toContain("Arun Dev");
    expect(await linkedUser("disc-dev")).toBe("user-dev");
  });

  it("replaces the person's Discord account and keeps their other accounts", async () => {
    await db.exec(`INSERT INTO user_identities (id, user_id, provider, external_id, verified_at)
      VALUES ('ident-gh', 'user-dev', 'github', 'gh-dev', now())`);
    await link("user-dev", "disc-old");
    await link("user-dev", "disc-new");
    expect(await linkedUser("disc-old")).toBeUndefined();
    expect(await linkedUser("disc-new")).toBe("user-dev");
    expect((await resolveUserByIdentity(db, "github", "gh-dev"))?.id).toBe("user-dev");
  });

  it("reads O as 0, and I and L as 1", async () => {
    await requestCode("user-dev");
    await db.exec(`UPDATE discord_link_codes SET code_hash = encode(sha256('0101ABCDEF'), 'hex')`);
    await run({ name: "link", code: "OIolABCDEF" }, { discordUserId: "disc-dev" });
    expect(await linkedUser("disc-dev")).toBe("user-dev");
  });

  it("refuses a code that was used, replaced, expired or made up", async () => {
    const used = (await requestCode("user-dev")).code;
    await run({ name: "link", code: used }, { discordUserId: "disc-dev" });
    // Before a newer code replaces it, so only the first use can be the reason.
    expect(await run({ name: "link", code: used }, { discordUserId: "disc-attacker" })).toContain(
      "รหัสไม่ถูกต้องหรือหมดอายุ",
    );
    expect(await linkedUser("disc-dev")).toBe("user-dev");
    const replaced = (await requestCode("user-dev")).code;
    const expired = (await requestCode("user-dev")).code;
    // Before anything expires, so only the newer code can be the reason.
    expect(await run({ name: "link", code: replaced })).toContain("รหัสไม่ถูกต้องหรือหมดอายุ");
    await db.exec(`UPDATE discord_link_codes SET expires_at = now() - interval '1 second'`);

    for (const code of [used, replaced, expired, "0000000000", ""]) {
      const reply = await run({ name: "link", code }, { discordUserId: "disc-attacker" });
      expect(reply).toContain("รหัสไม่ถูกต้องหรือหมดอายุ");
    }
    expect(await linkedUser("disc-attacker")).toBeUndefined();
    expect(await linkedUser("disc-dev")).toBe("user-dev");
  });

  it("gives a new code its full time after the earlier one expired", async () => {
    await requestCode("user-dev");
    await db.exec(`UPDATE discord_link_codes SET expires_at = now() - interval '1 second'`);
    await link("user-dev", "disc-dev");
    expect(await linkedUser("disc-dev")).toBe("user-dev");
  });

  it("lets a person reach only their own code in the database", async () => {
    const { code } = await requestCode("user-lead");
    await withUserContext(db, "user-dev", async (tx) => {
      expect((await tx.query(`SELECT * FROM discord_link_codes`)).rows).toEqual([]);
      const changed = await tx.query(
        `UPDATE discord_link_codes SET expires_at = now() RETURNING user_id`,
      );
      expect(changed.rows).toEqual([]);
    });
    await expect(
      withUserContext(db, "user-dev", (tx) =>
        tx.query(
          `INSERT INTO discord_link_codes (user_id, code_hash, expires_at)
           VALUES ('user-other', 'chosen-hash', now() + interval '1 minute')`,
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await run({ name: "link", code }, { discordUserId: "disc-lead" });
    expect(await linkedUser("disc-lead")).toBe("user-lead");
  });

  it("does not keep the code itself in the database", async () => {
    const { code } = await requestCode("user-dev");
    const stored = await db.query(`SELECT * FROM discord_link_codes`);
    expect(stored.rows).toHaveLength(1);
    expect(JSON.stringify(stored.rows)).not.toContain(code);
  });

  it("does not trust a link without proof, and lets the real owner take it over", async () => {
    await db.exec(`
      INSERT INTO user_identities (id, user_id, provider, external_id)
      VALUES ('old-1', 'user-other', 'discord', 'disc-dev');
    `);
    expect(await linkedUser("disc-dev")).toBeUndefined();
    await link("user-dev", "disc-dev");
    expect(await linkedUser("disc-dev")).toBe("user-dev");
  });

  it("moves the Discord account when its owner proves it for another KYRON account", async () => {
    await link("user-dev", "disc-dev");
    await link("user-lead", "disc-dev");
    expect(await linkedUser("disc-dev")).toBe("user-lead");
  });

  it("replaces the person's earlier Discord account, so a code that leaked can be undone", async () => {
    await link("user-dev", "disc-attacker");
    await link("user-lead", "disc-lead");
    await link("user-dev", "disc-dev");
    expect(await linkedUser("disc-attacker")).toBeUndefined();
    expect(await linkedUser("disc-dev")).toBe("user-dev");
    expect(await linkedUser("disc-lead")).toBe("user-lead");
  });

  it("accepts no typed Discord ID, and the app role cannot write the proof directly", async () => {
    const typed = { provider: "discord", externalId: "disc-lead" };
    expect((await call("POST", "/identities/link", "user-dev", typed)).statusCode).toBe(400);
    await expect(
      withUserContext(db, "user-dev", (tx) =>
        tx.query(`INSERT INTO user_identities (id, user_id, provider, external_id, verified_at)
                  VALUES ('forged', 'user-dev', 'discord', 'disc-lead', now())`),
      ),
    ).rejects.toThrow(/permission denied/);
    await call("POST", "/identities/link", "user-dev", { provider: "github", externalId: "dev" });
    await expect(
      withUserContext(db, "user-dev", (tx) =>
        tx.query(`UPDATE user_identities SET verified_at = now()`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("gives a code only to a signed-in person, and only when there is a bot to read it", async () => {
    const anonymous = await app.inject({ method: "POST", url: "/api/v1/identities/discord/code" });
    expect(anonymous.statusCode).toBe(401);
    await link("user-dev", "disc-dev");
    const signedByDiscord = await app.inject({
      method: "POST",
      url: "/api/v1/identities/discord/code",
      headers: {
        "x-kyron-provider": "discord",
        "x-kyron-external-id": "disc-dev",
        "x-kyron-provider-signature": signProviderIdentity("discord", "disc-dev", SECRET),
      },
    });
    expect(signedByDiscord.statusCode).toBe(401);
    await app.close();
    app = createApi({});
    expect((await call("POST", "/identities/discord/code", "user-dev")).statusCode).toBe(503);
  });
});

describe("mapping a Discord channel to a project (#107)", () => {
  const connect = (projectId: string, event?: Partial<DiscordCommandEvent>) =>
    run({ name: "connect", projectId }, event);

  it("lets a lead connect the channel, see it on the web and remove it there", async () => {
    await link("user-lead", "disc-lead");
    expect(await connect("proj-alpha")).toContain("Atlas Auth");
    expect(await channelsOf("proj-alpha", "user-dev")).toMatchObject([
      { guildId: "guild-1", channelId: "chan-1", channelName: "atlas-dev" },
    ]);
    const status = await db.query(
      `SELECT status FROM integrations WHERE project_id = 'proj-alpha' AND provider = 'discord'`,
    );
    expect(status.rows).toEqual([{ status: "connected" }]);

    const path = "/projects/proj-alpha/discord/channels/chan-1";
    expect((await call("DELETE", path, "user-dev")).statusCode).toBe(403);
    expect((await call("DELETE", path, "user-other")).statusCode).toBe(403);
    expect(
      (await call("DELETE", "/projects/proj-beta/discord/channels/chan-1", "user-lead")).statusCode,
    ).toBe(404);
    expect(await channelsOf("proj-alpha")).toHaveLength(1);
    expect((await call("DELETE", path, "user-lead")).statusCode).toBe(200);
    expect(await channelsOf("proj-alpha")).toEqual([]);
  });

  it("keeps a channel on one project until it is disconnected", async () => {
    await link("user-lead", "disc-lead");
    await link("user-other", "disc-other");
    await connect("proj-alpha");
    expect(await connect("proj-beta")).toContain("ผูกกับโครงการอื่นอยู่แล้ว");
    const stranger = await connect("proj-other", { discordUserId: "disc-other" });
    expect(stranger).toContain("ผูกกับโครงการอื่นอยู่แล้ว");
    expect(stranger).not.toContain("Atlas");

    // Connecting again is safe, and picks up a new channel name.
    const renamed = { guildId: "guild-1", channelId: "chan-1", name: "atlas" };
    expect(await connect("proj-alpha", { channel: renamed })).toContain("Atlas Auth");
    expect(await channelsOf("proj-alpha")).toMatchObject([{ channelName: "atlas" }]);

    const theirs = await run({ name: "disconnect" }, { discordUserId: "disc-other" });
    expect(theirs).toContain("ไม่ได้ผูก");
    expect(await channelsOf("proj-alpha")).toHaveLength(1);
    const last = await run({ name: "disconnect" });
    expect(last).toContain("ยกเลิก");
    expect(last, "nothing is connected any more").toContain("การ์ดนัดหมาย");
    expect(await channelsOf("proj-alpha")).toEqual([]);
    expect(await connect("proj-beta")).toContain("Beacon Billing");
  });

  it("leaves the other channels alone when one is connected or disconnected", async () => {
    await link("user-lead", "disc-lead");
    const channel = (channelId: string) => ({
      channel: { guildId: "guild-1", channelId, name: channelId },
    });
    const ids = async (projectId: string) =>
      (await channelsOf(projectId)).map((item: { channelId: string }) => item.channelId);
    await connect("proj-alpha", channel("chan-1"));
    await connect("proj-alpha", channel("chan-2"));
    await connect("proj-beta", channel("chan-3"));
    expect(await ids("proj-alpha")).toEqual(["chan-1", "chan-2"]);
    expect(await ids("proj-beta")).toEqual(["chan-3"]);

    expect(await run({ name: "disconnect" }, channel("chan-1"))).not.toContain("การ์ดนัดหมาย");
    expect(await ids("proj-alpha")).toEqual(["chan-2"]);
    expect(await ids("proj-beta")).toEqual(["chan-3"]);
    await connect("proj-alpha", channel("chan-1"));
    await call("DELETE", "/projects/proj-alpha/discord/channels/chan-1", "user-lead");
    expect(await ids("proj-alpha")).toEqual(["chan-2"]);
  });

  it("marks the project's Discord integration as connected again", async () => {
    await link("user-lead", "disc-lead");
    await connect("proj-alpha");
    await db.exec(`UPDATE integrations SET status = 'disconnected'`);
    await connect("proj-alpha");
    const { rows } = await db.query(`SELECT status FROM integrations`);
    expect(rows).toEqual([{ status: "connected" }]);
  });

  it("protects the channels in the database too, and removes them with their project", async () => {
    await link("user-lead", "disc-lead");
    await connect("proj-alpha");
    const seenBy = (userId: string) =>
      withUserContext(
        db,
        userId,
        async (tx) => (await tx.query(`SELECT channel_id FROM discord_channel_bindings`)).rows,
      );
    expect(await seenBy("user-dev")).toEqual([{ channel_id: "chan-1" }]);
    expect(await seenBy("user-other")).toEqual([]);
    await expect(
      withUserContext(db, "user-dev", (tx) =>
        tx.query(
          `INSERT INTO discord_channel_bindings
             (channel_id, guild_id, channel_name, workspace_id, project_id)
           VALUES ('chan-2', 'guild-1', 'forged', 'ws-1', 'proj-alpha')`,
        ),
      ),
    ).rejects.toThrow(/row-level security/);

    await requestCode("user-dev");
    await db.exec(`
      DELETE FROM projects WHERE id = 'proj-alpha';
      DELETE FROM users WHERE id = 'user-dev';
    `);
    expect((await db.query(`SELECT * FROM discord_channel_bindings`)).rows).toEqual([]);
    expect((await db.query(`SELECT * FROM discord_link_codes`)).rows).toEqual([]);
  });

  it("refuses people who do not lead the project or do not manage the channel", async () => {
    await link("user-lead", "disc-lead");
    await link("user-dev", "disc-dev");
    const refusals = [
      [await connect("proj-alpha", { discordUserId: "disc-dev" }), "Owner"],
      [await connect("proj-other"), "Owner"],
      [await connect("no-such-project"), "Owner"],
      [await connect("proj-alpha", { discordUserId: "disc-nobody" }), "/kyron-link"],
      [await connect("proj-alpha", { canManageChannel: false }), "Manage Channels"],
      [await connect("proj-alpha", { channel: null }), "ห้องข้อความ"],
    ] as const;
    for (const [reply, reason] of refusals) expect(reply).toContain(reason);
    expect(await channelsOf("proj-alpha")).toEqual([]);

    await connect("proj-alpha");
    await run({ name: "disconnect" }, { canManageChannel: false });
    await run({ name: "disconnect" }, { discordUserId: "disc-dev" });
    expect(await channelsOf("proj-alpha")).toHaveLength(1);
  });

  it("suggests only the projects that the person leads", async () => {
    await link("user-lead", "disc-lead");
    await link("user-dev", "disc-dev");
    expect(await suggestProjects(db, "disc-lead", "")).toEqual([
      { name: "Atlas Auth", value: "proj-alpha" },
      { name: "Beacon Billing", value: "proj-beta" },
    ]);
    expect(await suggestProjects(db, "disc-lead", "  BEAC ")).toEqual([
      { name: "Beacon Billing", value: "proj-beta" },
    ]);
    expect(await suggestProjects(db, "disc-dev", "")).toEqual([]);
    expect(await suggestProjects(db, "disc-nobody", "")).toEqual([]);
  });

  it("stays within Discord's limits of 25 choices and 100 characters", async () => {
    await link("user-lead", "disc-lead");
    await db.exec(`
      INSERT INTO projects (id, workspace_id, slug, name)
        SELECT 'many-' || n, 'ws-1', 'many-' || n, 'Many ' || n || repeat('x', 120)
        FROM generate_series(1, 30) AS n;
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
        SELECT 'many-mem-' || n, 'ws-1', 'many-' || n, 'user-lead', 'owner'
        FROM generate_series(1, 30) AS n;
    `);
    const choices = await suggestProjects(db, "disc-lead", "many");
    expect(choices).toHaveLength(25);
    for (const { name, value } of choices) {
      expect(name).toHaveLength(100);
      expect(value).toMatch(/^many-/);
    }
  });

  it("shows the channels only to people in the project", async () => {
    await link("user-lead", "disc-lead");
    await connect("proj-alpha");
    const res = await call("GET", "/projects/proj-alpha/discord/channels", "user-other");
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("chan-1");
    const url = "/api/v1/projects/proj-alpha/discord/channels";
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: `${url}/chan-1` })).statusCode).toBe(401);
  });
});
