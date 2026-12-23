import { createHmac, timingSafeEqual } from "node:crypto";
import { type ProviderId, ProviderIdSchema } from "@kyron/contracts";
import { findUserByEmail, resolveUserByIdentity, type SqlExecutor } from "@kyron/database";
import type { FastifyRequest } from "fastify";

export interface SupabaseAuthVerifier {
  verifyAccessToken(accessToken: string): Promise<{ id: string; email: string } | null>;
}

export interface SupabaseAuthVerifierOptions {
  supabaseUrl: string;
  publishableKey: string;
  fetchImpl?: typeof fetch;
}

/**
 * Verifies a Supabase Auth access token (ES256/RS256/HS256) against `/auth/v1/user`.
 * Rejects anonymous users, unverified/missing emails, and revoked/expired sessions (fail-closed).
 * Never reads `user_metadata` for authorization decisions.
 */
export function createSupabaseAuthVerifier(
  options: SupabaseAuthVerifierOptions,
): SupabaseAuthVerifier {
  const baseUrl = options.supabaseUrl.replace(/\/+$/, "");
  const fetchFn = options.fetchImpl ?? fetch;

  return {
    async verifyAccessToken(accessToken: string): Promise<{ id: string; email: string } | null> {
      const token = accessToken.trim();
      if (!token) return null;
      try {
        const res = await fetchFn(`${baseUrl}/auth/v1/user`, {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            apikey: options.publishableKey,
          },
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          id?: unknown;
          email?: unknown;
          email_confirmed_at?: unknown;
          is_anonymous?: unknown;
        };
        if (data.is_anonymous === true) return null;
        if (typeof data.id !== "string" || !data.id.trim()) return null;
        if (typeof data.email !== "string" || !data.email.trim()) return null;
        if (typeof data.email_confirmed_at !== "string" || !data.email_confirmed_at.trim()) {
          return null;
        }
        return { id: data.id.trim(), email: data.email.trim().toLowerCase() };
      } catch {
        return null;
      }
    },
  };
}

interface SessionPayload {
  sub: string;
  exp: number;
}

export interface AuthenticatedActor {
  userId: string;
  channel: "web" | ProviderId;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function sign(encodedPayload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(encodedPayload).digest();
}

export function issueSessionToken(
  userId: string,
  secret: string,
  ttlMs = 3_600_000,
  nowMs = Date.now(),
): string {
  const payload: SessionPayload = { sub: userId, exp: nowMs + ttlMs };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign(encoded, secret).toString("base64url");
  return `${encoded}.${signature}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): { userId: string } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sigB64] = parts;
  if (!encoded || !sigB64 || !BASE64URL_RE.test(sigB64)) return null;

  const expected = sign(encoded, secret);
  let actual: Buffer;
  try {
    actual = Buffer.from(sigB64, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (typeof parsed.sub !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= nowMs) return null;
    return { userId: parsed.sub };
  } catch {
    return null;
  }
}

export function signProviderIdentity(
  provider: ProviderId,
  externalId: string,
  secret: string,
): string {
  return sign(`provider:${provider}:${externalId}`, secret).toString("base64url");
}

export function verifyProviderSignature(
  provider: ProviderId,
  externalId: string,
  signature: string,
  secret: string,
): boolean {
  if (!signature || !BASE64URL_RE.test(signature)) return false;
  const expected = sign(`provider:${provider}:${externalId}`, secret);
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function resolveRequestActor(
  request: FastifyRequest,
  db: SqlExecutor,
  secret: string,
  supabaseAuthVerifier?: SupabaseAuthVerifier,
): Promise<AuthenticatedActor | null> {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    const verified = verifySessionToken(token, secret);
    if (verified) {
      return { userId: verified.userId, channel: "web" };
    }
    if (supabaseAuthVerifier && token.split(".").length === 3) {
      const supaUser = await supabaseAuthVerifier.verifyAccessToken(token);
      if (!supaUser) return null;
      const kyronUser = await findUserByEmail(db, supaUser.email);
      if (!kyronUser) return null;
      return { userId: kyronUser.id, channel: "web" };
    }
    return null;
  }

  const providerHeader = request.headers["x-kyron-provider"];
  const externalIdHeader = request.headers["x-kyron-external-id"];
  const signatureHeader = request.headers["x-kyron-provider-signature"];
  if (
    typeof providerHeader === "string" &&
    typeof externalIdHeader === "string" &&
    typeof signatureHeader === "string"
  ) {
    const providerResult = ProviderIdSchema.safeParse(providerHeader);
    const externalId = externalIdHeader.trim();
    const signature = signatureHeader.trim();
    if (!providerResult.success || !externalId || !signature) return null;
    if (!verifyProviderSignature(providerResult.data, externalId, signature, secret)) {
      return null;
    }
    const user = await resolveUserByIdentity(db, providerResult.data, externalId);
    if (!user) return null;
    return { userId: user.id, channel: providerResult.data };
  }

  return null;
}
