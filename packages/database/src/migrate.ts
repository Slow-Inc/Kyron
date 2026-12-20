import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface SqlExecutor {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /**
   * Optional connection checkout for pooled executors (e.g. pg.Pool).
   * When present, withUserContext pins a single connection for the full
   * BEGIN -> SET LOCAL ROLE -> set_config -> run -> COMMIT/ROLLBACK lifecycle.
   */
  connect?(): Promise<SqlConnection>;
}

export interface SqlConnection extends SqlExecutor {
  release(): void;
}

const MIGRATIONS = [
  "0001_init_rls",
  "0002_work_items",
  "0003_api_plans",
  "0004_audit_outbox",
] as const;

function migrationPath(name: string, direction: "up" | "down"): string {
  return fileURLToPath(new URL(`../migrations/${name}.${direction}.sql`, import.meta.url));
}

export async function applyMigrations(executor: SqlExecutor): Promise<void> {
  for (const name of MIGRATIONS) {
    const sql = await readFile(migrationPath(name, "up"), "utf8");
    await executor.exec(sql);
  }
}

export async function rollbackMigrations(executor: SqlExecutor): Promise<void> {
  for (const name of [...MIGRATIONS].reverse()) {
    const sql = await readFile(migrationPath(name, "down"), "utf8");
    await executor.exec(sql);
  }
}

export async function withUserContext<T>(
  executor: SqlExecutor,
  userId: string | null,
  run: (tx: SqlExecutor) => Promise<T>,
): Promise<T> {
  const conn = executor.connect ? await executor.connect() : null;
  const target: SqlExecutor = conn ?? executor;
  let begun = false;
  try {
    await target.exec("BEGIN");
    begun = true;
    await target.exec("SET LOCAL ROLE kyron_app");
    await target.query("SELECT set_config('app.current_user_id', $1, true)", [userId ?? ""]);
    const result = await run(target);
    await target.exec("COMMIT");
    return result;
  } catch (error) {
    if (begun) {
      await target.exec("ROLLBACK");
    }
    throw error;
  } finally {
    conn?.release();
  }
}
