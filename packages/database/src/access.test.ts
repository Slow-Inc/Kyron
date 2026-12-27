import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { findOrCreateUser, openUserAccount } from "./access.ts";
import { applyMigrations, type SqlExecutor } from "./migrate.ts";

it("saves an email without the spaces around it in at most two queries", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    let queries = 0;
    const counted = {
      query: async (sql: string, params?: unknown[]) => {
        queries += 1;
        return db.query(sql, params);
      },
    } as unknown as SqlExecutor;
    const made = await findOrCreateUser(counted, " Pim@Example.com ");
    expect(made.email).toBe("pim@example.com");
    expect(queries).toBe(1);
    queries = 0;
    expect(await findOrCreateUser(counted, "pim@example.com")).toEqual(made);
    expect(queries).toBe(2);
  } finally {
    await db.close();
  }
});

// PGlite has one connection, so the other request is simulated: its row is saved before INSERT runs.
it("uses the account that another request makes at the same moment", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    let hasOtherRequest = false;
    const made = await findOrCreateUser(
      {
        query: async (sql: string, params?: unknown[]) => {
          if (sql.includes("INSERT INTO users")) {
            hasOtherRequest = true;
            await db.exec(`INSERT INTO users (id, email, display_name)
            VALUES ('user-first', 'later@example.com', 'First')`);
          }
          return db.query(sql, params);
        },
      } as unknown as SqlExecutor,
      "later@example.com",
    );
    expect(hasOtherRequest).toBe(true);
    expect(made).toMatchObject({ id: "user-first", displayName: "First" });
    const { rows } = await db.query(
      "SELECT id FROM users WHERE lower(email) = 'later@example.com'",
    );
    expect(rows).toEqual([{ id: "user-first" }]);
  } finally {
    await db.close();
  }
});

it("refuses a second account differing only in capital letters and migrates existing duplicates cleanly", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await db.exec(
      `INSERT INTO users (id, email, display_name) VALUES ('u-1', 'Pim@Example.com', 'Pim')`,
    );
    await expect(
      db.exec(
        `INSERT INTO users (id, email, display_name) VALUES ('u-2', 'pim@example.com', 'Dup')`,
      ),
    ).rejects.toThrow(/unique|duplicate/i);

    // Simulate a database upgraded from before 0026 where case-duplicate emails already existed.
    const downSql = await readFile(
      new URL("../migrations/0026_unique_lowercase_email.down.sql", import.meta.url),
      "utf8",
    );
    const upSql = await readFile(
      new URL("../migrations/0026_unique_lowercase_email.up.sql", import.meta.url),
      "utf8",
    );
    await db.exec(downSql);
    await db.exec(`
      INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'team', 'Team');
      INSERT INTO projects (id, workspace_id, slug, name) VALUES ('p-1', 'ws-1', 'p1', 'One');
      INSERT INTO users (id, email, display_name, created_at) VALUES
        ('user-newer', 'dup@example.com', 'Newer', '2026-02-01'),
        ('user-oldest', 'Dup@Example.com', 'Oldest', '2026-01-01');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role, revoked_at) VALUES
        ('m-old', 'ws-1', 'p-1', 'user-oldest', 'viewer', now()),
        ('m-new', 'ws-1', 'p-1', 'user-newer', 'owner', NULL);
      INSERT INTO calendar_connections (id, user_id, provider, account_email, scopes, encrypted_tokens, status, revoked_at) VALUES
        ('cal-old', 'user-oldest', 'google_calendar', 'old@example.com', ARRAY['freebusy'], '', 'revoked', now()),
        ('cal-new', 'user-newer', 'google_calendar', 'new@example.com', ARRAY['freebusy'], 'enc-tok', 'connected', NULL);
      INSERT INTO documents (id, workspace_id, project_id, title, created_by) VALUES
        ('doc-1', 'ws-1', 'p-1', 'Spec', 'user-newer');
      INSERT INTO document_revisions (id, document_id, workspace_id, project_id, revision_number, filename, mime_type, size_bytes, sha256, content, uploaded_by, source_locator) VALUES
        ('rev-1', 'doc-1', 'ws-1', 'p-1', 1, 'spec.md', 'text/markdown', 4, 'abc', 'body', 'user-newer', 'doc:doc-1#rev-1');
      INSERT INTO decisions (id, workspace_id, project_id, decision_key, revision_number, title, decision, rationale, status, reviewer_id, created_by, effective_at) VALUES
        ('dec-1', 'ws-1', 'p-1', 'k1', 1, 'T', 'D', 'R', 'confirmed', 'user-newer', 'user-newer', now());
    `);
    await db.exec(upSql);
    expect(await findOrCreateUser(db, "dup@example.com")).toMatchObject({ id: "user-oldest" });
    const members = await db.query<{ user_id: string; role: string; revoked_at: unknown }>(
      `SELECT user_id, role, revoked_at FROM project_memberships WHERE project_id = 'p-1'`,
    );
    expect(members.rows).toEqual([{ user_id: "user-oldest", role: "owner", revoked_at: null }]);
    const cal = await db.query<{ user_id: string; status: string; account_email: string }>(
      `SELECT user_id, status, account_email FROM calendar_connections`,
    );
    expect(cal.rows).toEqual([
      { user_id: "user-oldest", status: "connected", account_email: "new@example.com" },
    ]);
    const rev = await db.query<{ uploaded_by: string }>(
      `SELECT uploaded_by FROM document_revisions WHERE id = 'rev-1'`,
    );
    expect(rev.rows).toEqual([{ uploaded_by: "user-oldest" }]);
    const dec = await db.query<{ reviewer_id: string; created_by: string }>(
      `SELECT reviewer_id, created_by FROM decisions WHERE id = 'dec-1'`,
    );
    expect(dec.rows).toEqual([{ reviewer_id: "user-oldest", created_by: "user-oldest" }]);
  } finally {
    await db.close();
  }
});

it("saves the email of a new account in lower case, whoever asks", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    const made = await findOrCreateUser(db, "Later@Example.com");
    expect(made).toMatchObject({ email: "later@example.com", displayName: "later" });
    expect(await findOrCreateUser(db, "LATER@example.com")).toEqual(made);
  } finally {
    await db.close();
  }
});

it("answers with the name that was saved when two first sign-ins come at once", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    let hasOtherSignIn = false;
    const opened = await openUserAccount(
      {
        query: async (sql: string, params?: unknown[]) => {
          if (sql.startsWith("UPDATE users")) {
            hasOtherSignIn = true;
            await db.exec("UPDATE users SET display_name = 'First'");
          }
          return db.query(sql, params);
        },
      } as unknown as SqlExecutor,
      "pim@example.com",
      "Second",
    );
    expect(hasOtherSignIn).toBe(true);
    expect(opened.displayName).toBe("First");
  } finally {
    await db.close();
  }
});
