import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { AuditAction, AuditEntityType } from "@kyron/contracts";
import {
  type CardDeliveryTransport,
  type ClaimedOutboxEvent,
  deliverDueSchedulingCard,
  deliverPendingOutbox,
  FinalDeliveryError,
  type GitHubSyncSource,
  type QueueStatus,
  readQueueStatus,
  type SqlExecutor,
  syncDueRepository,
} from "@kyron/database";
import { Client, type ClientUser } from "discord.js";
import { createSchedulingCardTransport } from "./discord-bot.ts";

/**
 * What happens to each kind of change. The web app and the bot read the records themselves, so
 * today nobody has to be told. A new kind does not compile until it has a rule here.
 */
const OUTBOX_RULES: Record<`${AuditEntityType}.${AuditAction}`, "acknowledge"> = {
  "feature.created": "acknowledge",
  "feature.updated": "acknowledge",
  "feature.deleted": "acknowledge",
  "task.created": "acknowledge",
  "task.updated": "acknowledge",
  "task.deleted": "acknowledge",
  "api_plan.created": "acknowledge",
  "api_plan.updated": "acknowledge",
  "api_plan.deleted": "acknowledge",
};

async function handleOutboxEvent({ id, topic }: ClaimedOutboxEvent): Promise<void> {
  if (Object.hasOwn(OUTBOX_RULES, topic)) return;
  console.error(`Worker outbox: no rule for the topic ${topic} of ${id}`);
  throw new FinalDeliveryError("This version of KYRON has no rule for the topic");
}

/** Sends cards without a connection for events, which stays with the bot of the API. */
export function createCardSender(db: SqlExecutor, token: string): CardDeliveryTransport {
  const client: Client = new Client({ intents: [] });
  client.rest.setToken(token);
  const cards = createSchedulingCardTransport(db, client);
  return {
    async sendCard(card) {
      // discord.js needs to know its own account to open direct messages.
      if (card.channel === "discord_card" && !client.user) {
        const self = await client.users.fetch("@me").catch(() => {
          throw new Error("The bot could not sign in to Discord");
        });
        client.user = self as ClientUser;
      }
      return cards.sendCard(card);
    },
  };
}

export interface WorkerOptions {
  db: SqlExecutor;
  /** Without it, only a person can send a card again. */
  cards?: CardDeliveryTransport;
  /** Without it, repositories are only read when somebody asks for it. */
  github?: { source: GitHubSyncSource; intervalSeconds: number };
  /** How long an empty queue rests. */
  pauseMs?: number;
}

export interface WorkerHealth {
  status: "ok" | "failing";
  /**
   * The queues that could not be worked through, and "database" when they cannot be counted. A job
   * that fails is counted in its queue instead, because the others may still work.
   */
  failing: string[];
  queues: QueueStatus[];
}

/** Works through each queue on its own, so a slow one does not hold up the others. */
export function startWorker({ db, cards, github, pauseMs = 5_000 }: WorkerOptions) {
  const stopping = new AbortController();
  const failing = new Set<string>();

  /** `pass` tells whether it found work, in which case there may be more. */
  const work = async (queue: string, pass: () => Promise<boolean>) => {
    while (!stopping.signal.aborted) {
      let foundWork = false;
      try {
        foundWork = await pass();
        failing.delete(queue);
      } catch (error) {
        // The message could hold data of a project.
        console.error(`Worker ${queue} failed: ${error instanceof Error ? error.name : "unknown"}`);
        failing.add(queue);
      }
      if (!foundWork) await sleep(pauseMs, null, { signal: stopping.signal }).catch(() => {});
    }
  };

  const queues = [
    work("outbox", async () => {
      const { delivered, failed } = await deliverPendingOutbox(db, handleOutboxEvent);
      return delivered + failed > 0;
    }),
  ];
  if (cards) {
    queues.push(
      work("cards", async () => {
        const { delivered, failed } = await deliverDueSchedulingCard(db, cards);
        return delivered + failed > 0;
      }),
    );
  }
  if (github) {
    queues.push(
      work("github", async () => {
        const result = await syncDueRepository(db, github.source, github.intervalSeconds);
        return result !== null;
      }),
    );
  }

  return {
    async readHealth(): Promise<WorkerHealth> {
      const isOff: Record<string, boolean> = { cards: !cards, github: !github };
      const known = await readQueueStatus(db).catch(() => null);
      if (!known) return { status: "failing", failing: [...failing, "database"], queues: [] };
      return {
        status: failing.size > 0 ? "failing" : "ok",
        failing: [...failing],
        queues: known.filter(({ queue }) => !isOff[queue]),
      };
    },
    /**
     * Takes no more work and waits for the job in hand. A sync of a large repository can take
     * longer, and the next worker goes on from its last page.
     */
    async stop(withinMs = 20_000): Promise<void> {
      stopping.abort();
      await Promise.race([Promise.all(queues), sleep(withinMs, null, { ref: false })]);
    },
  };
}

/** `/health` answers 200 while the worker gets through its queues, and 503 otherwise. */
export function createHealthServer(readHealth: () => Promise<WorkerHealth>) {
  return createServer(async (request, response) => {
    if (request.url !== "/health") return response.writeHead(404).end();
    const health = await readHealth();
    response.writeHead(health.status === "ok" ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify(health));
  });
}
