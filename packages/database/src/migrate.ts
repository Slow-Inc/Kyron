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
  "0019_supabase_role_grant",
  "0020_decision_approval",
  "0021_discord_links",
  "0022_supabase_public_roles",
  "0023_booking_account",
  "0024_background_jobs",
  "0025_final_scheduling_cards",
  "0026_unique_lowercase_email",
] as const;

function migrationPath(name: string, direction: "up" | "down"): string {
  return fileURLToPath(new URL(`../migrations/${name}.${direction}.sql`, import.meta.url));
}

const PREEXISTING_SENTINEL_TABLE: Partial<Record<(typeof MIGRATIONS)[number], string>> = {
  "0001_init_rls": "public.workspaces",
  "0002_work_items": "public.tasks",
  "0003_api_plans": "public.api_plans",
  "0004_audit_outbox": "public.audit_events",
  "0005_github_bindings": "public.github_repo_bindings",
  "0006_github_activity": "public.github_activity_items",
  "0007_github_webhooks": "public.github_webhook_deliveries",
  "0008_readiness_evidence": "public.api_readiness_evidence",
  "0009_documents": "public.documents",
  "0010_decisions": "public.decisions",
  "0011_document_passages": "public.document_passages",
  "0012_calendar_connections": "public.calendar_connections",
  "0013_scheduling_requests": "public.scheduling_requests",
  "0014_scheduling_deliveries": "public.scheduling_deliveries",
  "0017_meetings_consent": "public.meetings",
  "0018_meeting_transcripts_minutes": "public.meeting_minutes",
  "0021_discord_links": "public.discord_link_codes",
};

export async function applyMigrations(executor: SqlExecutor): Promise<string[]> {
  await executor.exec(`
    CREATE TABLE IF NOT EXISTS kyron_schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  const existing = await executor.query<{ name: string }>(
    `SELECT name FROM kyron_schema_migrations`,
  );
  const appliedSet = new Set(existing.rows.map((r) => r.name));

  // Backfill pre-existing schemas created before kyron_schema_migrations existed.
  if (appliedSet.size === 0) {
    const hasCore = await executor.query<{ exists: boolean }>(
      `SELECT to_regclass('public.workspaces') IS NOT NULL AS exists`,
    );
    if (hasCore.rows[0]?.exists) {
      for (const name of MIGRATIONS) {
        if (name === "0019_supabase_role_grant") continue;
        const sentinel = PREEXISTING_SENTINEL_TABLE[name];
        let present = false;
        if (sentinel) {
          const res = await executor.query<{ exists: boolean }>(
            `SELECT to_regclass($1) IS NOT NULL AS exists`,
            [sentinel],
          );
          present = Boolean(res.rows[0]?.exists);
        } else if (name === "0015_task_weights") {
          const res = await executor.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'tasks' AND column_name = 'weight'
             ) AS exists`,
          );
          present = Boolean(res.rows[0]?.exists);
        } else if (name === "0016_team_admin_rls") {
          const res = await executor.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM pg_policies
               WHERE schemaname = 'public' AND tablename = 'project_memberships' AND policyname = 'memberships_manager_insert'
             ) AS exists`,
          );
          present = Boolean(res.rows[0]?.exists);
        }
        if (present) {
          await executor.query(
            `INSERT INTO kyron_schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
            [name],
          );
          appliedSet.add(name);
        }
      }
    }
  }

  const newlyApplied: string[] = [];

  for (const name of MIGRATIONS) {
    if (appliedSet.has(name)) continue;
    const sql = await readFile(migrationPath(name, "up"), "utf8");
    await executor.exec(sql);
    await executor.query(
      `INSERT INTO kyron_schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
      [name],
    );
    newlyApplied.push(name);
  }
  return newlyApplied;
}

export async function rollbackMigrations(executor: SqlExecutor): Promise<void> {
  for (const name of [...MIGRATIONS].reverse()) {
    const sql = await readFile(migrationPath(name, "down"), "utf8");
    await executor.exec(sql);
  }
  await executor.exec(`DROP TABLE IF EXISTS kyron_schema_migrations;`);
}

const unpooledLocks = new WeakMap<SqlExecutor, Promise<void>>();

async function runSerialized<T>(executor: SqlExecutor, fn: () => Promise<T>): Promise<T> {
  const prev = unpooledLocks.get(executor) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  unpooledLocks.set(executor, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (unpooledLocks.get(executor) === chained) {
      unpooledLocks.delete(executor);
    }
  }
}

async function runTransaction<T>(
  target: SqlExecutor,
  userId: string | null,
  run: (tx: SqlExecutor) => Promise<T>,
): Promise<T> {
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
      try {
        await target.exec("ROLLBACK");
      } catch {
        // Preserve the original error if rollback fails on a closed/aborted connection.
      }
    }
    throw error;
  }
}

export async function withUserContext<T>(
  executor: SqlExecutor,
  userId: string | null,
  run: (tx: SqlExecutor) => Promise<T>,
): Promise<T> {
  if (executor.connect) {
    const conn = await executor.connect();
    try {
      return await runTransaction(conn, userId, run);
    } finally {
      conn.release();
    }
  }

  return runSerialized(executor, () => runTransaction(executor, userId, run));
}
