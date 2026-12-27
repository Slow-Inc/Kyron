import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";
import { resolveUserByIdentity } from "./access.ts";
import { applyMigrations, withUserContext } from "./migrate.ts";
import { createPostgresPoolExecutor, requiresRemoteSsl, resolveSslConfig } from "./pg-pool.ts";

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
      expect(firstRun.length).toBe(26);
      const secondRun = await applyMigrations(db);
      expect(secondRun).toEqual([]);

      const decisionPolicies = async () => {
        const result = await db.query<{ policyname: string }>(
          "SELECT policyname FROM pg_policies WHERE tablename = 'decisions' ORDER BY policyname",
        );
        return result.rows.map((row) => row.policyname);
      };

      // Simulate a pre-PR database that already has tables from 0001-0018 but no tracking table.
      for (const name of ["0021_discord_links", "0020_decision_approval"]) {
        const undo = new URL(`../migrations/${name}.down.sql`, import.meta.url);
        await db.exec(await readFile(undo, "utf8"));
      }
      expect(await decisionPolicies()).toContain("decisions_editor_write");
      // The version before 0021 links an account from its ID alone, and must still work.
      await db.exec(
        "INSERT INTO users (id, email, display_name) VALUES ('u', 'u@example.com', 'U')",
      );
      await withUserContext(db, "u", (tx) =>
        tx.query(`INSERT INTO user_identities (id, user_id, provider, external_id)
                  VALUES ('i', 'u', 'discord', 'typed-id')`),
      );
      expect((await resolveUserByIdentity(db, "discord", "typed-id"))?.id).toBe("u");
      await db.exec("DROP TABLE kyron_schema_migrations");
      const upgradeRun = await applyMigrations(db);
      expect(upgradeRun).toEqual([
        "0019_supabase_role_grant",
        "0020_decision_approval",
        "0021_discord_links",
        "0022_supabase_public_roles",
        "0023_booking_account",
        "0024_background_jobs",
        "0025_final_scheduling_cards",
        "0026_unique_lowercase_email",
      ]);
      expect(await decisionPolicies()).toEqual([
        "decisions_insert",
        "decisions_manager_update",
        "decisions_member_select",
      ]);
      expect(await resolveUserByIdentity(db, "discord", "typed-id")).toBeNull();
      expect(await applyMigrations(db)).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe("a connection that the server closes", () => {
  it("is replaced, and does not stop the process", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const message = (type: string, body: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeInt32BE(body.length + 4);
      return Buffer.concat([Buffer.from(type), length, body]);
    };
    const ready = message("Z", Buffer.from("I"));
    const sockets: Socket[] = [];
    // Speaks just enough of the protocol of PostgreSQL to sign in and to answer a query.
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.once("data", () => {
        socket.write(Buffer.concat([message("R", Buffer.alloc(4)), ready]));
        socket.on("data", (query) => {
          if (query[0] === "Q".charCodeAt(0)) {
            socket.write(Buffer.concat([message("C", Buffer.from("SELECT 0\0")), ready]));
          }
        });
      });
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const db = createPostgresPoolExecutor(`postgres://user@127.0.0.1:${port}/db`);
    try {
      await db.query("SELECT");
      sockets[0]?.destroy();
      await vi.waitFor(() => expect(console.error).toHaveBeenCalledOnce());
      await db.query("SELECT");

      // One that is in use, but between two queries.
      const connection = await db.connect?.();
      sockets[1]?.destroy();
      await vi.waitFor(() => expect(console.error).toHaveBeenCalledTimes(2));
      connection?.release();
      await db.query("SELECT");
      expect(sockets).toHaveLength(3);
      // The message can hold the address of the database, so only the name is logged.
      const logged = ["A database connection ended: Error"];
      expect(vi.mocked(console.error).mock.calls).toEqual([logged, logged]);
    } finally {
      await db.close();
      server.close();
      vi.restoreAllMocks();
    }
  });
});
