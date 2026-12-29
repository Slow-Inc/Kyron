import { createHmac, timingSafeEqual } from "node:crypto";
import {
  MAX_DISPLAY_NAME_LENGTH,
  type ProviderId,
  ProviderIdSchema,
  SIGN_IN_PROVIDER_IDS,
  type SignInProviderId,
} from "@kyron/contracts";
import { findUserByEmail, resolveUserByIdentity, type SqlExecutor } from "@kyron/database";
import type { FastifyRequest } from "fastify";

export interface SupabaseUser {
  id: string;
  email: string;
  /** What the person calls themselves. Only a label, because anybody can choose any name. */
  displayName: string;
}

export interface SupabaseAuthVerifier {
  verifyAccessToken(accessToken: string): Promise<SupabaseUser | null>;
}

export interface SupabaseAuthVerifierOptions {
  supabaseUrl: string;
  publishableKey: string;
  fetchImpl?: typeof fetch;
}

function readDisplayName(metadata: unknown): string {
  const { full_name, name } = (metadata ?? {}) as { full_name?: unknown; name?: unknown };
  const chosen = [full_name, name].find((value) => typeof value === "string" && value.trim());
  // Control and direction characters could make a name look like another text.
  const text = String(chosen ?? "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ");
  return [...text.trim()].slice(0, MAX_DISPLAY_NAME_LENGTH).join("").trim();
}

const SIGN_IN_SERVICES: unknown[] = ["email", ...SIGN_IN_PROVIDER_IDS];
const SIGN_IN_PROVIDER_LABELS: Record<SignInProviderId, string> = {
  google: "Google",
  azure: "Microsoft",
  github: "GitHub",
  discord: "Discord",
};
const SIGN_IN_PROVIDER_LIST = (() => {
  const names = SIGN_IN_PROVIDER_IDS.map((id) => SIGN_IN_PROVIDER_LABELS[id]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names.join("");
})();

interface ConfirmedUser {
  email: string;
  created_at?: unknown;
  email_confirmed_at: string;
}

/**
 * Says why the confirmed email of a Supabase user does not prove who the person is, or null.
 * Whoever joined an account in a doubtful way can also have given it a password, so one doubtful
 * identity counts whichever way the person signs in.
 */
function findEmailDoubt(user: ConfirmedUser, identities: unknown): string | null {
  if (!Array.isArray(identities) || identities.length === 0) {
    return "Supabase did not say how this user signs in.";
  }
  // Supabase takes the email of some other services as confirmed without asking them.
  if (!identities.every((identity) => SIGN_IN_SERVICES.includes(identity?.provider))) {
    return "The user also signs in with a service that KYRON does not offer.";
  }
  // Supabase takes an email from Microsoft as confirmed unless Microsoft says otherwise, which it
  // only does with this claim. In some organizations an administrator can write any email there.
  const isUnproven = identities.some(({ provider, identity_data }) => {
    const isOwned = identity_data?.custom_claims?.xms_edov;
    return provider === "azure" && isOwned !== true && isOwned !== "1" && isOwned !== "true";
  });
  if (isUnproven) {
    return "Microsoft did not confirm that the email belongs to the person. The app registration in Microsoft Entra needs the claim xms_edov.";
  }
  // Supabase confirms a user once, for any reason, and keeps that when an identity changes. So
  // each identity has to prove the email itself.
  const doubtful = identities.find(({ provider, identity_data }) => {
    const theirs = identity_data?.email;
    if (typeof theirs !== "string" || theirs.trim().toLowerCase() !== user.email) return true;
    if (identity_data.email_verified === true) return false;
    // Supabase does not write this down for a user that an administrator adds as confirmed.
    return provider !== "email" || !isConfirmedAtCreation(user);
  });
  if (!doubtful) return null;
  return doubtful.provider === "email"
    ? "Nobody confirmed the email that belongs to the password."
    : `The email is not the confirmed main email of the person at ${SIGN_IN_PROVIDER_LIST}.`;
}

/** While Confirm email is on, only an administrator adds a password user as confirmed at once. */
function isConfirmedAtCreation({ created_at, email_confirmed_at }: ConfirmedUser): boolean {
  return Math.abs(Date.parse(email_confirmed_at) - Date.parse(String(created_at))) < 1_000;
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

  const readSettings = async (): Promise<{ mailer_autoconfirm?: unknown } | null> => {
    try {
      const res = await fetchFn(`${baseUrl}/auth/v1/settings`, {
        headers: { apikey: options.publishableKey },
        signal: AbortSignal.timeout(5_000),
      });
      return res.ok ? ((await res.json()) as { mailer_autoconfirm?: unknown }) : null;
    } catch {
      return null;
    }
  };

  /**
   * An account belongs to whoever confirms its email. When Supabase skips that step, a confirmed
   * email proves nothing, so no Supabase sign-in counts. Turning sign-ups off does not help,
   * because Supabase then still joins the account of another service to one with the same email.
   */
  const confirmsEmails = async (): Promise<boolean> => {
    const settings = await readSettings();
    if (!settings) {
      console.error(
        "Supabase sign-in is refused, because Supabase did not give its settings. Check SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY, and whether Supabase is available.",
      );
      return false;
    }
    if (settings.mailer_autoconfirm !== false) {
      console.error(
        "Supabase sign-in is refused, because Confirm email is off. Remove users that signed up or got another way to sign in meanwhile, then turn it on. The runbook explains it under Sign-in and registration.",
      );
      return false;
    }
    return true;
  };

  return {
    async verifyAccessToken(accessToken: string): Promise<SupabaseUser | null> {
      const token = accessToken.trim();
      if (!token) return null;
      try {
        if (!(await confirmsEmails())) return null;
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
          created_at?: unknown;
          email_confirmed_at?: unknown;
          is_anonymous?: unknown;
          user_metadata?: unknown;
          identities?: unknown;
        };
        if (data.is_anonymous === true) return null;
        if (typeof data.id !== "string" || !data.id.trim()) return null;
        if (typeof data.email !== "string" || !data.email.trim()) return null;
        if (typeof data.email_confirmed_at !== "string" || !data.email_confirmed_at.trim()) {
          return null;
        }
        const email = data.email.trim().toLowerCase();
        const doubt = findEmailDoubt(
          { email, created_at: data.created_at, email_confirmed_at: data.email_confirmed_at },
          data.identities,
        );
        if (doubt) {
          console.error(
            `The sign-in of Supabase user ${data.id} is refused. ${doubt} The runbook explains it under Sign-in and registration.`,
          );
          return null;
        }
        return {
          id: data.id.trim(),
          email,
          displayName: readDisplayName(data.user_metadata),
        };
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
