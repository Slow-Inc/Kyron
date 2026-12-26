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
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && host !== "[::1]";
  } catch {
    return false;
  }
}

export function resolveSslConfig(connectionString: string): PoolConfig["ssl"] | undefined {
  if (!requiresRemoteSsl(connectionString)) return undefined;
  try {
    const sslMode = new URL(connectionString).searchParams.get("sslmode")?.toLowerCase();
    if (sslMode === "no-verify") {
      return { rejectUnauthorized: false };
    }
  } catch {
    // Fall through to secure default.
  }
  if (process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === "false") {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}

/**
 * Creates a `pg.Pool`-backed `SqlExecutor` implementing `connect()` so
 * `withUserContext` pins a single connection for `BEGIN -> SET LOCAL ROLE kyron_app -> set_config -> COMMIT/ROLLBACK`.
 */
export function createPostgresPoolExecutor(
  connectionString: string,
  overrides: Partial<PoolConfig> = {},
): ManagedSqlExecutor {
  const ssl = resolveSslConfig(connectionString);
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(ssl ? { ssl } : {}),
    ...overrides,
  });
  // The server closes connections when it restarts. Without these listeners that would end the
  // process. The pool replaces the connection, and a query that was running fails on its own.
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      console.error(`A database connection ended: ${error.name}`);
    });
  });
  pool.on("error", () => {});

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
