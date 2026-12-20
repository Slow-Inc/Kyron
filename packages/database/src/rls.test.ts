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
});
