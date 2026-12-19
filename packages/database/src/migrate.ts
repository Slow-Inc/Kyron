import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface SqlExecutor {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

const MIGRATION_UP_PATH = fileURLToPath(
  new URL("../migrations/0001_init_rls.up.sql", import.meta.url),
);
const MIGRATION_DOWN_PATH = fileURLToPath(
  new URL("../migrations/0001_init_rls.down.sql", import.meta.url),
);

export async function applyMigrations(executor: SqlExecutor): Promise<void> {
  const sql = await readFile(MIGRATION_UP_PATH, "utf8");
  await executor.exec(sql);
}

export async function rollbackMigrations(executor: SqlExecutor): Promise<void> {
  const sql = await readFile(MIGRATION_DOWN_PATH, "utf8");
  await executor.exec(sql);
}

export async function withUserContext<T>(
  executor: SqlExecutor,
  userId: string | null,
  run: (tx: SqlExecutor) => Promise<T>,
): Promise<T> {
  await executor.exec("BEGIN");
  try {
    await executor.exec("SET LOCAL ROLE kyron_app");
    await executor.query("SELECT set_config('app.current_user_id', $1, true)", [userId ?? ""]);
    const result = await run(executor);
    await executor.exec("COMMIT");
    return result;
  } catch (error) {
    await executor.exec("ROLLBACK");
    throw error;
  }
}
