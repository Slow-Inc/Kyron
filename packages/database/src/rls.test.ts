import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { applyMigrations, rollbackMigrations, withUserContext } from "./migrate.ts";

async function seedTwoProjects(db: PGlite) {
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES
      ('ws-1', 'slow-inc', 'Slow Inc'),
      ('ws-2', 'other-org', 'Other Org');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-mina', 'mina@example.com', 'Mina'),
      ('user-arun', 'arun@example.com', 'Arun');

    INSERT INTO user_identities (id, user_id, provider, external_id) VALUES
      ('id-1', 'user-mina', 'discord', 'discord-mina-001'),
      ('id-2', 'user-mina', 'github', 'gh-mina-001'),
      ('id-3', 'user-arun', 'teams', 'entra-arun-002');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Project Alpha', 'Discord + GitHub team'),
      ('proj-beta', 'ws-1', 'beta', 'Project Beta', 'Teams + Outlook team');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-mina', 'owner'),
      ('mem-2', 'ws-1', 'proj-beta', 'user-arun', 'member');

    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', ARRAY['chat_qa'], 'connected', '{"guildId":"g1"}'),
      ('int-2', 'ws-1', 'proj-alpha', 'github', ARRAY['repo_sync'], 'connected', '{"repo":"Slow-Inc/Alpha"}'),
      ('int-3', 'ws-1', 'proj-beta', 'teams', ARRAY['chat_qa', 'meeting_capture'], 'connected', '{"tenantId":"t2"}'),
      ('int-4', 'ws-1', 'proj-beta', 'outlook', ARRAY['calendar_scheduling'], 'connected', '{}');
  `);
}

async function assertTwoProjectIsolation(db: PGlite) {
  const minaProjects = await withUserContext(db, "user-mina", (tx) =>
    tx.query<{ id: string }>("SELECT id FROM projects ORDER BY id"),
  );
  expect(minaProjects.rows.map((row) => row.id)).toEqual(["proj-alpha"]);

  const minaIntegrations = await withUserContext(db, "user-mina", (tx) =>
    tx.query<{ provider: string }>("SELECT provider FROM integrations ORDER BY provider"),
  );
  expect(minaIntegrations.rows.map((row) => row.provider)).toEqual(["discord", "github"]);

  const minaIdentities = await withUserContext(db, "user-mina", (tx) =>
    tx.query<{ provider: string }>("SELECT provider FROM user_identities ORDER BY provider"),
  );
  expect(minaIdentities.rows.map((row) => row.provider)).toEqual(["discord", "github"]);

  const arunProjects = await withUserContext(db, "user-arun", (tx) =>
    tx.query<{ id: string }>("SELECT id FROM projects ORDER BY id"),
  );
  expect(arunProjects.rows.map((row) => row.id)).toEqual(["proj-beta"]);

  const arunIntegrations = await withUserContext(db, "user-arun", (tx) =>
    tx.query<{ provider: string }>("SELECT provider FROM integrations ORDER BY provider"),
  );
  expect(arunIntegrations.rows.map((row) => row.provider)).toEqual(["outlook", "teams"]);

  const anonProjects = await withUserContext(db, null, (tx) =>
    tx.query<{ id: string }>("SELECT id FROM projects"),
  );
  expect(anonProjects.rows).toEqual([]);

  // Cross-project write by Mina into Project Beta must fail under RLS.
  await expect(
    withUserContext(db, "user-mina", (tx) =>
      tx.query(
        `INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status)
         VALUES ('int-forged', 'ws-1', 'proj-beta', 'slack', ARRAY['chat_qa'], 'connected')`,
      ),
    ),
  ).rejects.toThrow(/row-level security/i);

  // Non-manager member Arun cannot mutate integrations even in own project.
  await expect(
    withUserContext(db, "user-arun", (tx) =>
      tx.query(
        `INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status)
         VALUES ('int-unauth', 'ws-1', 'proj-beta', 'slack', ARRAY['chat_qa'], 'connected')`,
      ),
    ),
  ).rejects.toThrow(/row-level security/i);

  // Project manager Mina can add a new provider integration to Project Alpha.
  await withUserContext(db, "user-mina", (tx) =>
    tx.query(
      `INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status)
       VALUES ('int-gcal', 'ws-1', 'proj-alpha', 'google_calendar', ARRAY['calendar_scheduling'], 'connected')`,
    ),
  );
}

describe("@kyron/database PostgreSQL RLS & migrations (#26)", () => {
  it("isolates two projects under RLS, enforces scope-safe FKs, and blocks revoked members", async () => {
    const db = new PGlite();
    try {
      await applyMigrations(db);
      await seedTwoProjects(db);
      await assertTwoProjectIsolation(db);

      // Scope-safe FK rejects mismatched workspace_id for a project.
      await expect(
        db.exec(`
          INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status)
          VALUES ('int-bad-ws', 'ws-2', 'proj-alpha', 'slack', ARRAY['chat_qa'], 'connected')
        `),
      ).rejects.toThrow(/foreign key/i);

      // Revoking Mina's membership immediately removes access under RLS.
      await db.exec(
        "UPDATE project_memberships SET revoked_at = now() WHERE project_id = 'proj-alpha' AND user_id = 'user-mina'",
      );
      const afterRevoke = await withUserContext(db, "user-mina", (tx) =>
        tx.query<{ id: string }>("SELECT id FROM projects"),
      );
      expect(afterRevoke.rows).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("rolls back and restores migrations cleanly and repeats cross-project denial", async () => {
    const db = new PGlite();
    try {
      await applyMigrations(db);
      await seedTwoProjects(db);

      await rollbackMigrations(db);
      const tablesAfterRollback = await db.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      );
      expect(tablesAfterRollback.rows).toEqual([]);

      await applyMigrations(db);
      await seedTwoProjects(db);
      await assertTwoProjectIsolation(db);
    } finally {
      await db.close();
    }
  });

  it("pins a single checked-out connection in withUserContext and releases it on commit and rollback", async () => {
    const db = new PGlite();
    try {
      await applyMigrations(db);
      await seedTwoProjects(db);

      let connectCalls = 0;
      let releaseCalls = 0;
      let poolDirectCalls = 0;

      const pooled = {
        async exec(sql: string) {
          poolDirectCalls += 1;
          return db.exec(sql);
        },
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          poolDirectCalls += 1;
          return db.query<T>(sql, params);
        },
        async connect() {
          connectCalls += 1;
          return {
            exec: (sql: string) => db.exec(sql),
            query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
              db.query<T>(sql, params),
            release: () => {
              releaseCalls += 1;
            },
          };
        },
      };

      const rows = await withUserContext(pooled, "user-mina", (tx) =>
        tx.query<{ id: string }>("SELECT id FROM projects"),
      );
      expect(rows.rows.map((r) => r.id)).toEqual(["proj-alpha"]);
      expect(connectCalls).toBe(1);
      expect(releaseCalls).toBe(1);
      expect(poolDirectCalls).toBe(0);

      await expect(
        withUserContext(pooled, "user-mina", async (tx) => {
          await tx.query(
            `INSERT INTO user_identities (id, user_id, provider, external_id)
             VALUES ('ident-rollback-test', 'user-mina', 'discord', 'disc-rollback')`,
          );
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      const persisted = await db.query<{ id: string }>(
        `SELECT id FROM user_identities WHERE id = 'ident-rollback-test'`,
      );
      expect(persisted.rows).toHaveLength(0);
      expect(connectCalls).toBe(2);
      expect(releaseCalls).toBe(2);
      expect(poolDirectCalls).toBe(0);

      // Concurrent calls on a single-connection executor (PGlite without connect()) must serialize
      // so neither transaction overwrites the other's app.current_user_id.
      const [minaProjects, arunProjects] = await Promise.all([
        withUserContext(db, "user-mina", async (tx) => {
          await new Promise((resolve) => setTimeout(resolve, 25));
          const res = await tx.query<{ id: string }>("SELECT id FROM projects");
          return res.rows.map((r) => r.id);
        }),
        withUserContext(db, "user-arun", async (tx) => {
          const res = await tx.query<{ id: string }>("SELECT id FROM projects");
          return res.rows.map((r) => r.id);
        }),
      ]);
      expect(minaProjects).toEqual(["proj-alpha"]);
      expect(arunProjects).toEqual(["proj-beta"]);
    } finally {
      await db.close();
    }
  });

  it("gives the public Supabase roles no access to KYRON tables or functions", async () => {
    const db = new PGlite();
    try {
      // Like a Supabase project: a runner without superuser rights, default grants to the API roles,
      // and objects of the platform in the same schema. The runner could revoke on those, because it
      // is a member of the role that owns them.
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role;
        CREATE ROLE platform;
        CREATE ROLE runner CREATEROLE BYPASSRLS IN ROLE platform;
        CREATE TABLE platform_table (id text);
        ALTER TABLE platform_table OWNER TO platform;
        GRANT SELECT ON platform_table TO anon;
        CREATE FUNCTION platform_function() RETURNS int LANGUAGE sql AS 'SELECT 1';
        ALTER FUNCTION platform_function() OWNER TO platform;
        GRANT EXECUTE ON FUNCTION platform_function() TO anon;
        CREATE FOREIGN DATA WRAPPER elsewhere;
        CREATE SERVER elsewhere FOREIGN DATA WRAPPER elsewhere;
        GRANT USAGE ON FOREIGN SERVER elsewhere TO runner;
        ALTER SCHEMA public OWNER TO runner;
        SET ROLE runner;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
        CREATE SEQUENCE existing_sequence;
        CREATE FUNCTION existing_function() RETURNS int LANGUAGE sql AS 'SELECT 1';
        CREATE VIEW existing_view AS SELECT 1 AS id;
        CREATE MATERIALIZED VIEW existing_materialized_view AS SELECT 1 AS id;
        CREATE TABLE existing_partitioned_table (id int) PARTITION BY LIST (id);
        CREATE FOREIGN TABLE existing_foreign_table (id int) SERVER elsewhere;
      `);
      const reachableBy = async (...roles: string[]) => {
        const result = await db.query<{ object: string }>(
          `SELECT DISTINCT object FROM (
             SELECT oid::regclass::text AS object, relacl AS acl
             FROM pg_class WHERE relnamespace = 'public'::regnamespace
             UNION ALL
             SELECT oid::regprocedure::text, proacl
             FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           ) objects, aclexplode(acl) grants
           WHERE grants.grantee::regrole::text = ANY($1)
           ORDER BY object`,
          [roles],
        );
        return result.rows.map((row) => row.object);
      };
      const platform = ["platform_function()", "platform_table"];
      const existing = [
        "existing_foreign_table",
        "existing_function()",
        "existing_materialized_view",
        "existing_partitioned_table",
        "existing_sequence",
        "existing_view",
      ];
      expect(await reachableBy("anon", "authenticated")).toEqual([...existing, ...platform]);

      await applyMigrations(db);
      await db.exec(`
        CREATE TABLE later_table (id text);
        CREATE SEQUENCE later_sequence;
        CREATE FUNCTION later_function() RETURNS int LANGUAGE sql AS 'SELECT 1';
      `);

      expect(await reachableBy("anon", "authenticated")).toEqual(platform);
      expect(await reachableBy("service_role")).toEqual(
        expect.arrayContaining([
          ...existing,
          "projects",
          "later_function()",
          "later_sequence",
          "later_table",
        ]),
      );

      await seedTwoProjects(db);
      await assertTwoProjectIsolation(db);
    } finally {
      await db.close();
    }
  });

  it("gives every SECURITY DEFINER function a fixed search path, and only kyron_app may run it", async () => {
    const db = new PGlite();
    try {
      await applyMigrations(db);
      // Read from the database, so a function that a later migration adds is checked too.
      const functions = await db.query<{
        sig: string;
        pub: boolean;
        app: boolean;
        config: string[] | null;
      }>(`
        SELECT oid::regprocedure::text AS sig,
               has_function_privilege('public', oid, 'EXECUTE') AS pub,
               has_function_privilege('kyron_app', oid, 'EXECUTE') AS app,
               proconfig AS config
        FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND prosecdef
      `);
      expect(functions.rows.length).toBeGreaterThanOrEqual(9);
      for (const { sig, pub, app, config } of functions.rows) {
        expect(config?.join(), `search path of ${sig}`).toMatch(/search_path=/);
        expect({ pub, app }, `privilege check for ${sig}`).toEqual({ pub: false, app: true });
      }
    } finally {
      await db.close();
    }
  });
});
