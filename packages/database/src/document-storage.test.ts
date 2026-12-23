import { describe, expect, it } from "vitest";
import { buildDocumentStoragePath, createSupabaseDocumentStorage } from "./document-storage.ts";

describe("Supabase private document storage adapter", () => {
  it("builds project-scoped immutable storage paths", () => {
    expect(buildDocumentStoragePath("proj-alpha", "doc-1", 2, "api spec (v2).md")).toBe(
      "proj-alpha/doc-1/r2/api_spec__v2_.md",
    );
  });

  it("creates private bucket idempotently, uploads immutably, issues short-lived signed URLs, and deletes objects", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers });

      if (url.endsWith("/storage/v1/bucket") && method === "POST") {
        return new Response(JSON.stringify({ message: "Already exists" }), { status: 409 });
      }
      if (url.endsWith("/storage/v1/bucket/kyron-documents") && method === "GET") {
        return new Response(JSON.stringify({ id: "kyron-documents", public: false }), {
          status: 200,
        });
      }
      if (url.includes("/storage/v1/object/sign/")) {
        return new Response(
          JSON.stringify({
            signedURL: "/object/sign/kyron-documents/proj-alpha/doc-1/r1/spec.md?token=abc123",
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Key: "kyron-documents/proj-alpha/doc-1/r1/spec.md" }), {
        status: 200,
      });
    };

    const storage = createSupabaseDocumentStorage({
      supabaseUrl: "https://example.supabase.co/",
      serviceRoleKey: "test-secret-key",
      bucket: "kyron-documents",
      fetchImpl: fakeFetch,
    });

    await storage.ensurePrivateBucket?.();
    const uploaded = await storage.uploadObject({
      path: "proj-alpha/doc-1/r1/spec.md",
      content: Buffer.from("# Spec", "utf8"),
      mimeType: "text/markdown",
    });
    expect(uploaded).toEqual({
      bucket: "kyron-documents",
      path: "proj-alpha/doc-1/r1/spec.md",
    });
    expect(calls[2]?.headers["x-upsert"]).toBe("false");
    expect(calls[2]?.headers.authorization).toBe("Bearer test-secret-key");

    const signed = await storage.createSignedUrl({
      path: "proj-alpha/doc-1/r1/spec.md",
      expiresInSeconds: 180,
    });
    expect(signed.signedUrl).toBe(
      "https://example.supabase.co/storage/v1/object/sign/kyron-documents/proj-alpha/doc-1/r1/spec.md?token=abc123",
    );

    await storage.deleteObject({ path: "proj-alpha/doc-1/r1/spec.md" });
    expect(calls[4]?.method).toBe("DELETE");
  });

  it("refuses a pre-existing public bucket on 409 (fail-closed)", async () => {
    const publicBucketStorage = createSupabaseDocumentStorage({
      supabaseUrl: "https://example.supabase.co",
      serviceRoleKey: "test-secret-key",
      bucket: "kyron-documents",
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (init?.method === "POST" && url.endsWith("/storage/v1/bucket")) {
          return new Response(JSON.stringify({ message: "Already exists" }), { status: 409 });
        }
        return new Response(JSON.stringify({ id: "kyron-documents", public: true }), {
          status: 200,
        });
      },
    });
    await expect(publicBucketStorage.ensurePrivateBucket?.()).rejects.toThrow(/public/i);
  });

  it("throws on non-OK storage responses and missing signedURL", async () => {
    const failStorage = createSupabaseDocumentStorage({
      supabaseUrl: "https://example.supabase.co",
      serviceRoleKey: "test-secret-key",
      fetchImpl: async () => new Response("Internal error", { status: 500 }),
    });

    await expect(failStorage.ensurePrivateBucket?.()).rejects.toThrow(/500/);
    await expect(
      failStorage.uploadObject({
        path: "proj-alpha/doc-1/r1/spec.md",
        content: Buffer.from("hello"),
        mimeType: "text/plain",
      }),
    ).rejects.toThrow(/500/);
    await expect(
      failStorage.createSignedUrl({ path: "proj-alpha/doc-1/r1/spec.md" }),
    ).rejects.toThrow(/500/);
    await expect(failStorage.deleteObject({ path: "proj-alpha/doc-1/r1/spec.md" })).rejects.toThrow(
      /500/,
    );

    const missingUrlStorage = createSupabaseDocumentStorage({
      supabaseUrl: "https://example.supabase.co",
      serviceRoleKey: "test-secret-key",
      fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
    });
    await expect(
      missingUrlStorage.createSignedUrl({ path: "proj-alpha/doc-1/r1/spec.md" }),
    ).rejects.toThrow(/signedURL/);
  });
});
