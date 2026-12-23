import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { lockProject } from "./project-helpers.ts";

it("gives each scope and project its own lock", async () => {
  const db = new PGlite();
  await db.exec("BEGIN");
  await lockProject(db, "team", "proj-1");
  await lockProject(db, "team", "proj-1");
  await lockProject(db, "decisions", "proj-1");
  await lockProject(db, "team", "proj-2");

  const held = await db.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted`);
  expect(held.rows).toHaveLength(3);
  await db.close();
});
