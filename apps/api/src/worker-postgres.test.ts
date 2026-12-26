import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  applyMigrations,
  createPostgresPoolExecutor,
  createSchedulingRequest,
  deliverDueSchedulingCard,
  deliverPendingOutbox,
  deliverPendingSchedulingCards,
  enqueueSchedulingDeliveries,
  type GitHubSyncSource,
  syncDueRepository,
} from "@kyron/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** PGlite runs one query at a time, so only a PostgreSQL server can show that claims are safe. */
function findPostgres(): string | undefined {
  const isWindows = process.platform === "win32";
  const root = isWindows ? "C:/Program Files/PostgreSQL" : "/usr/lib/postgresql";
  const installed = existsSync(root) ? readdirSync(root).map((v) => join(root, v, "bin")) : [];
  return [...installed, ...(process.env.PATH ?? "").split(delimiter)].find((folder) =>
    existsSync(join(folder, isWindows ? "initdb.exe" : "initdb")),
  );
}

async function findFreePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (!address || typeof address === "string") throw new Error("No free port");
  return address.port;
}

const bin = findPostgres();
// The runner of CI has PostgreSQL. Skipping there would hide that nothing checks this any more.
if (!bin && process.env.CI) throw new Error("PostgreSQL was not found");

describe.skipIf(!bin)("two workers on one PostgreSQL server", () => {
  let folder: string;
  let server: ReturnType<typeof spawn>;
  let first: ReturnType<typeof createPostgresPoolExecutor>;
  let second: ReturnType<typeof createPostgresPoolExecutor>;

  beforeAll(async () => {
    const tool = (name: string) => join(bin ?? "", name);
    folder = mkdtempSync(join(tmpdir(), "kyron-postgres-"));
    const options = ["-U", "postgres", "-E", "UTF8", "--auth=trust", "--no-sync"];
    execFileSync(tool("initdb"), ["-D", folder, ...options]);
    const port = await findFreePort();
    server = spawn(
      tool("postgres"),
      ["-D", folder, "-p", `${port}`, "-h", "127.0.0.1", "-k", "", "-F"],
      { stdio: "ignore" },
    );
    const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
    first = createPostgresPoolExecutor(url);
    second = createPostgresPoolExecutor(url);
    for (let attempt = 1; ; attempt += 1) {
      const isUp = await first.query("SELECT 1").then(
        () => true,
        () => false,
      );
      if (isUp) break;
      if (attempt === 100) throw new Error("PostgreSQL did not start");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await applyMigrations(first);
    await first.exec(`
      INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
      INSERT INTO users (id, email, display_name)
        SELECT 'user-' || n, 'user' || n || '@example.com', 'User ' || n
        FROM generate_series(0, 30) n;
      INSERT INTO projects (id, workspace_id, slug, name) VALUES ('p-1', 'ws-1', 'p-1', 'One');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
        SELECT 'mem-' || n, 'ws-1', 'p-1', 'user-' || n, CASE n WHEN 0 THEN 'owner' ELSE 'member' END
        FROM generate_series(0, 30) n;
    `);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    if (server) {
      server.kill("SIGINT");
      if (server.exitCode === null) await once(server, "exit");
    }
    rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  /** Runs both workers until neither finds work. */
  const drain = async (pass: (db: typeof first) => Promise<number>) => {
    const work = async (db: typeof first) => {
      while ((await pass(db)) > 0);
    };
    await Promise.all([first, second, first, second].map(work));
  };

  it("delivers every event once", async () => {
    await first.exec(`
      INSERT INTO outbox_events (id, event_id, workspace_id, project_id, topic)
      SELECT 'out-' || n, 'event-' || n, 'ws-1', 'p-1', 'task.updated' FROM generate_series(1, 200) n`);
    const received: string[] = [];
    await drain(async (db) => {
      const { delivered } = await deliverPendingOutbox(db, async ({ id }) => {
        received.push(id);
      });
      return delivered;
    });
    expect(received).toHaveLength(200);
    expect(new Set(received).size).toBe(200);
  });

  it("sends every card once, also while the organizer sends them by hand", async () => {
    const people = Array.from({ length: 30 }, (_, index) => `user-${index + 1}`);
    const { id } = await createSchedulingRequest(first, "user-0", "p-1", {
      title: "Review",
      slotStart: "2099-12-22T14:00:00.000Z",
      slotEnd: "2099-12-22T15:00:00.000Z",
      participantIds: people,
      expiresAt: "2099-12-21T00:00:00.000Z",
    });
    await enqueueSchedulingDeliveries(first, "user-0", "p-1", id, ["discord_card"]);
    await first.exec("UPDATE scheduling_deliveries SET next_attempt_at = now()");
    const sent: string[] = [];
    const cards = {
      async sendCard({ recipientUserId }: { recipientUserId: string }) {
        sent.push(recipientUserId);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { externalMessageId: null };
      },
    };
    await Promise.all([
      drain(async (db) => (await deliverDueSchedulingCard(db, cards)).delivered),
      deliverPendingSchedulingCards(first, "user-0", "p-1", cards),
      deliverPendingSchedulingCards(second, "user-0", "p-1", cards),
    ]);
    expect(sent.sort()).toEqual(people.sort());
  });

  it("gives every repository to one worker", async () => {
    await first.exec(`
      INSERT INTO github_repo_bindings
        (id, workspace_id, project_id, installation_id, repository_id, full_name)
      SELECT 'b-' || n, 'ws-1', 'p-1', 'i-1', 'repo-' || n, 'o/repo-' || n
      FROM generate_series(1, 20) n`);
    const read: string[] = [];
    const source: GitHubSyncSource = {
      async fetchPage({ repositoryId }, kind) {
        if (kind === "pr") read.push(repositoryId);
        return { items: [], nextPage: null };
      },
    };
    await drain(async (db) => ((await syncDueRepository(db, source, 600)) ? 1 : 0));
    expect(read).toHaveLength(20);
    expect(new Set(read).size).toBe(20);
  });
});
