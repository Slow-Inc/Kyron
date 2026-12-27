import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { findOrCreateUser } from "./access.ts";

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
