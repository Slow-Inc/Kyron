import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import {
  applyMigrations,
  bindGitHubRepository,
  connectDiscordChannel,
  disconnectDiscordChannel,
  disconnectProjectDiscordChannel,
  listAccessibleProjects,
  revokeGitHubRepository,
} from "@kyron/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { issueSessionToken } from "./auth.ts";

const SECRET = "test-connections-secret-0123456789ab";
const config = parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET });
const LIVE = {
  assistant: "live",
  discordBot: "online",
  github: "live",
  googleCalendar: "sample",
  temporaryData: true,
} as const;
const db = new PGlite();
const app = buildApp(config, { db, connections: () => LIVE });
const get = (path: string, userId?: string) =>
  app.inject({
    url: `/api/v1${path}`,
    headers: userId ? { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` } : {},
  });

beforeAll(async () => {
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'team', 'Team');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Lead'), ('user-dev', 'dev@example.com', 'Dev');
    INSERT INTO user_identities (id, user_id, provider, external_id, verified_at) VALUES
      ('i1', 'user-lead', 'discord', 'disc-lead', '2026-12-20T00:00:00Z'),
      ('i2', 'user-dev', 'discord', 'disc-dev', '2026-12-20T00:00:00Z');
    INSERT INTO projects (id, workspace_id, slug, name, summary)
      VALUES ('proj-1', 'ws-1', 'one', 'One', 'Project');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
      VALUES ('m1', 'ws-1', 'proj-1', 'user-lead', 'owner');
  `);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("GET /connections", () => {
  it("tells a signed-in person what is real, what is a sample and what is off", async () => {
    expect((await get("/connections")).statusCode).toBe(401);
    expect((await get("/connections", "user-lead")).json()).toEqual(LIVE);
    const bare = buildApp(config, { db });
    const res = await bare.inject({
      url: "/api/v1/connections",
      headers: { authorization: `Bearer ${issueSessionToken("user-lead", SECRET)}` },
    });
    expect(res.json()).toEqual({
      assistant: "off",
      discordBot: "off",
      github: "off",
      googleCalendar: "off",
      temporaryData: false,
    });
    await bare.close();
  });
});

describe("GET /identities", () => {
  it("lists the reader's own accounts only", async () => {
    expect((await get("/identities")).statusCode).toBe(401);
    expect((await get("/identities", "user-dev")).json()).toEqual({
      identities: [{ provider: "discord", externalId: "disc-dev", verified: true }],
    });
  });
});

describe("the connection label of a project", () => {
  const status = async (provider: string) =>
    (await listAccessibleProjects(db, "user-lead"))[0]?.integrations.find(
      (item) => item.provider === provider,
    )?.status;

  it("follows the last Discord channel", async () => {
    const connect = (channelId: string) =>
      connectDiscordChannel(db, "user-lead", "proj-1", { guildId: "g", channelId, name: "team" });
    await connect("c1");
    await connect("c2");
    await disconnectDiscordChannel(db, "user-lead", "c1");
    expect(await status("discord")).toBe("connected");
    await disconnectProjectDiscordChannel(db, "user-lead", "proj-1", "c2");
    expect(await status("discord")).toBe("disconnected");
    await connect("c1");
    await disconnectDiscordChannel(db, "user-lead", "c1");
    expect(await status("discord")).toBe("disconnected");
  });

  it("follows the last GitHub repository", async () => {
    const bind = (repositoryId: string) =>
      bindGitHubRepository(
        db,
        "user-lead",
        "proj-1",
        { installationId: "1", repositoryId, fullName: `team/${repositoryId}` },
        async () => ({ approved: true }),
      );
    const [first, second] = [await bind("r1"), await bind("r2")];
    await revokeGitHubRepository(db, "user-lead", "proj-1", first.id);
    expect(await status("github")).toBe("connected");
    await revokeGitHubRepository(db, "user-lead", "proj-1", second.id);
    expect(await status("github")).toBe("disconnected");
  });
});
