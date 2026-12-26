import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import {
  applyMigrations,
  type CardDeliveryTransport,
  createSchedulingRequest,
  deliverDueSchedulingCard,
  deliverPendingOutbox,
  deliverPendingSchedulingCards,
  enqueueSchedulingDeliveries,
  type GitHubSyncSource,
  readQueueStatus,
  rollbackMigrations,
  syncDueRepository,
} from "@kyron/database";
import { REST } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";
import { createCardSender, startWorker, type WorkerOptions } from "./worker.ts";

let db: PGlite;
let app: ReturnType<typeof buildApp>;
let stopWorker: (() => Promise<void>) | undefined;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');
    INSERT INTO user_identities (id, user_id, provider, external_id, verified_at) VALUES
      ('id-dev', 'user-dev', 'discord', '100000000000000002', now());
    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');
    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'maintainer');
    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', '{}', 'connected');
  `);
  app = buildApp(
    parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: "test-worker-secret-0123456789abc" }),
    { db },
  );
});

afterEach(async () => {
  await stopWorker?.();
  stopWorker = undefined;
  await app.close();
  await db.close();
  vi.restoreAllMocks();
});

const start = (options: Partial<WorkerOptions> = {}) => {
  const worker = startWorker({ db, pauseMs: 10, ...options });
  stopWorker = worker.stop;
  return worker;
};

async function call(email: string, method: "GET" | "POST", path: string) {
  const session = await app.inject({
    method: "POST",
    url: "/api/v1/auth/session",
    payload: { email },
  });
  return app.inject({
    method,
    url: `/api/v1/projects/proj-alpha${path}`,
    headers: { authorization: `Bearer ${session.json().token}` },
  });
}

const addEvent = (id: string, topic: string) =>
  db.query(
    `INSERT INTO outbox_events (id, event_id, workspace_id, project_id, topic)
     VALUES ($1, $1, 'ws-1', 'proj-alpha', $2)`,
    [id, topic],
  );
const readEvent = async (id: string) =>
  (
    await db.query<{ status: string; attempts: number; last_error: string | null; wait: number }>(
      `SELECT status, attempts, last_error,
              extract(epoch FROM next_attempt_at - now())::float / 60 AS wait
       FROM outbox_events WHERE id = $1`,
      [id],
    )
  ).rows[0];
const endWaits = () =>
  db.exec(`UPDATE outbox_events SET next_attempt_at = now();
           UPDATE scheduling_deliveries SET next_attempt_at = now()`);
const fail = async () => {
  throw new Error("Transport is down");
};

describe("the outbox of the worker", () => {
  it("acknowledges what KYRON records, and reports a topic without a rule", async () => {
    const created = await call("lead@example.com", "POST", "/features");
    expect(created.statusCode).toBe(400);
    await addEvent("known", "task.updated");
    await addEvent("unknown", "constructor");
    const worker = start();
    await vi.waitFor(async () => expect((await readEvent("known"))?.status).toBe("delivered"));
    await vi.waitFor(async () => expect((await readEvent("unknown"))?.status).toBe("failed"));
    expect(vi.mocked(console.error).mock.calls.join()).toContain("unknown");
    expect((await worker.readHealth()).queues).toEqual([
      { queue: "outbox", waiting: 0, lagSeconds: 0, failed: 1 },
    ]);
  });

  it("waits longer after each failure, then leaves the event for a manager to replay", async () => {
    await addEvent("out-1", "task.updated");
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 7; attempt += 1) {
      expect(await deliverPendingOutbox(db, fail)).toEqual({ delivered: 0, failed: 1 });
      const event = await readEvent("out-1");
      expect(event).toMatchObject({ status: "pending", attempts: attempt });
      waits.push(event?.wait ?? 0);
      await endWaits();
    }
    for (const [index, wait] of waits.entries()) {
      expect(wait).toBeGreaterThan(2 ** index - 0.1);
      expect(wait).toBeLessThanOrEqual(2 ** index * 1.2);
    }
    await deliverPendingOutbox(db, fail);
    expect(await readEvent("out-1")).toMatchObject({ status: "failed", attempts: 8 });
    await endWaits();
    expect(await deliverPendingOutbox(db, async () => {})).toEqual({ delivered: 0, failed: 0 });

    for (const email of ["dev@example.com", "other@example.com"]) {
      expect((await call(email, "GET", "/outbox/failed")).statusCode).toBe(403);
      expect((await call(email, "POST", "/outbox/out-1/replay")).statusCode).toBe(403);
    }
    const list = await call("lead@example.com", "GET", "/outbox/failed");
    expect(list.json().events).toMatchObject([
      { id: "out-1", topic: "task.updated", attempts: 8, lastError: "Transport is down" },
    ]);
    expect((await call("lead@example.com", "POST", "/outbox/out-1/replay")).statusCode).toBe(200);
    expect((await call("lead@example.com", "POST", "/outbox/out-1/replay")).statusCode).toBe(404);
    expect(await deliverPendingOutbox(db, async () => {})).toEqual({ delivered: 1, failed: 0 });
  });

  it("takes over from a worker that stopped, whose late answer then changes nothing", async () => {
    await addEvent("out-1", "task.updated");
    let isTakenOver = false;
    const slow = await deliverPendingOutbox(db, async () => {
      await db.exec("UPDATE outbox_events SET claimed_at = now() - interval '2 minutes'");
      isTakenOver = (await deliverPendingOutbox(db, async () => {})).delivered === 1;
      throw new Error("Too slow");
    });
    expect(isTakenOver).toBe(true);
    expect(slow).toEqual({ delivered: 0, failed: 0 });
    expect(await readEvent("out-1")).toMatchObject({ status: "delivered", attempts: 2 });

    await addEvent("out-2", "task.updated");
    await db.exec(`UPDATE outbox_events SET status = 'processing', attempts = 8,
                   claimed_at = now() - interval '2 minutes' WHERE id = 'out-2'`);
    await deliverPendingOutbox(db, async () => {});
    expect(await readEvent("out-2")).toMatchObject({ status: "failed", attempts: 8 });
  });
});

describe("the cards of the worker", () => {
  const sent: string[] = [];
  const works: CardDeliveryTransport = {
    async sendCard({ deliveryId }) {
      sent.push(deliveryId);
      return { externalMessageId: "m-1" };
    },
  };
  const broken: CardDeliveryTransport = { sendCard: fail };
  const readCard = async () =>
    (
      await db.query<{ status: string; attempts: number; last_error: string | null }>(
        "SELECT status, attempts, last_error FROM scheduling_deliveries",
      )
    ).rows[0];

  async function propose() {
    sent.length = 0;
    const request = await createSchedulingRequest(db, "user-lead", "proj-alpha", {
      title: "Security review",
      slotStart: "2099-12-22T14:00:00.000Z",
      slotEnd: "2099-12-22T15:00:00.000Z",
      participantIds: ["user-dev"],
      expiresAt: "2099-12-21T00:00:00.000Z",
    });
    await enqueueSchedulingDeliveries(db, "user-lead", "proj-alpha", request.id, ["discord_card"]);
    return request.id;
  }

  it("sends a card again only when it is due and somebody can still answer it", async () => {
    await propose();
    // The API is about to send it.
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
    await deliverPendingSchedulingCards(db, "user-lead", "proj-alpha", broken);
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
    await endWaits();
    await db.exec("UPDATE scheduling_requests SET status = 'declined'");
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
    await db.exec("UPDATE scheduling_requests SET status = 'pending'");
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 1, failed: 0 });
    await endWaits();
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(await readCard()).toEqual({ status: "delivered", attempts: 2, last_error: null });
  });

  it("never sends a card twice when a person asks for it at the same moment", async () => {
    await propose();
    await endWaits();
    let byHand: unknown;
    await deliverDueSchedulingCard(db, {
      async sendCard(card) {
        byHand = await deliverPendingSchedulingCards(db, "user-lead", "proj-alpha", works);
        return works.sendCard(card);
      },
    });
    expect(byHand).toMatchObject({ delivered: 0, failed: 0 });
    expect(sent).toHaveLength(1);
  });

  it("takes one card at a time, so a slow one leaves the others to the next worker", async () => {
    await propose();
    await propose();
    await endWaits();
    let meanwhile: unknown;
    const slow: CardDeliveryTransport = {
      async sendCard(card) {
        meanwhile = await deliverDueSchedulingCard(db, works);
        return works.sendCard(card);
      },
    };
    expect(await deliverDueSchedulingCard(db, slow)).toEqual({ delivered: 1, failed: 0 });
    expect(meanwhile).toEqual({ delivered: 1, failed: 0 });
    expect(new Set(sent).size).toBe(2);
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
  });

  it("takes over soon from a worker that died, however many attempts there were", async () => {
    await propose();
    await endWaits();
    await db.exec("UPDATE scheduling_deliveries SET attempts = 3");
    // This worker dies before it can say how the card went.
    await db.query("SELECT * FROM kyron_claim_due_card(120)");
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
    // Discord recognizes a repeated card for a few minutes only.
    await db.exec(`UPDATE scheduling_deliveries
                   SET claimed_until = claimed_until - interval '120 seconds'`);
    expect(await deliverDueSchedulingCard(db, broken)).toEqual({ delivered: 0, failed: 1 });
    const { rows } = await db.query<{ wait: number }>(
      `SELECT extract(epoch FROM next_attempt_at - now())::float / 60 AS wait
       FROM scheduling_deliveries`,
    );
    expect(rows[0]?.wait).toBeGreaterThan(15.9);
  });

  it("stops after the last attempt until the organizer sends the card again", async () => {
    await propose();
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      await endWaits();
      expect(await deliverDueSchedulingCard(db, broken)).toEqual({ delivered: 0, failed: 1 });
    }
    await endWaits();
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 0 });
    expect(await readCard()).toMatchObject({ attempts: 8, last_error: "Transport is down" });
    await deliverPendingSchedulingCards(db, "user-lead", "proj-alpha", broken);
    expect(await readCard()).toMatchObject({ attempts: 1 });
    await endWaits();
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 1, failed: 0 });
  });

  it("does not read a card for somebody who left the project", async () => {
    await propose();
    await endWaits();
    await db.exec("UPDATE project_memberships SET revoked_at = now() WHERE id = 'mem-2'");
    expect(await deliverDueSchedulingCard(db, works)).toEqual({ delivered: 0, failed: 1 });
    expect(sent).toEqual([]);
    expect(await readCard()).toMatchObject({ last_error: "The recipient left the project" });
  });

  it("sends through Discord without the connection of the bot", async () => {
    vi.spyOn(REST.prototype, "get").mockResolvedValueOnce({
      id: "9",
      username: "KYRON",
      bot: true,
    });
    const post = vi
      .spyOn(REST.prototype, "post")
      .mockImplementation(async (route) =>
        route === "/users/@me/channels"
          ? { id: "7", type: 1, recipients: [{ id: "100000000000000002", username: "u" }] }
          : { id: "8", channel_id: "7", content: "", author: { id: "9", username: "KYRON" } },
      );
    await propose();
    await endWaits();
    await deliverDueSchedulingCard(db, createCardSender(db, "token"));
    expect(await readCard()).toEqual({ status: "delivered", attempts: 1, last_error: null });
    expect(post.mock.calls.map(([route]) => route)).toEqual([
      "/users/@me/channels",
      "/channels/7/messages",
    ]);
  });
});

describe("the GitHub refresh of the worker", () => {
  const bind = (id: string, projectId: string) =>
    db.query(
      `INSERT INTO github_repo_bindings
         (id, workspace_id, project_id, installation_id, repository_id, full_name)
       VALUES ($1, 'ws-1', $2, 'inst-1', $1, 'Slow-Inc/' || $1)`,
      [id, projectId],
    );

  it("refreshes each repository once per interval, and one failure stops no other", async () => {
    await bind("repo-a", "proj-alpha");
    await bind("repo-b", "proj-beta");
    await bind("repo-c", "proj-alpha");
    const read: string[] = [];
    const source: GitHubSyncSource = {
      async fetchPage({ repositoryId }, kind) {
        if (kind === "pr") read.push(repositoryId);
        if (repositoryId === "repo-a") throw new Error("Gone");
        return { items: [], nextPage: null };
      },
    };
    const worker = start({ github: { source, intervalSeconds: 600 } });
    await vi.waitFor(() => expect([...read].sort()).toEqual(["repo-a", "repo-b", "repo-c"]));
    await vi.waitFor(async () =>
      expect((await worker.readHealth()).queues[1]).toEqual({
        queue: "github",
        waiting: 0,
        lagSeconds: 0,
        failed: 1,
      }),
    );
    expect(await syncDueRepository(db, source, 600)).toBeNull();
    await db.exec("UPDATE github_repo_bindings SET next_sync_at = now() - interval '1 minute'");
    await vi.waitFor(() => expect(read).toHaveLength(6));
  });

  it("leaves a project without a manager and a removed repository alone", async () => {
    await bind("repo-a", "proj-alpha");
    await bind("repo-b", "proj-beta");
    await db.exec(`UPDATE project_memberships SET revoked_at = now() WHERE id = 'mem-1';
                   UPDATE github_repo_bindings SET status = 'revoked' WHERE id = 'repo-b'`);
    const fetchPage = vi.fn();
    expect(await syncDueRepository(db, { fetchPage }, 600)).toBeNull();
    expect(fetchPage).not.toHaveBeenCalled();
    // Otherwise the health page would say that the worker does not keep up.
    const status = await readQueueStatus(db);
    expect(status.find(({ queue }) => queue === "github")).toMatchObject({ waiting: 0 });
  });
});

describe("the worker as a process", () => {
  it("says which queue fails, and recovers", async () => {
    const query = db.query.bind(db);
    let isDown = true;
    vi.spyOn(db, "query").mockImplementation(async (sql, ...rest) => {
      if (isDown && sql.includes("kyron_claim_pending_outbox")) throw new Error("secret detail");
      return query(sql, ...rest);
    });
    const worker = start();
    await vi.waitFor(async () =>
      expect(await worker.readHealth()).toMatchObject({ status: "failing", failing: ["outbox"] }),
    );
    expect(vi.mocked(console.error).mock.calls.join()).not.toContain("secret detail");
    isDown = false;
    await vi.waitFor(async () => expect((await worker.readHealth()).status).toBe("ok"));
  });

  it("finishes the job in hand before it stops, and takes no more", async () => {
    await db.exec(`
      INSERT INTO github_repo_bindings
        (id, workspace_id, project_id, installation_id, repository_id, full_name)
      VALUES ('b-1', 'ws-1', 'proj-alpha', 'i', 'repo-a', 'o/a'),
             ('b-2', 'ws-1', 'proj-alpha', 'i', 'repo-b', 'o/b')`);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = new Set<string>();
    const source: GitHubSyncSource = {
      async fetchPage({ repositoryId }) {
        read.add(repositoryId);
        await gate;
        return { items: [], nextPage: null };
      },
    };
    const worker = start({ github: { source, intervalSeconds: 600 } });
    await vi.waitFor(() => expect(read.size).toBe(1));
    let isStopped = false;
    const stopped = worker.stop().then(() => {
      isStopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isStopped).toBe(false);
    release();
    await stopped;
    expect(read.size).toBe(1);
    const cursors = await db.query("SELECT 1 FROM github_sync_cursors WHERE status = 'fresh'");
    expect(cursors.rows).toHaveLength(3);
  });

  it("can take its migration back", async () => {
    await rollbackMigrations(db);
    expect(await applyMigrations(db)).toContain("0024_background_jobs");
  });
});
