import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations, getConfirmedDecisionsAsOf, withUserContext } from "@kyron/database";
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
    expect(
      await lockUsedBy(
        "/team/members",
        { email: "lock-check@example.com", role: "viewer" },
        "proj-1",
      ),
    ).toBe(revoking);
    expect(await lockUsedBy("/members/user-maint/revoke", {}, "proj-2")).not.toBe(revoking);
  });

  it.each([
    { path: "/members/user-owner/revoke", payload: {} },
    { path: "/team/members", payload: { userId: "user-owner", role: "member" } },
    { path: "/team/members", payload: { email: "new@example.com", role: "viewer" } },
  ])("never lets someone who cannot manage the team hold its lock: $path", async (request) => {
    const statements = watchLocks("project_memberships");
    expect((await post("user-viewer", request.path, request.payload)).statusCode).toBe(403);
    expect(statements.map(({ locks }) => locks)).toEqual([""]);
  });

  it.each([
    { path: "/members/user-owner/revoke", payload: {} },
    { path: "/team/members", payload: { userId: "user-owner", role: "member" } },
    { path: "/team/members", payload: { email: "new-owner@example.com", role: "owner" } },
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
      post("user-maint", `/decisions/${draftId}/supersede`, {
        title: "MFA",
        decision: "Drop MFA",
        rationale: "Forged",
        sourceLocators,
        reviewerId: "user-owner",
      });

    // A forged reviewer is refused as such, whether the decision is a draft or confirmed.
    expect((await forgeSupersede()).statusCode).toBe(400);
    const forgedConfirm = await post("user-maint", `/decisions/${draftId}/confirm`, {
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
    const forgedReconfirm = await post("user-maint", `/decisions/${draftId}/confirm`, {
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
    const reviewerId = "user-maint";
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

  describe("approving decisions", () => {
    const content = {
      title: "Cache",
      decision: "Use Redis",
      rationale: "Shared state",
      sourceLocators: ["https://example.com/evidence"],
    };

    async function draftDecision(sourceLocators = content.sourceLocators, projectId = "proj-1") {
      const response = await post(
        "user-owner",
        "/decisions",
        { ...content, sourceLocators, decisionKey: "cache" },
        projectId,
      );
      expect(response.statusCode).toBe(201);
      return (response.json() as { decision: { id: string } }).decision.id;
    }

    async function uploadDocument(userId: string, projectId = "proj-1") {
      const response = await post(
        userId,
        "/documents/revisions",
        { title: "Spec", filename: "spec.md", mimeType: "text/markdown", content: "Use Redis." },
        projectId,
      );
      expect(response.statusCode).toBe(201);
      return (response.json() as { revision: { id: string; sourceLocator: string } }).revision;
    }

    const confirm = (userId: string, id: string, sourceLocators?: string[]) =>
      post(userId, `/decisions/${id}/confirm`, { reviewerId: userId, sourceLocators });
    const supersede = (userId: string, id: string, sourceLocators = content.sourceLocators) =>
      post(userId, `/decisions/${id}/supersede`, {
        ...content,
        sourceLocators,
        reviewerId: userId,
      });

    it("lets owners and maintainers confirm and supersede, but not members", async () => {
      const id = await draftDecision();
      // The role is checked before the sources, so members learn nothing about what exists.
      const missing = ["kyron://projects/proj-1/documents/missing/revisions/1"];
      expect((await confirm("user-member", id, missing)).statusCode).toBe(403);
      expect((await confirm("user-member", id)).statusCode).toBe(403);
      expect((await confirm("user-maint", id)).statusCode).toBe(200);
      expect((await supersede("user-member", id, missing)).statusCode).toBe(403);
      expect((await supersede("user-member", id)).statusCode).toBe(403);
      expect((await supersede("user-owner", id)).statusCode).toBe(201);
    });

    it("keeps members from approving decisions even with direct database access", async () => {
      const id = await draftDecision();
      const updated = await withUserContext(db, "user-member", (tx) =>
        tx.query(
          `UPDATE decisions SET status = 'confirmed', reviewer_id = 'user-member'
           WHERE id = $1 RETURNING id`,
          [id],
        ),
      );
      expect(updated.rows).toEqual([]);

      const insertAs = (userId: string, status: string) =>
        withUserContext(db, userId, (tx) =>
          tx.query(
            `INSERT INTO decisions
               (id, workspace_id, project_id, decision_key, revision_number, title, decision,
                rationale, source_locators, status, reviewer_id, effective_at, created_by)
             VALUES ($1, 'ws-1', 'proj-1', $1, 1, 'T', 'D', 'R', '{https://example.com}',
                     $2, $3, now(), $3)`,
            [`${userId}-${status}`, status, userId],
          ),
        );
      await expect(insertAs("user-member", "confirmed")).rejects.toThrow(/row-level security/);
      await expect(insertAs("user-viewer", "draft")).rejects.toThrow(/row-level security/);
      await expect(insertAs("user-member", "draft")).resolves.toBeDefined();
      await expect(insertAs("user-maint", "confirmed")).resolves.toBeDefined();
    });

    it("keeps decisions that members confirmed before approval was limited", async () => {
      // Written as the database owner, because RLS no longer lets a member do this.
      await db.exec(`
        INSERT INTO decisions
          (id, workspace_id, project_id, decision_key, revision_number, title, decision,
           rationale, source_locators, status, reviewer_id, effective_at, created_by)
        VALUES ('dec-old', 'ws-1', 'proj-1', 'old', 1, 'T', 'D', 'R', '{https://example.com}',
                'confirmed', 'user-member', '2026-12-01', 'user-member');
      `);
      const { applicable } = await getConfirmedDecisionsAsOf(db, "user-viewer", "proj-1");
      expect(applicable).toMatchObject([
        { id: "dec-old", status: "confirmed", reviewerId: "user-member" },
      ]);
    });

    it("accepts KYRON sources that exist and external links", async () => {
      const { sourceLocator } = await uploadDocument("user-member");
      // Read access to the other project is enough to cite its documents.
      const elsewhere = await uploadDocument("user-owner", "proj-2");
      await db.exec(`
        UPDATE project_memberships SET role = 'viewer'
        WHERE project_id = 'proj-2' AND user_id = 'user-maint';
        INSERT INTO features (id, workspace_id, project_id, title, status)
        VALUES ('feat-1', 'ws-1', 'proj-1', 'Cache', 'planned');
      `);
      const id = await draftDecision([]);
      const sources = [
        sourceLocator,
        `${sourceLocator}#p=0`,
        elsewhere.sourceLocator,
        "kyron://projects/proj-1/features/feat-1",
        "https://example.com/not-checked",
      ];
      const confirmed = await confirm("user-maint", id, sources);
      expect(confirmed.json()).toMatchObject({ decision: { sourceLocators: sources } });

      const previous = `kyron://projects/proj-1/decisions/${id}`;
      const superseded = await supersede("user-maint", id, [previous]);
      expect(superseded.statusCode).toBe(201);

      // The previous decision is now superseded, and still counts as a source.
      const { current } = superseded.json() as { current: { id: string } };
      expect((await supersede("user-maint", current.id, [previous])).statusCode).toBe(201);
    });

    it("refuses KYRON sources that are missing, revoked, unconfirmed or out of reach", async () => {
      const active = await uploadDocument("user-member");
      const revoked = await uploadDocument("user-member");
      const revoke = `/documents/revisions/${revoked.id}/revoke`;
      expect((await post("user-owner", revoke)).statusCode).toBe(200);
      await db.exec(`
        UPDATE project_memberships SET revoked_at = now()
        WHERE project_id = 'proj-2' AND user_id = 'user-maint';
      `);
      const elsewhere = await uploadDocument("user-owner", "proj-2");
      await db.exec(`
        INSERT INTO features (id, workspace_id, project_id, title, status)
        VALUES ('feat-2', 'ws-1', 'proj-2', 'Cache', 'planned');
      `);
      const confirmedElsewhere = await draftDecision(undefined, "proj-2");
      const confirmElsewhere = `/decisions/${confirmedElsewhere}/confirm`;
      const reviewer = { reviewerId: "user-owner" };
      const confirmed = await post("user-owner", confirmElsewhere, reviewer, "proj-2");
      expect(confirmed.statusCode).toBe(200);
      const id = await draftDecision([revoked.sourceLocator]);

      // The sources saved with the draft are checked too, not only the ones sent when confirming.
      expect((await confirm("user-maint", id)).statusCode).toBe(400);
      const refused = [
        "kyron://projects/proj-1/documents/missing/revisions/1",
        "KYRON://projects/proj-1/documents/missing/revisions/1",
        "kyron:whatever",
        `${active.sourceLocator}#p=9999`,
        `${active.sourceLocator}#garbage`,
        `${revoked.sourceLocator}#p=0`,
        `kyron://projects/proj-1/decisions/${id}`,
        elsewhere.sourceLocator,
        "kyron://projects/proj-2/features/feat-2",
        `kyron://projects/proj-2/decisions/${confirmedElsewhere}`,
      ];
      for (const locator of refused) {
        const response = await confirm("user-maint", id, [active.sourceLocator, locator]);
        expect([locator, response.statusCode]).toEqual([locator, 400]);
        expect(response.json()).toMatchObject({ error: expect.stringContaining(locator) });
      }

      expect((await confirm("user-maint", id, [active.sourceLocator])).statusCode).toBe(200);
      const superseded = await supersede("user-maint", id, [revoked.sourceLocator]);
      expect(superseded.statusCode).toBe(400);
    });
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
