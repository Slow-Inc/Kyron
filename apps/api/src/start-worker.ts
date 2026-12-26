import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { ConfigError, parseWorkerConfig } from "@kyron/config";
import { createPostgresPoolExecutor } from "@kyron/database";
import { connectGitHub } from "./github-app.ts";
import { createCardSender, startWorker } from "./worker.ts";

/** A sync of a large repository can take longer. The next worker goes on from its last page. */
const STOP_WITHIN_MS = 20_000;

async function main() {
  const config = parseWorkerConfig(process.env);
  const github = connectGitHub(config);
  const db = createPostgresPoolExecutor(config.DATABASE_URL);
  const worker = startWorker({
    db,
    cards: config.DISCORD_BOT_TOKEN ? createCardSender(db, config.DISCORD_BOT_TOKEN) : undefined,
    github: github && {
      source: github.syncSource,
      intervalSeconds: config.GITHUB_SYNC_INTERVAL_MINUTES * 60,
    },
  });

  const server = createServer(async (request, response) => {
    if (request.url !== "/health") return response.writeHead(404).end();
    const health = await worker.readHealth().catch(() => ({ status: "failing" as const }));
    response.writeHead(health.status === "ok" ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify(health));
  });
  server.once("error", () => {
    console.error("kyron-worker cannot use the address of WORKER_HOST and WORKER_PORT.");
    process.exit(1);
  });
  server.listen(config.WORKER_PORT, config.WORKER_HOST, () => {
    console.log(`kyron-worker health at http://${config.WORKER_HOST}:${config.WORKER_PORT}/health`);
  });
  if (!config.DISCORD_BOT_TOKEN) console.log("Discord is not set up, so no cards are sent again.");
  if (!github) console.log("GitHub App is not set up, so repositories are not refreshed.");

  const shutdown = async () => {
    server.close();
    await Promise.race([worker.stop(), sleep(STOP_WITHIN_MS)]);
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : "kyron-worker failed to start.");
  process.exit(1);
});
