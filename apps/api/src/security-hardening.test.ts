import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations } from "@kyron/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";
import { issueSessionToken } from "./auth.ts";

const SECRET = "test-security-hardening-secret-0123456789";

describe("Security hardening regressions", () => {
  let db: PGlite;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    db = new PGlite();
    await applyMigrations(db);
    await db.exec(`
      INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
      INSERT INTO users (id, email, display_name) VALUES
        ('user-owner', 'owner@example.com', 'Owner'),
        ('user-maint', 'maint@example.com', 'Maintainer'),
        ('user-member', 'member@example.com', 'Member'),
        ('user-viewer', 'viewer@example.com', 'Viewer');
      INSERT INTO projects (id, workspace_id, slug, name) VALUES ('proj-1', 'ws-1', 'one', 'One');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
        ('mem-1', 'ws-1', 'proj-1', 'user-owner', 'owner'),
        ('mem-2', 'ws-1', 'proj-1', 'user-maint', 'maintainer'),
        ('mem-3', 'ws-1', 'proj-1', 'user-member', 'member'),
        ('mem-4', 'ws-1', 'proj-1', 'user-viewer', 'viewer');
      INSERT INTO projects (id, workspace_id, slug, name) VALUES ('proj-2', 'ws-1', 'two', 'Two');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
        ('mem-5', 'ws-1', 'proj-2', 'user-owner', 'owner'),
        ('mem-6', 'ws-1', 'proj-2', 'user-maint', 'maintainer'),
        ('mem-7', 'ws-1', 'proj-2', 'user-member', 'member');
    `);
    const config = parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET });
    app = buildApp(config, { db });
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  function post(
    userId: string,
    path: string,
    payload: Record<string, unknown> = {},
    projectId = "proj-1",
  ) {
    return app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}${path}`,
      headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
      payload,
    });
  }

  function get(userId: string, path: string) {
    return app.inject({
      method: "GET",
      url: `/api/v1/projects/proj-1${path}`,
      headers: { authorization: `Bearer ${issueSessionToken(userId, SECRET)}` },
    });
  }

  /**
   * PGlite runs one query at a time, so a race cannot be staged here. Instead, record which
   * advisory locks are held at every statement that touches `table`.
   */
  function watchLocks(table: string) {
    const statements: { isWrite: boolean; locks: string }[] = [];
    const query = db.query.bind(db);
    const writesTable = new RegExp(`\\b(INSERT INTO|UPDATE|DELETE FROM)\\s+${table}\\b`, "i");
    vi.spyOn(db, "query").mockImplementation(async (sql, ...rest) => {
      if (sql.includes(table)) {
        const held = await query<{ key: string }>(
          `SELECT concat_ws(':', classid, objid) AS key FROM pg_locks
           WHERE locktype = 'advisory' AND granted`,
        );
        statements.push({
          isWrite: writesTable.test(sql),
          locks: held.rows.map((row) => row.key).join(),
        });
      }
      return query(sql, ...rest);
    });
    return statements;
  }
  const ONE_LOCK = /^\d+:\d+$/;

  it("protects owners on the legacy member revoke route", async () => {
    const byMaintainer = await post("user-maint", "/members/user-owner/revoke");
    expect(byMaintainer.statusCode).toBe(403);

    const lastOwner = await post("user-owner", "/members/user-owner/revoke");
    expect(lastOwner.statusCode).toBe(400);

    expect((await get("user-owner", "/team/admin")).statusCode).toBe(200);

    // Ordinary revocation still works and takes effect immediately.
    const viewer = await post("user-maint", "/members/user-viewer/revoke");
    expect(viewer.statusCode).toBe(200);
    expect((await get("user-viewer", "/features")).statusCode).toBe(403);
  });

  it("lets owners leave or be revoked while another owner remains", async () => {
    await db.exec(`
      UPDATE project_memberships SET role = 'owner' WHERE user_id IN ('user-maint', 'user-member');
    `);
    expect((await post("user-owner", "/members/user-maint/revoke")).statusCode).toBe(200);
    expect((await post("user-owner", "/members/user-owner/revoke")).statusCode).toBe(200);
    expect((await post("user-member", "/members/user-member/revoke")).statusCode).toBe(400);
  });

  it("uses one lock per project for both revoking and demoting owners", async () => {
    // Without it, two owners removing each other at once both count two owners and leave none.
    await db.exec(`
      UPDATE project_memberships SET role = 'owner' WHERE user_id IN ('user-maint', 'user-member');
    `);
    const statements = watchLocks("project_memberships");
    const lockUsedBy = async (path: string, payload: Record<string, unknown>, project: string) => {
      statements.length = 0;
      const response = await post("user-owner", path, payload, project);
      expect(response.statusCode).toBeLessThan(300);
      expect(statements.some(({ isWrite }) => isWrite)).toBe(true);
      // Only the first check, which keeps outsiders away from the lock, runs without it.
      const [beforeLock, ...afterLock] = statements.map(({ locks }) => locks);
      expect(beforeLock).toBe("");
      const locks = [...new Set(afterLock)];
      expect(locks).toEqual([expect.stringMatching(ONE_LOCK)]);
      return locks[0];
    };
    const demotion = { userId: "user-member", role: "member" };

    const revoking = await lockUsedBy("/members/user-maint/revoke", {}, "proj-1");
    expect(await lockUsedBy("/team/members", demotion, "proj-1")).toBe(revoking);
    expect(await lockUsedBy("/members/user-maint/revoke", {}, "proj-2")).not.toBe(revoking);
  });

  it.each([
    { path: "/members/user-owner/revoke", payload: {} },
    { path: "/team/members", payload: { userId: "user-owner", role: "member" } },
  ])("never lets someone who cannot manage the team hold its lock: $path", async (request) => {
    const statements = watchLocks("project_memberships");
    expect((await post("user-viewer", request.path, request.payload)).statusCode).toBe(403);
    expect(statements.map(({ locks }) => locks)).toEqual([""]);
  });

  it.each([
    { path: "/members/user-owner/revoke", payload: {} },
    { path: "/team/members", payload: { userId: "user-owner", role: "member" } },
  ])("refuses an owner who was demoted while waiting for the lock: $path", async (request) => {
    await db.exec(`
      UPDATE project_memberships SET role = 'owner' WHERE user_id IN ('user-maint', 'user-member');
    `);
    const query = db.query.bind(db);
    let demoted = false;
    vi.spyOn(db, "query").mockImplementation(async (sql, ...rest) => {
      const result = await query(sql, ...rest);
      if (sql.includes("pg_advisory")) {
        // Stands in for the other owner's request, which held the lock first and has committed.
        await db.exec(`
          SET LOCAL ROLE postgres;
          UPDATE project_memberships SET role = 'maintainer' WHERE user_id = 'user-maint';
          SET LOCAL ROLE kyron_app;
        `);
        demoted = true;
      }
      return result;
    });
    expect((await post("user-maint", request.path, request.payload)).statusCode).toBe(403);
    expect(demoted).toBe(true);
  });

  it("only lets the signed-in reviewer confirm or supersede a decision in their own name", async () => {
    const sourceLocators = ["https://example.com/evidence"];
    const draftRes = await post("user-owner", "/decisions", {
      decisionKey: "mfa",
      title: "MFA",
      decision: "Require MFA",
      rationale: "Protect accounts",
      sourceLocators,
    });
    const draftId = (draftRes.json() as { decision: { id: string } }).decision.id;

    const forgeSupersede = () =>
      post("user-member", `/decisions/${draftId}/supersede`, {
        title: "MFA",
        decision: "Drop MFA",
        rationale: "Forged",
        sourceLocators,
        reviewerId: "user-owner",
      });

    // A forged reviewer is refused as such, whether the decision is a draft or confirmed.
    expect((await forgeSupersede()).statusCode).toBe(400);
    const forgedConfirm = await post("user-member", `/decisions/${draftId}/confirm`, {
      reviewerId: "user-owner",
    });
    expect(forgedConfirm.statusCode).toBe(400);

    const confirmed = await post("user-owner", `/decisions/${draftId}/confirm`, {
      reviewerId: "user-owner",
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toMatchObject({
      decision: { status: "confirmed", reviewerId: "user-owner" },
    });
    const forgedReconfirm = await post("user-member", `/decisions/${draftId}/confirm`, {
      reviewerId: "user-owner",
    });
    expect(forgedReconfirm.statusCode).toBe(400);

    expect((await forgeSupersede()).statusCode).toBe(400);

    const list = await get("user-viewer", "/decisions");
    expect(list.json()).toMatchObject({ decisions: [{ id: draftId, status: "confirmed" }] });
  });

  it("only lets the signed-in reviewer publish meeting minutes in their own name", async () => {
    const meetingRes = await post("user-owner", "/meetings", {
      title: "Weekly",
      purpose: "Sync",
      audience: "Team",
      retentionDays: 30,
      stopControl: "Host",
      sourceKind: "manual_import",
      expectedParticipantIds: ["user-owner"],
    });
    const meetingId = (meetingRes.json() as { meeting: { id: string } }).meeting.id;
    const minutesRes = await post("user-owner", `/meetings/${meetingId}/minutes`, {
      summary: "Weekly summary",
    });
    const minutesId = (minutesRes.json() as { minutes: { id: string } }).minutes.id;

    const forged = await post("user-member", `/meetings/minutes/${minutesId}/review`, {
      action: "publish",
      reviewerId: "user-owner",
    });
    expect(forged.statusCode).toBe(400);

    const published = await post("user-member", `/meetings/minutes/${minutesId}/review`, {
      action: "publish",
      reviewerId: "user-member",
    });
    expect(published.json()).toMatchObject({
      minutes: { status: "published", reviewerId: "user-member" },
    });
  });

  it("lets every editor draft decisions while viewers stay read-only", async () => {
    const draft = {
      decisionKey: "logging",
      title: "Logging",
      decision: "Use structured logs",
      rationale: "Easier search",
    };

    const first = await post("user-member", "/decisions", draft);
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      decision: { status: "draft", revisionNumber: 1, createdBy: "user-member" },
    });

    const second = await post("user-maint", "/decisions", draft);
    expect(second.json()).toMatchObject({ decision: { revisionNumber: 2 } });

    expect((await post("user-viewer", "/decisions", draft)).statusCode).toBe(403);
  });

  it("holds one lock per project while numbering decision revisions", async () => {
    const content = {
      title: "Cache",
      decision: "Use Redis",
      rationale: "Shared state",
      sourceLocators: ["https://example.com/evidence"],
    };
    const reviewerId = "user-member";
    const statements = watchLocks("decisions");
    /** Sends a request that adds a revision; returns the locks held at the last read before it. */
    const locksWhenNumbering = async (projectId: string, path: string, payload: object) => {
      statements.length = 0;
      const response = await post(reviewerId, path, { ...content, ...payload }, projectId);
      expect(response.statusCode).toBe(201);
      const lastRead = statements[statements.findIndex(({ isWrite }) => isWrite) - 1];
      return { locks: lastRead?.locks, body: response.json() };
    };

    const draft = await locksWhenNumbering("proj-1", "/decisions", { decisionKey: "cache" });
    expect(draft.locks).toMatch(ONE_LOCK);
    const { id } = (draft.body as { decision: { id: string } }).decision;
    const confirmed = await post(reviewerId, `/decisions/${id}/confirm`, { reviewerId });
    expect(confirmed.statusCode).toBe(200);

    const superseded = await locksWhenNumbering("proj-1", `/decisions/${id}/supersede`, {
      reviewerId,
    });
    expect(superseded.body).toMatchObject({ current: { revisionNumber: 2 } });
    expect(superseded.locks).toBe(draft.locks);

    const elsewhere = await locksWhenNumbering("proj-2", "/decisions", { decisionKey: "cache" });
    expect(elsewhere.locks).toMatch(ONE_LOCK);
    expect(elsewhere.locks).not.toBe(draft.locks);
  });

  it("rejects documents that split into too many passages without storing anything", async () => {
    const upload = (content: string) =>
      post("user-member", "/documents/revisions", {
        title: "Notes",
        filename: "notes.md",
        mimeType: "text/markdown",
        content,
      });

    const tooMany = await upload("a\n\n".repeat(5_001));
    expect(tooMany.statusCode).toBe(400);
    expect((await get("user-member", "/documents/revisions")).json()).toEqual({ revisions: [] });
    const leftovers = await db.query("SELECT id FROM documents");
    expect(leftovers.rows).toEqual([]);

    expect((await upload("a\n\n".repeat(5_000))).statusCode).toBe(201);

    // A large but reasonable document is indexed completely, and an emoji on the
    // 480-character passage limit moves whole into the next passage.
    const paragraphs = Array.from({ length: 1_200 }, (_, i) => `ย่อหน้า "marker${i}end" {x},\\n`);
    const content = [...paragraphs, `${"b".repeat(479)}😀tail`].join("\n\n");
    const accepted = await upload(content);
    expect(accepted.statusCode).toBe(201);
    const last = await get("user-viewer", "/documents/search?q=marker1199end");
    expect(last.json()).toMatchObject({
      hits: [{ passageIndex: 1_199, snippet: 'ย่อหน้า "marker1199end" {x},\\n' }],
    });
    const afterEmoji = await get("user-viewer", "/documents/search?q=tail");
    expect(afterEmoji.json()).toMatchObject({
      hits: [
        {
          passageIndex: 1_201,
          snippet: "😀tail",
          charStart: content.indexOf("😀"),
          charEnd: content.length,
        },
      ],
    });
  }, 30_000);
});
