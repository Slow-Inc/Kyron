import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import { applyMigrations, openUserAccount } from "@kyron/database";
import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.ts";
import {
  createSupabaseAuthVerifier,
  issueSessionToken,
  resolveRequestActor,
  signProviderIdentity,
  verifyProviderSignature,
  verifySessionToken,
} from "./auth.ts";

const SECRET = "unit-test-secret-0123456789abcdef";

function fakeRequest(headers: Record<string, string | undefined>): FastifyRequest {
  return { headers } as unknown as FastifyRequest;
}

describe("apps/api auth token & provider signature verification", () => {
  it("does not sign anyone in by email alone where people have passwords", async () => {
    const db = new PGlite();
    await applyMigrations(db);
    await db.exec(
      "INSERT INTO users (id, email, display_name) VALUES ('user-1', 'lead@example.com', 'Lead')",
    );
    const signIn = async (
      supabaseAuthVerifier?: { verifyAccessToken: () => Promise<null> },
      KYRON_ENV = "development",
    ) => {
      const config = parseApiConfig({ KYRON_ENV, KYRON_SESSION_SECRET: SECRET });
      const app = buildApp(config, { db, supabaseAuthVerifier });
      const payload = { email: "lead@example.com" };
      const res = await app.inject({ method: "POST", url: "/api/v1/auth/session", payload });
      await app.close();
      return res.statusCode;
    };
    expect(await signIn()).toBe(200);
    expect(await signIn({ verifyAccessToken: async () => null })).toBe(403);
    expect(await signIn(undefined, "production"), "also before Supabase is set up").toBe(403);
    await db.close();
  });

  it("issues and verifies a valid session token and enforces exact exp <= nowMs boundary", () => {
    const issuedAt = 1_700_000_000_000;
    const token = issueSessionToken("user-1", SECRET, 60_000, issuedAt);

    expect(verifySessionToken(token, SECRET, issuedAt)).toEqual({ userId: "user-1" });
    expect(verifySessionToken(token, SECRET, issuedAt + 59_999)).toEqual({ userId: "user-1" });
    expect(verifySessionToken(token, SECRET, issuedAt + 60_000)).toBeNull();
    expect(verifySessionToken(token, SECRET, issuedAt + 60_001)).toBeNull();
  });

  it("rejects wrong secret, tampered payload/signature, and malformed tokens", () => {
    const issuedAt = 1_700_000_000_000;
    const token = issueSessionToken("user-1", SECRET, 60_000, issuedAt);
    const [encoded, sig] = token.split(".");

    expect(verifySessionToken(token, "wrong-secret-0123456789abcdef", issuedAt)).toBeNull();
    expect(verifySessionToken(`${encoded}.tampered`, SECRET, issuedAt)).toBeNull();
    expect(verifySessionToken(`${encoded}x.${sig}`, SECRET, issuedAt)).toBeNull();
    expect(verifySessionToken("not-a-jwt-token", SECRET, issuedAt)).toBeNull();
    expect(verifySessionToken("a.b.c", SECRET, issuedAt)).toBeNull();
    expect(verifySessionToken(".", SECRET, issuedAt)).toBeNull();
  });

  it("validates HMAC provider signatures and rejects unsigned or forged provider headers", async () => {
    const db = new PGlite();
    await applyMigrations(db);
    await db.exec(`
      INSERT INTO users (id, email, display_name) VALUES ('user-1', 'u1@example.com', 'User One');
      INSERT INTO user_identities (id, user_id, provider, external_id, verified_at)
      VALUES ('ident-1', 'user-1', 'discord', 'disc-42', now());
    `);

    try {
      const validSig = signProviderIdentity("discord", "disc-42", SECRET);
      expect(verifyProviderSignature("discord", "disc-42", validSig, SECRET)).toBe(true);
      expect(verifyProviderSignature("discord", "disc-99", validSig, SECRET)).toBe(false);
      expect(verifyProviderSignature("discord", "disc-42", validSig, "other-secret")).toBe(false);
      expect(verifyProviderSignature("discord", "disc-42", "", SECRET)).toBe(false);

      // Unsigned provider headers must fail closed.
      const unsigned = await resolveRequestActor(
        fakeRequest({ "x-kyron-provider": "discord", "x-kyron-external-id": "disc-42" }),
        db,
        SECRET,
      );
      expect(unsigned).toBeNull();

      // Wrong signature must fail closed.
      const forged = await resolveRequestActor(
        fakeRequest({
          "x-kyron-provider": "discord",
          "x-kyron-external-id": "disc-42",
          "x-kyron-provider-signature": "forged-sig",
        }),
        db,
        SECRET,
      );
      expect(forged).toBeNull();

      // Valid HMAC-signed provider headers resolve the linked user.
      const signed = await resolveRequestActor(
        fakeRequest({
          "x-kyron-provider": "discord",
          "x-kyron-external-id": "disc-42",
          "x-kyron-provider-signature": validSig,
        }),
        db,
        SECRET,
      );
      expect(signed).toEqual({ userId: "user-1", channel: "discord" });

      // Valid Bearer token resolves web channel.
      const token = issueSessionToken("user-1", SECRET, 60_000);
      const web = await resolveRequestActor(
        fakeRequest({ authorization: `Bearer ${token}` }),
        db,
        SECRET,
      );
      expect(web).toEqual({ userId: "user-1", channel: "web" });
    } finally {
      await db.close();
    }
  });

  it("verifies Supabase Auth JWTs via /auth/v1/user, rejects anonymous/invalid tokens, and exchanges valid tokens in production mode", async () => {
    const db = new PGlite();
    await applyMigrations(db);
    await db.exec(`
      INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
      INSERT INTO users (id, email, display_name) VALUES ('user-1', 'u1@example.com', 'User One');
      INSERT INTO projects (id, workspace_id, slug, name) VALUES ('proj-1', 'ws-1', 'p1', 'Project One');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
      VALUES ('mem-1', 'ws-1', 'proj-1', 'user-1', 'owner');
    `);

    const supabaseSettings = { mailer_autoconfirm: false, disable_signup: false };
    const verifier = createSupabaseAuthVerifier({
      supabaseUrl: "https://example.supabase.co/",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: async (url, init) => {
        if (String(url).endsWith("/auth/v1/settings")) return Response.json(supabaseSettings);
        const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
        if (auth === "Bearer hdr.valid.sig") {
          return new Response(
            JSON.stringify({
              id: "supa-u1",
              email: "U1@Example.com",
              email_confirmed_at: "2026-12-20T00:00:00.000Z",
              is_anonymous: false,
            }),
            { status: 200 },
          );
        }
        if (auth === "Bearer hdr.unconfirmed.sig") {
          return new Response(
            JSON.stringify({
              id: "supa-u1-unconfirmed",
              email: "u1@example.com",
              email_confirmed_at: null,
              is_anonymous: false,
            }),
            { status: 200 },
          );
        }
        if (auth === "Bearer hdr.anon.sig") {
          return new Response(
            JSON.stringify({
              id: "supa-anon",
              email: "anon@example.com",
              email_confirmed_at: "2026-12-20T00:00:00.000Z",
              is_anonymous: true,
            }),
            { status: 200 },
          );
        }
        if (auth === "Bearer hdr.unprovisioned.sig") {
          return new Response(
            JSON.stringify({
              id: "supa-u2",
              email: "stranger@example.com",
              email_confirmed_at: "2026-12-20T00:00:00.000Z",
              user_metadata: { full_name: " Somchai\n\u202e D ", name: "x" },
              is_anonymous: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ message: "Invalid JWT" }), { status: 401 });
      },
    });

    const config = parseApiConfig({
      KYRON_ENV: "production",
      KYRON_SESSION_SECRET: SECRET,
    });
    const app = buildApp(config, {
      db,
      sessionSecret: SECRET,
      supabaseAuthVerifier: verifier,
    });

    try {
      // Anonymous, unconfirmed-email, and invalid Supabase tokens fail closed.
      expect(await verifier.verifyAccessToken("hdr.anon.sig")).toBeNull();
      expect(await verifier.verifyAccessToken("hdr.unconfirmed.sig")).toBeNull();
      expect(await verifier.verifyAccessToken("hdr.invalid.sig")).toBeNull();

      // Direct 3-part Supabase Bearer JWT resolves the provisioned KYRON user.
      const directActor = await resolveRequestActor(
        fakeRequest({ authorization: "Bearer hdr.valid.sig" }),
        db,
        SECRET,
        verifier,
      );
      expect(directActor).toEqual({ userId: "user-1", channel: "web" });

      // Direct 3-part Supabase Bearer JWT works end-to-end through buildApp routes.
      const directHttpRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { authorization: "Bearer hdr.valid.sig" },
      });
      expect(directHttpRes.statusCode).toBe(200);

      // Unconfirmed email fails closed on direct HTTP route too (401).
      const unconfirmedHttpRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { authorization: "Bearer hdr.unconfirmed.sig" },
      });
      expect(unconfirmedHttpRes.statusCode).toBe(401);

      // Token exchange works even in production mode (where seeded /auth/session is 403).
      const exchangeOk = await app.inject({
        method: "POST",
        url: "/api/v1/auth/supabase/session",
        headers: { authorization: "Bearer hdr.valid.sig" },
      });
      expect(exchangeOk.statusCode).toBe(200);
      const { token } = exchangeOk.json() as { token: string };
      expect(token).toBeTruthy();

      const projectsRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(projectsRes.statusCode).toBe(200);

      // An invalid token is refused.
      const exchangeBad = await app.inject({
        method: "POST",
        url: "/api/v1/auth/supabase/session",
        payload: { accessToken: "hdr.invalid.sig" },
      });
      expect(exchangeBad.statusCode).toBe(401);

      // A new person gets an account without a project.
      const signUp = () =>
        app.inject({
          method: "POST",
          url: "/api/v1/auth/supabase/session",
          payload: { accessToken: "hdr.unprovisioned.sig" },
        });
      const first = (await signUp()).json();
      expect(first.user).toMatchObject({ email: "stranger@example.com", displayName: "Somchai D" });
      const seen = await app.inject({
        method: "GET",
        url: "/api/v1/projects",
        headers: { authorization: `Bearer ${first.token}` },
      });
      expect(seen.json().projects).toEqual([]);
      expect((await signUp()).json().user.id).toBe(first.user.id);

      // The account that a manager made is used, and it takes the name of the person once.
      await db.exec(
        `INSERT INTO users (id, email, display_name) VALUES ('user-9', 'invited@example.com', 'invited')`,
      );
      const open = (name: string) => openUserAccount(db, "invited@example.com", name);
      expect(await open("")).toMatchObject({ id: "user-9", displayName: "invited" });
      expect(await open("Invited Person")).toMatchObject({
        id: "user-9",
        displayName: "Invited Person",
      });
      expect(await open("Somebody else")).toMatchObject({ displayName: "Invited Person" });
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("trusts no Supabase email when Supabase takes registrations without confirming them", async () => {
    const verify = async (settings: unknown, status = 200) => {
      const verifier = createSupabaseAuthVerifier({
        supabaseUrl: "https://example.supabase.co",
        publishableKey: "sb_publishable_test_key",
        fetchImpl: async (url) =>
          String(url).endsWith("/settings")
            ? Response.json(settings, { status })
            : Response.json({
                id: "supa-u1",
                email: "u1@example.com",
                email_confirmed_at: "2026-12-20T00:00:00.000Z",
              }),
      });
      return (await verifier.verifyAccessToken("hdr.valid.sig")) !== null;
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verify({ mailer_autoconfirm: false, disable_signup: false })).toBe(true);
    expect(await verify({ mailer_autoconfirm: true, disable_signup: true })).toBe(true);
    expect(await verify({ mailer_autoconfirm: true, disable_signup: false })).toBe(false);
    expect(await verify({})).toBe(false);
    expect(await verify({}, 500)).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
    // People who registered meanwhile look like people who confirmed their email.
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Remove users"));
  });
});
