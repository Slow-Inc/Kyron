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
    `);
    const config = parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET });
    app = buildApp(config, { db });
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  function post(userId: string, path: string, payload: Record<string, unknown> = {}) {
    return app.inject({
      method: "POST",
      url: `/api/v1/projects/proj-1${path}`,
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

  it("holds a project-wide lock while numbering decision revisions", async () => {
    // PGlite runs one query at a time, so a race cannot be staged here. Instead, check that this
    // project's lock is already held whenever the latest revision number is read.
    const lockHeldWhenNumbering: boolean[] = [];
    const query = db.query.bind(db);
    vi.spyOn(db, "query").mockImplementation(async (sql, ...rest) => {
      if (sql.includes("max(revision_number)")) {
        const locks = await query(
          `SELECT 1 FROM pg_locks
           WHERE locktype = 'advisory' AND granted
             AND (classid::bigint << 32) | objid::bigint
                 = hashtextextended('kyron:decisions:proj-1', 0)`,
        );
        lockHeldWhenNumbering.push(locks.rows.length === 1);
      }
      return query(sql, ...rest);
    });
    const content = {
      title: "Cache",
      decision: "Use Redis",
      rationale: "Shared state",
      sourceLocators: ["https://example.com/evidence"],
    };
    const draft = await post("user-member", "/decisions", { ...content, decisionKey: "cache" });
    expect(draft.statusCode).toBe(201);
    const { id } = (draft.json() as { decision: { id: string } }).decision;

    const reviewerId = "user-member";
    const confirmed = await post("user-member", `/decisions/${id}/confirm`, { reviewerId });
    expect(confirmed.statusCode).toBe(200);
    const superseded = await post("user-member", `/decisions/${id}/supersede`, {
      ...content,
      reviewerId,
    });
    expect(superseded.statusCode).toBe(201);
    expect(superseded.json()).toMatchObject({ current: { revisionNumber: 2 } });
    expect(lockHeldWhenNumbering).toEqual([true, true]);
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

    // A large but reasonable document is indexed completely, including text split mid-emoji.
    const paragraphs = Array.from({ length: 1_200 }, (_, i) => `ย่อหน้า "marker${i}end" {x},\\n`);
    const accepted = await upload([...paragraphs, `${"b".repeat(479)}😀tail`].join("\n\n"));
    expect(accepted.statusCode).toBe(201);
    const last = await get("user-viewer", "/documents/search?q=marker1199end");
    expect(last.json()).toMatchObject({
      hits: [{ passageIndex: 1_199, snippet: 'ย่อหน้า "marker1199end" {x},\\n' }],
    });
    const afterEmoji = await get("user-viewer", "/documents/search?q=tail");
    expect(afterEmoji.json()).toMatchObject({
      hits: [{ passageIndex: 1_201, snippet: expect.stringMatching(/tail$/) }],
    });
  }, 30_000);
});
