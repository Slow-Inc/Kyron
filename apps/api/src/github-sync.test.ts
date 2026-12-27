import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { GitHubActivityKind } from "@kyron/contracts";
import {
  applyMigrations,
  type GitHubActivitySourceRecord,
  type GitHubSyncSource,
  syncGitHubRepository,
} from "@kyron/database";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

const FIXTURE_PAGES: Record<GitHubActivityKind, GitHubActivitySourceRecord[][]> = {
  pr: [
    [
      {
        externalId: "pr-101",
        number: 101,
        title: "Add RLS policies",
        state: "merged",
        author: "mina",
        url: "https://github.com/Slow-Inc/Kyron/pull/101",
        sourceUpdatedAt: "2026-12-19T01:00:00.000Z",
      },
    ],
    [
      {
        externalId: "pr-102",
        number: 102,
        title: "Add audit outbox",
        state: "open",
        author: "arun",
        url: "https://github.com/Slow-Inc/Kyron/pull/102",
        sourceUpdatedAt: "2026-12-19T02:00:00.000Z",
      },
    ],
  ],
  issue: [
    [
      {
        externalId: "issue-201",
        number: 201,
        title: "Track API readiness",
        state: "open",
        author: "mina",
        url: "https://github.com/Slow-Inc/Kyron/issues/201",
        sourceUpdatedAt: "2026-12-19T03:00:00.000Z",
      },
    ],
  ],
  commit: [
    [
      {
        externalId: "sha-aaa111",
        number: null,
        title: "feat: initial bootstrap",
        state: "committed",
        author: "mina",
        url: "https://github.com/Slow-Inc/Kyron/commit/aaa111",
        sourceUpdatedAt: "2026-12-19T04:00:00.000Z",
      },
    ],
    [
      {
        externalId: "sha-bbb222",
        number: null,
        title: "fix: tighten webhook checks",
        state: "committed",
        author: "arun",
        url: "https://github.com/Slow-Inc/Kyron/commit/bbb222",
        sourceUpdatedAt: "2026-12-19T05:00:00.000Z",
      },
    ],
  ],
};

describe("P2-02 (#33): Paginated GitHub bootstrap sync, freshness metadata, and resume", () => {
  it("marks interrupted sync stale, resumes from the interrupted page without duplicates, and paginates activity with sync time", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-gh-sync-secret-0123456789abcd",
    });

    let interruptCommitPage2 = true;
    const fetchedCalls: string[] = [];
    const syncSource: GitHubSyncSource = {
      async fetchPage(_binding, kind, page) {
        fetchedCalls.push(`${kind}:p${page}`);
        if (kind === "commit" && page === 2 && interruptCommitPage2) {
          interruptCommitPage2 = false;
          throw new Error("Simulated network drop");
        }
        const pages = FIXTURE_PAGES[kind];
        const items = pages[page - 1] ?? [];
        const nextPage = page < pages.length ? page + 1 : null;
        return { items, nextPage };
      },
    };

    const app = buildApp(config, {
      db,
      verifyGitHubInstallation: async () => ({ approved: true }),
      githubSyncSource: syncSource,
    });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { token: string }).token;
    }

    try {
      const leadToken = await login("lead@example.com");
      const devToken = await login("dev@example.com");
      const otherToken = await login("other@example.com");

      // 1. Bind approved repo.
      const bindRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          installationId: "1001",
          repositoryId: "repo-1",
          fullName: "Slow-Inc/Kyron",
        },
      });
      expect(bindRes.statusCode).toBe(201);

      // 2. First sync is interrupted on commit page 2 -> status=stale, page 1 items already saved.
      const firstSync = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories/repo-1/sync",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(firstSync.statusCode).toBe(200);
      expect(firstSync.json()).toMatchObject({ status: "stale", syncedItems: 4 });

      const staleFeed = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?page=1&pageSize=10",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(staleFeed.statusCode).toBe(200);
      const staleBody = staleFeed.json() as {
        total: number;
        freshness: { status: string; isStale: boolean };
      };
      expect(staleBody.total).toBe(4);
      expect(staleBody.freshness.status).toBe("stale");
      expect(staleBody.freshness.isStale).toBe(true);

      // 3. Resume sync -> resumes commit at page 2 (does not duplicate), ends fresh with all 5 items.
      fetchedCalls.length = 0;
      const resumeSync = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories/repo-1/sync",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(resumeSync.statusCode).toBe(200);
      expect(resumeSync.json()).toMatchObject({ status: "fresh" });
      // It goes on from page 2, then reads page 1 again, because the list may have moved meanwhile.
      expect(fetchedCalls.filter((call) => call.startsWith("commit"))).toEqual([
        "commit:p2",
        "commit:p1",
      ]);

      // 4. Paginated browse shows all 5 unique items with syncedAt and fresh metadata.
      const page1 = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?page=1&pageSize=2",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(page1.statusCode).toBe(200);
      const page1Body = page1.json() as {
        items: Array<{ externalId: string; syncedAt: string }>;
        total: number;
        freshness: { status: string; isStale: boolean; lastSyncedAt: string | null };
      };
      expect(page1Body.total).toBe(5);
      expect(page1Body.items).toHaveLength(2);
      expect(page1Body.items[0]?.syncedAt).toBeTruthy();
      expect(page1Body.freshness.status).toBe("fresh");
      expect(page1Body.freshness.isStale).toBe(false);
      expect(page1Body.freshness.lastSyncedAt).toBeTruthy();

      // The project is only as fresh as the kind that was read longest ago.
      await db.exec(
        `UPDATE github_sync_cursors SET last_synced_at = '2026-01-02T03:04:05.000Z'
         WHERE project_id = 'proj-alpha' AND repository_id = 'repo-1' AND kind = 'pr'`,
      );
      for (const path of ["github/activity", "progress"]) {
        const res = await app.inject({
          method: "GET",
          url: `/api/v1/projects/proj-alpha/${path}`,
          headers: { authorization: `Bearer ${devToken}` },
        });
        expect(res.json().freshness.lastSyncedAt, path).toBe("2026-01-02T03:04:05.000Z");
      }

      // 5. Crash-interrupted cursor left in 'syncing' reports isStale=true and resumes from next_page.
      await db.exec(
        `UPDATE github_sync_cursors
         SET status = 'syncing', next_page = 2
         WHERE project_id = 'proj-alpha' AND repository_id = 'repo-1' AND kind = 'commit'`,
      );
      const crashedFeed = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(crashedFeed.statusCode).toBe(200);
      expect(
        (crashedFeed.json() as { freshness: { status: string; isStale: boolean } }).freshness,
      ).toMatchObject({ status: "syncing", isStale: true });

      fetchedCalls.length = 0;
      const resumeFromCrash = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/github/repositories/repo-1/sync",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(resumeFromCrash.statusCode).toBe(200);
      expect(resumeFromCrash.json()).toMatchObject({ status: "fresh" });
      // It goes on from page 2, then reads page 1 again, because the list may have moved meanwhile.
      expect(fetchedCalls.filter((call) => call.startsWith("commit"))).toEqual([
        "commit:p2",
        "commit:p1",
      ]);

      // Cross-project user cannot browse activity (403); malformed pagination returns 400 (never 500).
      const badPage = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?page=abc",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(badPage.statusCode).toBe(400);

      const zeroPage = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?page=0",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(zeroPage.statusCode).toBe(400);

      const hugePage = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?page=1000000000000000000",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(hugePage.statusCode).toBe(400);

      const badPageSize = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?pageSize=0",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(badPageSize.statusCode).toBe(400);

      const alphaPageSize = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity?pageSize=abc",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(alphaPageSize.statusCode).toBe(400);

      const crossFeed = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/github/activity",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossFeed.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("does not call itself fresh while it misses what changed during an interruption", async () => {
    const db = await createSeededDb();
    const pr = (number: number, title: string, day: number): GitHubActivitySourceRecord => ({
      externalId: `pr-${number}`,
      number,
      title,
      state: "open",
      author: "mina",
      url: `https://github.com/Slow-Inc/Kyron/pull/${number}`,
      sourceUpdatedAt: `2026-12-${day}T01:00:00.000Z`,
    });
    // The newest change comes first, two on each page.
    let list = [pr(4, "Four", 14), pr(3, "Three", 13), pr(2, "Two", 12), pr(1, "One", 11)];
    let isDown = true;
    const app = buildApp(
      parseApiConfig({
        KYRON_ENV: "test",
        KYRON_SESSION_SECRET: "test-gh-sync-secret-0123456789abcd",
      }),
      {
        db,
        verifyGitHubInstallation: async () => ({ approved: true }),
        githubSyncSource: {
          async fetchPage(_binding, kind, page) {
            if (kind !== "pr") return { items: [], nextPage: null };
            if (page === 2 && isDown) throw new Error("Simulated network drop");
            const items = list.slice((page - 1) * 2, page * 2);
            return { items, nextPage: page * 2 < list.length ? page + 1 : null };
          },
        },
      },
    );
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const headers = { authorization: `Bearer ${(login.json() as { token: string }).token}` };
      const github = "/api/v1/projects/proj-alpha/github";
      const payload = { installationId: "1", repositoryId: "repo-1", fullName: "Slow-Inc/Kyron" };
      await app.inject({ method: "POST", url: `${github}/repositories`, headers, payload });
      const url = `${github}/repositories/repo-1/sync`;
      const sync = async () => (await app.inject({ method: "POST", url, headers })).json();
      expect(await sync()).toMatchObject({ status: "stale" });

      isDown = false;
      list = [pr(2, "Two, changed", 15), ...list.filter((item) => item.number !== 2)];
      expect(await sync()).toMatchObject({ status: "fresh" });
      const saved = await db.query<{ title: string }>(
        "SELECT title FROM github_activity_items ORDER BY number",
      );
      expect(saved.rows.map((row) => row.title)).toEqual(["One", "Two, changed", "Three", "Four"]);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("saves a whole page at once, and keeps the newest version of a repeated item", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-gh-sync-secret-0123456789abcd",
    });
    const pr = (number: number, title: string, day: number): GitHubActivitySourceRecord => ({
      externalId: `pr-${number}`,
      number,
      title,
      state: "open",
      author: "mina",
      url: `https://github.com/Slow-Inc/Kyron/pull/${number}`,
      sourceUpdatedAt: `2026-12-${day}T01:00:00.000Z`,
    });
    const page = Array.from({ length: 100 }, (_, index) => pr(index + 1, `PR ${index + 1}`, 10));
    let items = [...page, pr(1, "Newest", 12), pr(1, "Older", 11)];
    const app = buildApp(config, {
      db,
      verifyGitHubInstallation: async () => ({ approved: true }),
      githubSyncSource: {
        fetchPage: async (_binding, kind) => ({
          items: kind === "pr" ? items : [],
          nextPage: null,
        }),
      },
    });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const headers = { authorization: `Bearer ${(login.json() as { token: string }).token}` };
      const github = "/api/v1/projects/proj-alpha/github";
      await app.inject({
        method: "POST",
        url: `${github}/repositories`,
        headers,
        payload: { installationId: "1001", repositoryId: "repo-1", fullName: "Slow-Inc/Kyron" },
      });
      const sync = async () =>
        (
          await app.inject({ method: "POST", url: `${github}/repositories/repo-1/sync`, headers })
        ).json();
      const query = vi.spyOn(db, "query");
      expect(await sync()).toMatchObject({ status: "fresh", syncedItems: 100 });
      const saves = query.mock.calls.filter(([sql]) =>
        sql.includes("INSERT INTO github_activity_items"),
      );
      expect(saves).toHaveLength(1);

      items = [pr(1, "Late but old", 11), pr(2, "Changed", 13)];
      expect(await sync()).toMatchObject({ status: "fresh", syncedItems: 1 });
      const { rows } = await db.query<{ title: string }>(
        "SELECT title FROM github_activity_items WHERE number <= 3 ORDER BY number",
      );
      expect(rows.map(({ title }) => title)).toEqual(["Newest", "Changed", "PR 3"]);
    } finally {
      await app.close();
      await db.close();
    }
  });
});

describe("two syncs of one repository at the same time (#108)", () => {
  /**
   * Starts a sync, runs another one from start to end meanwhile, and lets the first one go on. A
   * slow newer one only starts meanwhile, and ends after the older one.
   */
  async function overlap(
    older: GitHubSyncSource["fetchPage"],
    newer: () => void,
    isNewerSlow = false,
  ) {
    const db = await createSeededDb();
    await db.exec(`
      INSERT INTO github_repo_bindings
        (id, workspace_id, project_id, installation_id, repository_id, full_name)
      VALUES ('b-1', 'ws-1', 'proj-alpha', 'i-1', 'repo-1', 'Slow-Inc/Kyron')`);
    const sync = (fetchPage: GitHubSyncSource["fetchPage"]) =>
      syncGitHubRepository(db, "user-lead", "proj-alpha", "repo-1", {
        fetchPage: async (binding, kind, page) =>
          kind === "pr" ? fetchPage(binding, kind, page) : { items: [], nextPage: null },
      });
    const readCursor = async () =>
      (
        await db.query(
          "SELECT status, next_page, last_error FROM github_sync_cursors WHERE kind = 'pr'",
        )
      ).rows[0];
    const seen: unknown[] = [];
    let endOlder = () => {};
    const olderEnd = new Promise<void>((resolve) => {
      endOlder = resolve;
    });
    let second: Promise<unknown> | undefined;
    let isFirstPage = true;
    const result = await sync(async (binding, kind, page) => {
      if (isFirstPage) {
        isFirstPage = false;
        await new Promise<unknown>((resolve) => {
          second = sync(async () => {
            if (isNewerSlow) {
              resolve(undefined);
              await olderEnd;
            }
            newer();
            return { items: [], nextPage: null };
          });
          second.then(resolve);
        });
      }
      seen.push(await readCursor());
      return older(binding, kind, page);
    });
    seen.push(await readCursor());
    endOlder();
    await second;
    await db.close();
    return { result, seen };
  }

  it("keeps the finished state of the newer one when the older one fails", async () => {
    const { result, seen } = await overlap(
      async () => {
        throw new Error("Down");
      },
      () => {},
    );
    // The answer is about the repository, which the newer one has finished.
    expect(result.status).toBe("fresh");
    expect(result.cursors.map(({ status }) => status)).toEqual(["fresh", "fresh", "fresh"]);
    const fresh = { status: "fresh", next_page: 1, last_error: null };
    expect(seen).toEqual([fresh, fresh]);
  });

  it("does not call the older one a failure while the newer one still runs", async () => {
    const { result } = await overlap(
      async () => ({ items: [], nextPage: null }),
      () => {},
      true,
    );
    expect(result.status).toBe("syncing");
  });

  it("keeps the failure of the newer one, and saves what the older one read", async () => {
    const { result, seen } = await overlap(
      async (_binding, _kind, page) => ({
        items: FIXTURE_PAGES.pr[page - 1] ?? [],
        nextPage: page === 1 ? 2 : null,
      }),
      () => {
        throw new Error("Down");
      },
    );
    expect(result).toMatchObject({ status: "stale", syncedItems: 2 });
    const stale = { status: "stale", next_page: 1, last_error: "Error" };
    expect(seen).toEqual([stale, stale, stale]);
  });
});
