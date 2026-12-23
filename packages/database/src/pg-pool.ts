import { Pool, type PoolConfig } from "pg";
import type { SqlConnection, SqlExecutor } from "./migrate.ts";

export interface ManagedSqlExecutor extends SqlExecutor {
  close(): Promise<void>;
}

/**
 * Determines whether a PostgreSQL connection string targets a remote host
 * (such as Supabase Pooler / managed Postgres) that requires TLS/SSL.
 */
export function requiresRemoteSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
    if (sslMode === "disable") return false;
    if (sslMode === "require" || sslMode === "verify-full" || sslMode === "verify-ca") return true;
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
  } catch {
    return false;
  }
}

/**
 * Creates a `pg.Pool`-backed `SqlExecutor` implementing `connect()` so
 * `withUserContext` pins a single connection for `BEGIN -> SET LOCAL ROLE kyron_app -> set_config -> COMMIT/ROLLBACK`.
 */
export function createPostgresPoolExecutor(
  connectionString: string,
  overrides: Partial<PoolConfig> = {},
): ManagedSqlExecutor {
  const useSsl = requiresRemoteSsl(connectionString);
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    ...overrides,
  });

  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await pool.query(sql, params);
      return { rows: res.rows as T[] };
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async connect(): Promise<SqlConnection> {
      const client = await pool.connect();
      return {
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          const res = await client.query(sql, params);
          return { rows: res.rows as T[] };
        },
        async exec(sql: string) {
          await client.query(sql);
        },
        release() {
          client.release();
        },
      };
    },
    async close() {
      await pool.end();
    },
  };
}
