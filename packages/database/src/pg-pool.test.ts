import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "./migrate.ts";
import { requiresRemoteSsl, resolveSslConfig } from "./pg-pool.ts";

describe("Supabase PostgreSQL pool & idempotent migrations", () => {
  it("enables verified TLS by default for remote Supabase hosts and honors localhost/opt-out modes", () => {
    const supaUrl =
      "postgresql://postgres.ref:pw@aws-1-eu-west-1.pooler.supabase.com:5432/postgres";
    expect(requiresRemoteSsl(supaUrl)).toBe(true);
    expect(resolveSslConfig(supaUrl)).toEqual({ rejectUnauthorized: true });
    expect(resolveSslConfig(`${supaUrl}?sslmode=no-verify`)).toEqual({
      rejectUnauthorized: false,
    });
    expect(requiresRemoteSsl("postgresql://kyron:kyron@127.0.0.1:5432/kyron")).toBe(false);
    expect(requiresRemoteSsl("postgresql://kyron:kyron@[::1]:5432/kyron")).toBe(false);
    expect(resolveSslConfig("postgresql://kyron:kyron@localhost:5432/kyron")).toBeUndefined();
    expect(
      requiresRemoteSsl("postgresql://user:pw@db.example.com:5432/postgres?sslmode=disable"),
    ).toBe(false);
  });

  it("tracks applied migrations in kyron_schema_migrations and cleanly upgrades pre-existing schemas", async () => {
    const db = new PGlite();
    try {
      const firstRun = await applyMigrations(db);
      expect(firstRun.length).toBe(20);
      const secondRun = await applyMigrations(db);
      expect(secondRun).toEqual([]);

      // Simulate a pre-PR database that already has tables from 0001-0018 but no tracking table.
      await db.exec("DROP TABLE kyron_schema_migrations");
      const upgradeRun = await applyMigrations(db);
      expect(upgradeRun).toEqual(["0019_supabase_role_grant", "0020_decision_approval"]);
      expect(await applyMigrations(db)).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
