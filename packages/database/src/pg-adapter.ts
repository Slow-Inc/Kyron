import type { SqlConnection, SqlExecutor } from "./migrate.ts";

/**
 * Minimal structural interface compatible with `pg.PoolClient` (node-postgres).
 */
export interface PgPoolClientLike {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
  release(): void;
}

/**
 * Minimal structural interface compatible with `pg.Pool` (node-postgres).
 */
export interface PgPoolLike {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
  connect(): Promise<PgPoolClientLike>;
}

/**
 * Adapts a real PostgreSQL `pg.Pool` (e.g. connected via `DATABASE_URL`) into
 * KYRON's `SqlExecutor` interface so all RLS-enforced repositories run identically
 * on PGlite (local/CI) and production PostgreSQL servers.
 */
export function createPostgresPoolExecutor(pool: PgPoolLike): SqlExecutor {
  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      return pool.query<T>(sql, params);
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async connect(): Promise<SqlConnection> {
      const client = await pool.connect();
      return {
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          return client.query<T>(sql, params);
        },
        async exec(sql: string) {
          await client.query(sql);
        },
        release() {
          client.release();
        },
      };
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const txExecutor: SqlExecutor = {
          async query<R = Record<string, unknown>>(sql: string, params?: unknown[]) {
            return client.query<R>(sql, params);
          },
          async exec(sql: string) {
            await client.query(sql);
          },
          async transaction<R>(nested: (inner: SqlExecutor) => Promise<R>): Promise<R> {
            return nested(txExecutor);
          },
        };
        const result = await fn(txExecutor);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
