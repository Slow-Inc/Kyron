import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { findOrCreateUser } from "./access.ts";
import { applyMigrations } from "./migrate.ts";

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
