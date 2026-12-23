import { AllowedDocumentMimeSchema } from "@kyron/contracts";

export interface DocumentBlobStorage {
  readonly bucket: string;
  ensurePrivateBucket?(): Promise<void>;
  uploadObject(params: {
    path: string;
    content: Buffer;
    mimeType: string;
  }): Promise<{ bucket: string; path: string }>;
  createSignedUrl(params: {
    path: string;
    expiresInSeconds?: number;
  }): Promise<{ signedUrl: string; expiresAt: string }>;
  deleteObject(params: { path: string }): Promise<void>;
}

export interface SupabaseDocumentStorageOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket?: string;
  fetchImpl?: typeof fetch;
}

const MAX_BUCKET_FILE_SIZE_BYTES = 512 * 1024;
const DEFAULT_SIGNED_URL_TTL_SECONDS = 300;
const MAX_SIGNED_URL_TTL_SECONDS = 900;
const STORAGE_TIMEOUT_MS = 15_000;

export function buildDocumentStoragePath(
  projectId: string,
  documentId: string,
  revisionNumber: number,
  filename: string,
): string {
  const safeName = filename.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${projectId}/${documentId}/r${revisionNumber}/${safeName}`;
}

function encodeStoragePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Server-side Supabase Storage adapter backed by a PRIVATE bucket.
 * Must ONLY be instantiated on the API server with a server-side service-role/secret key
 * and called AFTER PostgreSQL RLS verifies project access.
 */
export function createSupabaseDocumentStorage(
  options: SupabaseDocumentStorageOptions,
): DocumentBlobStorage {
  const baseUrl = options.supabaseUrl.replace(/\/+$/, "");
  const bucket = options.bucket?.trim() || "kyron-documents";
  const fetchFn = options.fetchImpl ?? fetch;

  const authHeaders = () => ({
    authorization: `Bearer ${options.serviceRoleKey}`,
    apikey: options.serviceRoleKey,
  });

  return {
    bucket,

    async ensurePrivateBucket(): Promise<void> {
      const res = await fetchFn(`${baseUrl}/storage/v1/bucket`, {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: bucket,
          name: bucket,
          public: false,
          file_size_limit: MAX_BUCKET_FILE_SIZE_BYTES,
          allowed_mime_types: [...AllowedDocumentMimeSchema.options],
        }),
        signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
      });
      if (res.ok) return;
      const detail = await res.text().catch(() => "");
      const alreadyExists =
        res.status === 409 || (res.status === 400 && /already exists/i.test(detail));
      if (!alreadyExists) {
        throw new Error(`Failed to ensure Supabase private bucket '${bucket}' (${res.status})`);
      }
      // Verify the pre-existing bucket is strictly private (fail closed if public).
      const checkRes = await fetchFn(`${baseUrl}/storage/v1/bucket/${encodeURIComponent(bucket)}`, {
        method: "GET",
        headers: authHeaders(),
        signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
      });
      if (!checkRes.ok) {
        throw new Error(
          `Failed to verify privacy of existing Supabase bucket '${bucket}' (${checkRes.status})`,
        );
      }
      const meta = (await checkRes.json()) as { public?: unknown };
      if (meta.public !== false) {
        throw new Error(
          `Refusing to use public Supabase Storage bucket '${bucket}' for private documents`,
        );
      }
    },

    async uploadObject(params: {
      path: string;
      content: Buffer;
      mimeType: string;
    }): Promise<{ bucket: string; path: string }> {
      const encoded = encodeStoragePath(params.path);
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encoded}`,
        {
          method: "POST",
          headers: {
            ...authHeaders(),
            "content-type": params.mimeType,
            "x-upsert": "false",
          },
          body: new Uint8Array(params.content),
          signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
        },
      );
      if (!res.ok) {
        throw new Error(`Supabase Storage upload failed for '${params.path}' (${res.status})`);
      }
      return { bucket, path: params.path };
    },

    async createSignedUrl(params: {
      path: string;
      expiresInSeconds?: number;
    }): Promise<{ signedUrl: string; expiresAt: string }> {
      const ttl = Math.max(
        30,
        Math.min(
          MAX_SIGNED_URL_TTL_SECONDS,
          params.expiresInSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS,
        ),
      );
      const encoded = encodeStoragePath(params.path);
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encoded}`,
        {
          method: "POST",
          headers: {
            ...authHeaders(),
            "content-type": "application/json",
          },
          body: JSON.stringify({ expiresIn: ttl }),
          signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
        },
      );
      if (!res.ok) {
        throw new Error(`Supabase Storage signed URL failed for '${params.path}' (${res.status})`);
      }
      const data = (await res.json()) as { signedURL?: string; signedUrl?: string };
      const rawPath = data.signedURL ?? data.signedUrl;
      if (!rawPath) {
        throw new Error("Supabase Storage did not return a signedURL");
      }
      const signedUrl = rawPath.startsWith("http")
        ? rawPath
        : `${baseUrl}/storage/v1${rawPath.startsWith("/") ? "" : "/"}${rawPath}`;
      return {
        signedUrl,
        expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      };
    },

    async deleteObject(params: { path: string }): Promise<void> {
      const res = await fetchFn(`${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}`, {
        method: "DELETE",
        headers: {
          ...authHeaders(),
          "content-type": "application/json",
        },
        body: JSON.stringify({ prefixes: [params.path] }),
        signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Supabase Storage delete failed for '${params.path}' (${res.status})`);
      }
    },
  };
}
