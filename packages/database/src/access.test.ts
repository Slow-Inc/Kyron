import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { findOrCreateUser, openUserAccount } from "./access.ts";
import { applyMigrations, type SqlExecutor } from "./migrate.ts";

it("saves an email without the spaces around it", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    const made = await findOrCreateUser(db, " Pim@Example.com ");
    expect(made.email).toBe("pim@example.com");
    expect(await findOrCreateUser(db, "pim@example.com")).toEqual(made);
  } finally {
    await db.close();
  }
});

// PGlite has one connection, so the other request is simulated: its row is saved between the two reads.
it("uses the account that another request makes at the same moment", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    const made = await findOrCreateUser(
      {
        query: async (sql: string, params?: unknown[]) => {
          if (sql.includes("INSERT INTO users")) {
            await db.exec(`INSERT INTO users (id, email, display_name)
            VALUES ('user-first', 'later@example.com', 'First')`);
          }
          return db.query(sql, params);
        },
      } as unknown as SqlExecutor,
      "later@example.com",
    );
    expect(made).toMatchObject({ id: "user-first", displayName: "First" });
    const { rows } = await db.query(
      "SELECT id FROM users WHERE lower(email) = 'later@example.com'",
    );
    expect(rows).toEqual([{ id: "user-first" }]);
  } finally {
    await db.close();
  }
});

it("always picks the oldest account when emails differ only in capital letters", async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await db.exec(`INSERT INTO users (id, email, display_name, created_at) VALUES
      ('user-newer', 'pim@example.com', 'Newer', '2026-02-01'),
      ('user-oldest', 'Pim@Example.com', 'Oldest', '2026-01-01')`);
    expect(await findOrCreateUser(db, "pim@example.com")).toMatchObject({ id: "user-oldest" });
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
