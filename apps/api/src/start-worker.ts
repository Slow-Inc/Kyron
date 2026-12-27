import { once } from "node:events";
import { ConfigError, parseWorkerConfig } from "@kyron/config";
import { createPostgresPoolExecutor } from "@kyron/database";
import { connectGitHub } from "./github-app.ts";
import { createCardSender, createHealthServer, startWorker } from "./worker.ts";

async function main() {
  const config = parseWorkerConfig(process.env);
  const github = connectGitHub(config, "Worker");
  const db = createPostgresPoolExecutor(config.DATABASE_URL);

  // Before the first job, so a worker without its address takes none.
  const server = createHealthServer(() => worker.readHealth());
  server.listen(config.WORKER_PORT, config.WORKER_HOST);
  try {
    await once(server, "listening");
  } catch {
    console.error("kyron-worker cannot use the address of WORKER_HOST and WORKER_PORT.");
    process.exit(1);
  }

  const worker = startWorker({
    db,
    cards: config.DISCORD_BOT_TOKEN ? createCardSender(db, config.DISCORD_BOT_TOKEN) : undefined,
    github: github && {
      source: github.syncSource,
      intervalSeconds: config.GITHUB_SYNC_INTERVAL_MINUTES * 60,
    },
  });

  if (!config.DISCORD_BOT_TOKEN) console.log("Discord is not set up, so no cards are sent again.");
  if (!github) console.log("GitHub App is not set up, so repositories are not refreshed.");

  const shutdown = async () => {
    server.close();
    await worker.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.log(`kyron-worker health at http://${config.WORKER_HOST}:${config.WORKER_PORT}/health`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : "kyron-worker failed to start.");
  process.exit(1);
});
