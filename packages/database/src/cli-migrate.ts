import { applyMigrations } from "./migrate.ts";
import { createPostgresPoolExecutor } from "./pg-pool.ts";

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("DATABASE_URL is required to run database migrations.");
    process.exit(1);
  }

  const executor = createPostgresPoolExecutor(databaseUrl);
  try {
    const applied = await applyMigrations(executor);
    if (applied.length === 0) {
      console.log("All KYRON migrations are already up to date.");
    } else {
      console.log(`Applied ${applied.length} migration(s): ${applied.join(", ")}`);
    }
  } finally {
    await executor.close();
  }
}

main().catch((error: unknown) => {
  console.error("Migration failed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
