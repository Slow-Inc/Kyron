import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { DocumentRevision } from "@kyron/contracts";
import { applyMigrations } from "@kyron/database";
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

describe("P4-01 (#42): Private versioned document uploads, source locators & unsafe file rejection", () => {
  it("opens permitted revisions with immutable source locators and rejects unsafe files, viewers, cross-project & revoked downloads", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-documents-secret-0123456789ab",
    });
    const app = buildApp(config, { db, sessionSecret: "test-docs-secret-0123456789" });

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

      // 1. Upload revision 1 and revision 2 of an architecture note.
      const rev1Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "Auth Architecture",
          filename: "auth-v1.md",
          mimeType: "text/markdown",
          content: "# Auth v1\nUse polling for change detection.",
        },
      });
      expect(rev1Res.statusCode).toBe(201);
      const { revision: rev1 } = rev1Res.json() as {
        revision: { id: string; documentId: string; revisionNumber: number; sourceLocator: string };
      };
      expect(rev1.revisionNumber).toBe(1);
      expect(rev1.sourceLocator).toBe(
        `kyron://projects/proj-alpha/documents/${rev1.documentId}/revisions/1`,
      );

      const rev2Res = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          documentId: rev1.documentId,
          title: "Auth Architecture",
          filename: "auth-v2.md",
          mimeType: "text/markdown",
          content: "# Auth v2\nSwitch to signed webhooks to cut latency.",
        },
      });
      expect(rev2Res.statusCode).toBe(201);
      const { revision: rev2 } = rev2Res.json() as {
        revision: { id: string; revisionNumber: number; sourceLocator: string };
      };
      expect(rev2.revisionNumber).toBe(2);

      // 2. Permitted project viewer can open revision 2 with its source locator.
      const openRes = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev2.id}`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(openRes.statusCode).toBe(200);
      expect(openRes.json()).toMatchObject({
        revision: {
          id: rev2.id,
          sourceLocator: rev2.sourceLocator,
          content: "# Auth v2\nSwitch to signed webhooks to cut latency.",
        },
      });

      // 3. Reject unsafe files (executable, html, path traversal, backslash/NUL, bad MIME, empty, >512 KiB) with 400.
      for (const bad of [
        { filename: "payload.exe", mimeType: "text/plain", content: "mz" },
        { filename: "xss.html", mimeType: "text/markdown", content: "<script>alert(1)</script>" },
        { filename: "../secret.md", mimeType: "text/markdown", content: "traversal" },
        { filename: "dir\\secret.md", mimeType: "text/markdown", content: "backslash" },
        { filename: "null\0byte.md", mimeType: "text/markdown", content: "nul" },
        { filename: "note.md", mimeType: "application/x-msdownload", content: "bad mime" },
        { filename: "empty.md", mimeType: "text/markdown", content: "" },
        { filename: "huge.txt", mimeType: "text/plain", content: "a".repeat(512 * 1024 + 1) },
      ]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/projects/proj-alpha/documents/revisions",
          headers: { authorization: `Bearer ${leadToken}` },
          payload: { title: "Bad", ...bad },
        });
        expect(res.statusCode).toBe(400);
      }

      // 3b. Accept allowed .txt, .json, and .pdf uploads.
      for (const good of [
        { title: "Notes", filename: "notes.txt", mimeType: "text/plain", content: "plain note" },
        {
          title: "Config",
          filename: "config.json",
          mimeType: "application/json",
          content: '{"ok":true}',
        },
        {
          title: "Spec PDF",
          filename: "spec.pdf",
          mimeType: "application/pdf",
          content: "%PDF-1.4",
        },
      ]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/projects/proj-alpha/documents/revisions",
          headers: { authorization: `Bearer ${leadToken}` },
          payload: good,
        });
        expect(res.statusCode).toBe(201);
      }

      // 4. Reject viewer uploads (403) and cross-project downloads (403).
      const viewerUpload = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: {
          title: "Viewer Note",
          filename: "note.md",
          mimeType: "text/markdown",
          content: "blocked",
        },
      });
      expect(viewerUpload.statusCode).toBe(403);

      const crossDownload = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev2.id}`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossDownload.statusCode).toBe(403);

      // 4b. Viewer and cross-project user get 403 (not 404) when attempting to revoke.
      const viewerRevoke = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev1.id}/revoke`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerRevoke.statusCode).toBe(403);

      const crossRevoke = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev1.id}/revoke`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossRevoke.statusCode).toBe(403);

      // 5. Revoking revision 1 immediately blocks opening it (403).
      const revokeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev1.id}/revoke`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);

      const openRevoked = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${rev1.id}`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(openRevoked.statusCode).toBe(403);

      // 6. GET /documents/revisions returns only active revisions, supports documentId filter,
      // rejects repeated query params with 400, and denies non-members with 403.
      const listActiveRes = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions?documentId=${rev1.documentId}`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(listActiveRes.statusCode).toBe(200);
      const { revisions: activeRevisions } = listActiveRes.json() as {
        revisions: Array<{ id: string; status: string }>;
      };
      expect(activeRevisions.map((r) => r.id)).toEqual([rev2.id]);
      expect(activeRevisions[0]?.status).toBe("active");

      const listCrossRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(listCrossRes.statusCode).toBe(403);

      const listRepeatedDocIdRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/revisions?documentId=a&documentId=b",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(listRepeatedDocIdRes.statusCode).toBe(400);

      // 7. DB immutability trigger blocks modifying content/sha256 on document_revisions.
      await expect(
        db.query("UPDATE document_revisions SET content = 'tampered' WHERE id = $1", [rev2.id]),
      ).rejects.toThrow(/immutable/i);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("uploads document blobs to private storage, issues short-lived signed URLs only after RLS check, and deletes blobs on revoke", async () => {
    const db = await createSeededDb();
    const storedObjects = new Map<string, { content: string; mimeType: string }>();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-documents-storage-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-documents-storage-secret-0123456789",
      documentStorage: {
        bucket: "kyron-documents",
        async uploadObject({ path, content, mimeType }) {
          storedObjects.set(path, { content: content.toString("utf8"), mimeType });
          return { bucket: "kyron-documents", path };
        },
        async createSignedUrl({ path, expiresInSeconds = 300 }) {
          if (!storedObjects.has(path)) throw new Error("Object not found");
          return {
            signedUrl: `https://example.supabase.co/storage/v1/object/sign/kyron-documents/${path}?ttl=${expiresInSeconds}`,
            expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
          };
        },
        async deleteObject({ path }) {
          storedObjects.delete(path);
        },
      },
    });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      return (res.json() as { token: string }).token;
    }

    try {
      const leadToken = await login("lead@example.com");
      const viewerToken = await login("viewer@example.com");
      const otherToken = await login("other@example.com");

      const uploadRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "Private Spec",
          filename: "private-spec.md",
          mimeType: "text/markdown",
          content: "# Confidential spec",
        },
      });
      expect(uploadRes.statusCode).toBe(201);
      const { revision } = uploadRes.json() as { revision: DocumentRevision };
      expect(storedObjects.size).toBe(1);

      // Authorized viewer in proj-alpha gets a short-lived signed URL.
      const viewerSigned = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${revision.id}/signed-url`,
        headers: { authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerSigned.statusCode).toBe(200);
      const signedBody = viewerSigned.json() as {
        signedUrl: string;
        bucket: string;
        sourceLocator: string;
      };
      expect(signedBody.bucket).toBe("kyron-documents");
      expect(signedBody.signedUrl).toContain("ttl=300");
      expect(signedBody.sourceLocator).toBe(revision.sourceLocator);

      // Outsider in proj-beta is blocked (403) before signing.
      const outsiderSigned = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${revision.id}/signed-url`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(outsiderSigned.statusCode).toBe(403);

      // Revoking removes the object from storage and immediately blocks signed URLs (403).
      const revokeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${revision.id}/revoke`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokeRes.statusCode).toBe(200);
      expect(storedObjects.size).toBe(0);

      const revokedSigned = await app.inject({
        method: "GET",
        url: `/api/v1/projects/proj-alpha/documents/revisions/${revision.id}/signed-url`,
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(revokedSigned.statusCode).toBe(403);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("revokes the DB revision if private storage upload fails so no orphan active revision remains", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-documents-storage-fail-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-documents-storage-fail-0123456789",
      documentStorage: {
        bucket: "kyron-documents",
        async uploadObject() {
          throw new Error("Storage outage");
        },
        async createSignedUrl() {
          throw new Error("unreachable");
        },
        async deleteObject() {},
      },
    });
    try {
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email: "lead@example.com" },
      });
      const leadToken = (loginRes.json() as { token: string }).token;

      const failedUpload = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
        payload: {
          title: "Failing Storage Spec",
          filename: "fail-spec.md",
          mimeType: "text/markdown",
          content: "# Should rollback",
        },
      });
      expect(failedUpload.statusCode).toBe(500);

      const listRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/revisions",
        headers: { authorization: `Bearer ${leadToken}` },
      });
      expect(listRes.statusCode).toBe(200);
      expect((listRes.json() as { revisions: unknown[] }).revisions).toHaveLength(0);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
