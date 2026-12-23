import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "./migrate.ts";
import { requiresRemoteSsl } from "./pg-pool.ts";

describe("Supabase PostgreSQL pool & idempotent migrations", () => {
  it("enables SSL for remote Supabase hosts and disables it for localhost", () => {
    expect(
      requiresRemoteSsl(
        "postgresql://postgres.ref:pw@aws-1-eu-west-1.pooler.supabase.com:5432/postgres",
      ),
    ).toBe(true);
    expect(requiresRemoteSsl("postgresql://kyron:kyron@127.0.0.1:5432/kyron")).toBe(false);
    expect(requiresRemoteSsl("postgresql://kyron:kyron@localhost:5432/kyron")).toBe(false);
    expect(
      requiresRemoteSsl("postgresql://user:pw@db.example.com:5432/postgres?sslmode=disable"),
    ).toBe(false);
  });

  it("tracks applied migrations in kyron_schema_migrations so repeated runs are idempotent", async () => {
    const db = new PGlite();
    try {
      const firstRun = await applyMigrations(db);
      expect(firstRun.length).toBe(18);
      const secondRun = await applyMigrations(db);
      expect(secondRun).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
