import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { DocumentSearchResponse } from "@kyron/contracts";
import { applyMigrations, searchDocumentPassages } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-viewer', 'viewer@example.com', 'Noi Viewer'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-viewer', 'viewer'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

describe("P4-02 (#43): Cross-revision hybrid passage search with embedding version, RLS & revocation", () => {
  it("returns passage-linked hybrid hits with embeddingVersion and excludes other projects and revoked revisions", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-doc-search-secret-0123456789a",
    });
    const app = buildApp(config, { db, sessionSecret: "test-search-secret-0123456789" });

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
      const viewerToken = await login("viewer@example.com");
      const otherToken = await login("other@example.com");

      // 1. Upload rev 1 & rev 2 in proj-alpha (including Thai + English passages).
      const rev1Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "Webhook Migration Spec",
          filename: "webhook-spec-v1.md",
          mimeType: "text/markdown",
          content: [
            "# Webhook Migration v1",
            "Initial rollout uses 5-minute polling for GitHub activity.",
            "หมายเหตุ: ระยะแรกใช้ polling ก่อนเปลี่ยนเป็น signed webhook",
          ].join("\n\n"),
        },
      });
      expect(rev1Res.statusCode).toBe(201);
      const { revision: rev1 } = rev1Res.json() as {
        revision: { id: string; documentId: string; sourceLocator: string };
      };

      const rev2Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          documentId: rev1.documentId,
          title: "Webhook Migration Spec",
          filename: "webhook-spec-v2.md",
          mimeType: "text/markdown",
          content: [
            "# Webhook Migration v2",
            "Switched to HMAC-SHA256 signed webhook verification for low-latency updates.",
            "สรุป: เปลี่ยนเป็น signed webhook เพื่อลดความล่าช้าช่วงปล่อยงาน",
          ].join("\n\n"),
        },
      });
      expect(rev2Res.statusCode).toBe(201);
      const { revision: rev2 } = rev2Res.json() as {
        revision: { id: string; sourceLocator: string };
      };

      // 2. Upload a private document with the same keyword in proj-beta.
      const betaRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-beta/documents/revisions",
        headers: { authorization: `Bearer ${otherToken}` },
        payload: {
          title: "Beacon Secret Webhook",
          filename: "beacon-secret.md",
          mimeType: "text/markdown",
          content: "SECRET_BEACON_TOKEN signed webhook confidential note in proj-beta.",
        },
      });
      expect(betaRes.statusCode).toBe(201);

      // 3. Viewer in proj-alpha searches across revisions without knowing filenames.
      const searchRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/search?q=signed%20webhook",
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(searchRes.statusCode).toBe(200);
      const searchBody = searchRes.json() as DocumentSearchResponse;
      // G4 defaults to lexical-only per docs/VERSIONS.md:325-327 until Phase 5 embedding gate passes.
      expect(searchBody.searchMode).toBe("lexical");
      expect(searchBody.embeddingVersion).toBe("lexical-only");
      expect(searchBody.hits.length).toBeGreaterThanOrEqual(2);

      // Hits come from both rev 1 and rev 2, link to exact passages, and NEVER include proj-beta.
      expect(new Set(searchBody.hits.map((h) => h.revisionNumber))).toEqual(new Set([1, 2]));
      for (const hit of searchBody.hits) {
        expect(hit.projectId).toBe("proj-alpha");
        expect(hit.passageLocator).toMatch(
          /^kyron:\/\/projects\/proj-alpha\/documents\/.+\/revisions\/[12]#p=\d+$/,
        );
        expect(hit.embeddingVersion).toBe("fixture-lexical-v1");
        expect(hit.vectorScore).toBe(0);
        expect(hit.hybridScore).toBeGreaterThan(0);
        expect(hit.snippet).not.toContain("SECRET_BEACON_TOKEN");
      }

      // 3b. documentId filter restricts hits to that document, and non-numeric limit returns 400.
      const filteredRes = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/search?q=signed%20webhook&documentId=${rev1.documentId}`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(filteredRes.statusCode).toBe(200);
      const filteredBody = filteredRes.json() as DocumentSearchResponse;
      expect(filteredBody.hits.length).toBeGreaterThanOrEqual(2);
      expect(filteredBody.hits.every((h) => h.documentId === rev1.documentId)).toBe(true);

      const badLimitRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/search?q=signed%20webhook&limit=5abc",
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(badLimitRes.statusCode).toBe(400);

      // 4. Thai query matches Thai passage in rev 2.
      const thaiSearchRes = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/search?q=${encodeURIComponent("ลดความล่าช้า")}`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(thaiSearchRes.statusCode).toBe(200);
      const thaiBody = thaiSearchRes.json() as DocumentSearchResponse;
      expect(thaiBody.hits.length).toBeGreaterThanOrEqual(1);
      expect(thaiBody.hits[0]?.revisionId).toBe(rev2.id);

      // 5. Revoke rev 1 -> rev 1 passages must NEVER appear in search results.
      const revokeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev1.id}/revoke`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);

      const postRevokeSearch = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/search?q=signed%20webhook",
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(postRevokeSearch.statusCode).toBe(200);
      const postRevokeBody = postRevokeSearch.json() as DocumentSearchResponse;
      expect(postRevokeBody.hits.length).toBeGreaterThanOrEqual(1);
      expect(postRevokeBody.hits.every((h) => h.revisionId === rev2.id)).toBe(true);
      expect(postRevokeBody.hits.some((h) => h.revisionId === rev1.id)).toBe(false);

      // 6. Cross-project user cannot search proj-alpha (403).
      const crossSearch = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/search?q=signed%20webhook",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossSearch.statusCode).toBe(403);

      // 7. Empty query rejected (400).
      const emptyQuery = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/search?q=%20%20",
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(emptyQuery.statusCode).toBe(400);

      // 8. Opt-in hybrid mode ignores mismatched embedding_version vectors (vectorScore = 0)
      // and computes non-zero vectorScore when embedding_version matches.
      const optInHybridMismatch = await searchDocumentPassages(db, "user-viewer", "proj-alpha", {
        query: "signed webhook",
        enableVectorSearch: true,
        embedder: {
          version: "other-model-v9",
          embed: async () => new Array(64).fill(0.1),
        },
      });
      expect(optInHybridMismatch.searchMode).toBe("hybrid");
      expect(optInHybridMismatch.embeddingVersion).toBe("other-model-v9");
      expect(optInHybridMismatch.hits.length).toBeGreaterThanOrEqual(1);
      expect(optInHybridMismatch.hits.every((h) => h.vectorScore === 0)).toBe(true);

      const optInHybridMatch = await searchDocumentPassages(db, "user-viewer", "proj-alpha", {
        query: "signed webhook",
        enableVectorSearch: true,
      });
      expect(optInHybridMatch.searchMode).toBe("hybrid");
      expect(optInHybridMatch.embeddingVersion).toBe("fixture-lexical-v1");
      expect(optInHybridMatch.hits.some((h) => h.vectorScore > 0)).toBe(true);

      // 9. asOf filter excludes revisions created after the requested timestamp.
      const beforeAll = await searchDocumentPassages(db, "user-viewer", "proj-alpha", {
        query: "signed webhook",
        asOf: "2020-01-01T00:00:00.000Z",
      });
      expect(beforeAll.hits).toHaveLength(0);

      const afterAll = await searchDocumentPassages(db, "user-viewer", "proj-alpha", {
        query: "signed webhook",
        asOf: "2099-01-01T00:00:00.000Z",
      });
      expect(afterAll.hits.length).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
