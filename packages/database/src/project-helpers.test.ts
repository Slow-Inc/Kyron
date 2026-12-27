import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { lockAdvisory, lockProject } from "./project-helpers.ts";

it("gives each scope and project its own lock until the transaction ends", async () => {
  const db = new PGlite();
  await db.exec("BEGIN");
  await lockProject(db, "team", "proj-1");
  await lockProject(db, "team", "proj-1");
  await lockProject(db, "decisions", "proj-1");
  await lockProject(db, "work", "proj-1");
  await lockProject(db, "team", "proj-2");
  await lockAdvisory(db, "calendar", "user-1");

  const heldLocks = async () =>
    (await db.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted`)).rows.length;
  expect(await heldLocks()).toBe(5);
  await db.exec("COMMIT");
  expect(await heldLocks()).toBe(0);
  await db.close();
});
