import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { type ApiEndpointPlan, type AuditEvent, STALE_ITEM, type Task } from "@kyron/contracts";
import { applyMigrations } from "@kyron/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";

describe("correcting and deleting work items (#141)", () => {
  let db: PGlite;
  let app: ReturnType<typeof buildApp>;
  let token: string;

  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1/projects/p1/${path}`,
      headers: { authorization: `Bearer ${token}` },
      ...(payload && { payload }),
    });
  const task = async (id: string) => {
    const { tasks } = (await call("GET", "tasks")).json() as { tasks: Task[] };
    return tasks.find((item) => item.id === id);
  };
  const recorded = async (action: string) => {
    const { events } = (await call("GET", "audit")).json() as { events: AuditEvent[] };
    return events
      .filter((event) => event.action === action)
      .map(({ entityType, entityId, actorUserId, payload }) => [
        entityType,
        entityId,
        actorUserId,
        payload,
      ])
      .sort((a, b) => String(a).localeCompare(String(b)));
  };

  beforeEach(async () => {
    db = new PGlite();
    await applyMigrations(db);
    await db.exec(`
      INSERT INTO workspaces (id, slug, name) VALUES ('w1', 'w', 'W');
      INSERT INTO users (id, email, display_name) VALUES
        ('u1', 'lead@example.com', 'Lead'), ('u2', 'gone@example.com', 'Gone');
      INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
        ('p1', 'w1', 'a', 'A', ''), ('p2', 'w1', 'b', 'B', '');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role, revoked_at) VALUES
        ('m1', 'w1', 'p1', 'u1', 'member', NULL), ('m2', 'w1', 'p1', 'u2', 'member', now());
      INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
        ('f1', 'w1', 'p1', 'Sign-in', 'u2', 'planned'), ('f2', 'w1', 'p1', 'Billing', NULL, 'planned'),
        ('f9', 'w1', 'p2', 'Private', NULL, 'planned');
      INSERT INTO tasks (id, workspace_id, project_id, feature_id, parent_task_id, title, owner_id, status) VALUES
        ('t1', 'w1', 'p1', 'f1', NULL, 'Main', 'u2', 'todo'),
        ('t2', 'w1', 'p1', 'f1', 't1', 'Part', NULL, 'todo'),
        ('t3', 'w1', 'p1', 'f2', NULL, 'Other', NULL, 'todo');
      INSERT INTO api_plans (id, workspace_id, project_id, feature_id, method, path, environment, owner_id) VALUES
        ('a1', 'w1', 'p1', 'f1', 'GET', '/v1/me', 'development', 'u2');
    `);
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-item-edits-0123456789abcdef",
    });
    app = buildApp(config, { db });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/session",
      payload: { email: "lead@example.com" },
    });
    token = (res.json() as { token: string }).token;
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it("moves a main task to another feature together with its subtasks", async () => {
    const res = await call("PATCH", "tasks/t1", { version: 1, featureId: "f2" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ task: { featureId: "f2", parentTaskId: null, version: 2 } });
    expect(await task("t2")).toMatchObject({ featureId: "f2", parentTaskId: "t1", version: 2 });
    expect(await recorded("updated")).toEqual([
      [
        "task",
        "t1",
        "u1",
        {
          previousOwnerId: "u2",
          ownerId: "u2",
          status: "todo",
          featureId: "f2",
          parentTaskId: null,
          version: 2,
        },
      ],
      [
        "task",
        "t2",
        "u1",
        {
          previousOwnerId: null,
          ownerId: null,
          status: "todo",
          featureId: "f2",
          parentTaskId: "t1",
          version: 2,
          movedWith: "t1",
        },
      ],
    ]);
  });

  it("makes a subtask a main task, and puts a task under another one", async () => {
    expect(
      (await call("PATCH", "tasks/t2", { version: 1, featureId: "f2", parentTaskId: "t3" })).json(),
    ).toMatchObject({ task: { featureId: "f2", parentTaskId: "t3" } });
    expect(
      (await call("PATCH", "tasks/t2", { version: 2, parentTaskId: null })).json(),
    ).toMatchObject({ task: { featureId: "f2", parentTaskId: null } });
  });

  it("refuses a place where the task cannot be, and changes nothing", async () => {
    for (const [id, place] of [
      ["t1", { parentTaskId: "t3", featureId: "f2" }], // It has subtasks itself.
      ["t2", { featureId: "f2" }], // Its main task is in another feature.
      ["t3", { parentTaskId: "t3" }],
      ["t3", { featureId: "f9" }], // A feature of another project.
      ["t3", { featureId: null }],
    ] as const) {
      const before = await task(id);
      const res = await call("PATCH", `tasks/${id}`, { version: 1, ...place });
      expect(res.statusCode, JSON.stringify(place)).toBe(400);
      expect(await task(id)).toEqual(before);
    }
  });

  it("changes an item whose owner has left the project, but gives them nothing new", async () => {
    for (const [path, change] of [
      ["features/f1", { title: "Sign-in v2" }],
      ["tasks/t1", { status: "done" }],
      ["api-plans/a1", { path: "/v1/you" }],
    ] as const) {
      expect((await call("PATCH", path, { version: 1, ...change })).statusCode, path).toBe(200);
      const res = await call("PATCH", path, { version: 2, ownerId: "u2" });
      expect(res.statusCode, path).toBe(400);
    }
  });

  it("marks a save that is based on an old version, which the form looks for", async () => {
    for (const path of ["features/f1", "tasks/t1", "api-plans/a1"]) {
      const res = await call("PATCH", path, { version: 9, ownerId: null });
      expect(res.statusCode, path).toBe(409);
      expect((res.json() as { error: string }).error.startsWith(STALE_ITEM), path).toBe(true);
    }
  });

  it("asks for new evidence when an API plan moves to another environment", async () => {
    for (const [environment, stage] of [
      ["development", "verified"],
      ["development", "deployed"],
      ["staging", "verified"],
    ]) {
      const res = await call("POST", "api-plans/a1/evidence", {
        environment,
        stage,
        sourceType: "manual_verification",
        sourceRef: "https://example.com/run/1",
      });
      expect(res.statusCode).toBe(201);
    }
    const move = async (change: object) =>
      ((await call("PATCH", "api-plans/a1", change)).json() as { plan: ApiEndpointPlan }).plan
        .readiness;
    expect(await move({ version: 1, ownerId: null })).toBe("ready");
    expect(await move({ version: 2, environment: "production" })).toBe("unknown");
    expect(await move({ version: 3, environment: "development" })).toBe("ready");
    // Saying that it is ready does not replace the evidence of the new environment.
    expect(await move({ version: 4, environment: "production", readiness: "ready" })).toBe(
      "unknown",
    );
    expect(await move({ version: 5, readiness: "blocked" })).toBe("blocked");
    // Verified there, but not deployed yet.
    expect(await move({ version: 6, environment: "staging" })).toBe("pending_checks");
  });

  it("records who deleted what, once", async () => {
    for (const path of [
      "tasks/t1?version=1&tasks=1",
      "api-plans/a1?version=1",
      "features/f1?version=1&tasks=0",
    ]) {
      expect((await call("DELETE", path)).statusCode).toBe(200);
      expect((await call("DELETE", path)).statusCode).toBe(404);
    }
    expect(await task("t2")).toBeUndefined();
    expect(await recorded("deleted")).toEqual([
      ["api_plan", "a1", "u1", { title: "GET /v1/me", environment: "development" }],
      ["feature", "f1", "u1", { title: "Sign-in" }],
      ["task", "t1", "u1", { title: "Main" }],
      ["task", "t2", "u1", { title: "Part", deletedWith: "t1" }],
    ]);
  });

  it("deletes nothing when the item or what goes with it is not what the reader saw", async () => {
    for (const [path, seen] of [
      ["features/f1", "version=1&tasks=1"],
      ["features/f1", "version=2&tasks=2"],
      ["tasks/t1", "version=1&tasks=0"],
      ["tasks/t1", "version=2&tasks=1"],
      ["api-plans/a1", "version=2"],
    ]) {
      const res = await call("DELETE", `${path}?${seen}`);
      expect(res.statusCode, `${path}?${seen}`).toBe(409);
    }
    // What the reader saw has to be in the request, or nothing would be compared.
    for (const [path, seen] of [
      ["tasks/t2", ""],
      ["tasks/t2", "version=1"],
      ["tasks/t2", "tasks=0"],
      ["tasks/t2", "version=&tasks=0"],
      ["tasks/t2", "version=1&tasks="],
      ["tasks/t2", "version=1&tasks=-1"],
      ["tasks/t2", "version=1&tasks=none"],
      ["features/f2", ""],
      ["features/f2", "version=1"],
      ["api-plans/a1", ""],
      ["api-plans/a1", "version=1&tasks=1"],
    ]) {
      const res = await call("DELETE", `${path}?${seen}`);
      expect(res.statusCode, `${path}?${seen}`).toBe(400);
    }
    expect(await task("t1")).toMatchObject({ version: 1 });
    expect(await task("t2")).toMatchObject({ version: 1 });
    expect(await recorded("deleted")).toEqual([]);
    for (const [path, seen] of [
      ["tasks/t1", "version=1&tasks=1"],
      ["api-plans/a1", "version=1"],
      ["features/f1", "version=1&tasks=0"],
    ]) {
      expect((await call("DELETE", `${path}?${seen}`)).statusCode, path).toBe(200);
      expect((await call("DELETE", `${path}?${seen}`)).statusCode, path).toBe(404);
    }
  });

  it("changes a task without taking the project work lock and leaves its subtasks untouched", async () => {
    const query = db.query.bind(db);
    const locks: string[] = [];
    const spy = vi.spyOn(db, "query").mockImplementation(async (sql, params) => {
      if (sql.includes("pg_advisory_xact_lock")) locks.push(String(params?.[0] ?? ""));
      return query(sql, params);
    });
    try {
      const res = await call("PATCH", "tasks/t1", { version: 1, title: "Renamed" });
      expect(res.statusCode).toBe(200);
      expect(locks).toEqual([]);
      expect(await task("t2")).toMatchObject({ featureId: "f1", parentTaskId: "t1", version: 1 });
      expect(await recorded("updated")).toHaveLength(1);

      const moved = await call("PATCH", "tasks/t1", { version: 2, featureId: "f2" });
      expect(moved.statusCode).toBe(200);
      expect(locks).toEqual(["kyron:work:p1"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("deletes a feature that has no tasks and rejects a stale API plan edit", async () => {
    await db.exec(
      `INSERT INTO features (id, workspace_id, project_id, title, owner_id, status)
       VALUES ('f-empty', 'w1', 'p1', 'Empty Feature', NULL, 'planned')`,
    );
    expect((await call("DELETE", "features/f-empty?version=1&tasks=0")).statusCode).toBe(200);

    expect(
      (await call("PATCH", "api-plans/a1", { version: 1, path: "/v1/first" })).statusCode,
    ).toBe(200);
    const stale = await call("PATCH", "api-plans/a1", { version: 1, path: "/v1/stale" });
    expect(stale.statusCode).toBe(409);
    const { plans } = (await call("GET", "api-plans")).json() as { plans: ApiEndpointPlan[] };
    expect(plans.find((p) => p.id === "a1")).toMatchObject({ path: "/v1/first", version: 2 });
  });

  it("deletes the evidence of an API plan with it", async () => {
    const res = await call("POST", "api-plans/a1/evidence", {
      environment: "development",
      stage: "verified",
      sourceType: "manual_verification",
      sourceRef: "https://example.com/run/1",
    });
    expect(res.statusCode).toBe(201);
    const evidence = async () =>
      (await db.query("SELECT id FROM api_readiness_evidence WHERE api_plan_id = 'a1'")).rows;
    expect((await call("DELETE", "api-plans/a1?version=9")).statusCode).toBe(409);
    expect(await evidence()).toHaveLength(1);
    expect((await call("DELETE", "api-plans/a1?version=1")).statusCode).toBe(200);
    expect(await evidence()).toEqual([]);
  });

  it("deletes the tasks of a feature with it, keeps its API plans, and records each one", async () => {
    expect((await call("DELETE", "features/f1?version=1&tasks=2")).statusCode).toBe(200);
    const { tasks } = (await call("GET", "tasks")).json() as { tasks: Task[] };
    expect(tasks.map(({ id }) => id)).toEqual(["t3"]);
    const { plans } = (await call("GET", "api-plans")).json() as { plans: ApiEndpointPlan[] };
    expect(plans).toMatchObject([{ id: "a1", featureId: null }]);
    expect(await recorded("deleted")).toEqual([
      ["feature", "f1", "u1", { title: "Sign-in" }],
      ["task", "t1", "u1", { title: "Main", deletedWith: "f1" }],
      ["task", "t2", "u1", { title: "Part", deletedWith: "f1" }],
    ]);
  });
});
