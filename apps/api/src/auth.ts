import { createHmac, timingSafeEqual } from "node:crypto";
import { type ProviderId, ProviderIdSchema } from "@kyron/contracts";
import { resolveUserByIdentity, type SqlExecutor } from "@kyron/database";
import type { FastifyRequest } from "fastify";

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
): Promise<AuthenticatedActor | null> {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    const verified = verifySessionToken(token, secret);
    if (!verified) return null;
    return { userId: verified.userId, channel: "web" };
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
