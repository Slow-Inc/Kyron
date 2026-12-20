import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface SqlExecutor {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction?<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

const MIGRATIONS = [
  "0001_init_rls",
  "0002_work_items",
  "0003_api_plans",
  "0004_audit_outbox",
  "0005_github_bindings",
  "0006_github_activity",
  "0007_github_webhooks",
  "0008_readiness_evidence",
  "0009_documents",
  "0010_decisions",
  "0011_document_passages",
  "0012_calendar_connections",
  "0013_scheduling_requests",
  "0014_scheduling_deliveries",
  "0015_task_weights",
  "0016_team_admin_rls",
  "0017_meetings_consent",
  "0018_meeting_transcripts_minutes",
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
  if (executor.transaction) {
    return executor.transaction(async (tx) => {
      await tx.exec("SET LOCAL ROLE kyron_app");
      await tx.query("SELECT set_config('app.current_user_id', $1, true)", [userId ?? ""]);
      return run(tx);
    });
  }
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
