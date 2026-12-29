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

const emailIdentity = (email = "u1@example.com") => [
  { provider: "email", identity_data: { email, email_verified: true } },
];

/** Whether KYRON trusts a user of Supabase with these identities, and with these settings there. */
const verifyWith = async (
  identities: unknown,
  settings: unknown = { mailer_autoconfirm: false, disable_signup: false },
  status = 200,
  created_at = "2026-12-19T00:00:00.000Z",
) => {
  const verifier = createSupabaseAuthVerifier({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_test_key",
    fetchImpl: async (url) =>
      String(url).endsWith("/settings")
        ? Response.json(settings, { status })
        : Response.json({
            id: "supa-u1",
            email: "u1@example.com",
            created_at,
            email_confirmed_at: "2026-12-20T00:00:00.000Z",
            identities,
          }),
  });
  return (await verifier.verifyAccessToken("hdr.valid.sig")) !== null;
};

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
              identities: emailIdentity(),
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
              identities: emailIdentity(),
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
              identities: emailIdentity(),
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
              identities: emailIdentity("stranger@example.com"),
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
    const verify = (settings: unknown, status?: number) =>
      verifyWith(emailIdentity(), settings, status);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verify({ mailer_autoconfirm: false, disable_signup: false })).toBe(true);
    // Another service can still join its account to one that exists, also without sign-ups.
    expect(await verify({ mailer_autoconfirm: true, disable_signup: true })).toBe(false);
    expect(await verify({ mailer_autoconfirm: true, disable_signup: false })).toBe(false);
    expect(await verify({})).toBe(false);
    expect(log).toHaveBeenCalledTimes(3);
    // A wrong key locks everybody out, so the log has to say that as well.
    expect(await verify({}, 500)).toBe(false);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("SUPABASE_PUBLISHABLE_KEY"));
    // People who registered meanwhile look like people who confirmed their email.
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Remove users"));

    // Settings request failing at the network layer also fails closed.
    const networkFailVerifier = createSupabaseAuthVerifier({
      supabaseUrl: "https://example.supabase.co",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: async (url) => {
        if (String(url).endsWith("/settings")) throw new Error("network down");
        return Response.json({
          id: "supa-u1",
          email: "u1@example.com",
          email_confirmed_at: "2026-12-20T00:00:00.000Z",
          identities: emailIdentity(),
        });
      },
    });
    expect(await networkFailVerifier.verifyAccessToken("hdr.valid.sig")).toBeNull();
  });

  it("asks for the settings of Supabase at every sign-in", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let isConfirming = true;
    const verifier = createSupabaseAuthVerifier({
      supabaseUrl: "https://example.supabase.co",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: async (url) =>
        Response.json(
          String(url).endsWith("/settings")
            ? { mailer_autoconfirm: !isConfirming }
            : {
                id: "supa-u1",
                email: "u1@example.com",
                email_confirmed_at: "2026-12-20T00:00:00.000Z",
                identities: emailIdentity(),
              },
        ),
    });
    expect(await verifier.verifyAccessToken("hdr.valid.sig")).not.toBeNull();
    isConfirming = false;
    expect(await verifier.verifyAccessToken("hdr.valid.sig")).toBeNull();
  });

  it.each([
    [{ name: " Somchai " }, "Somchai"],
    [{ full_name: " ", name: "Somchai" }, "Somchai"],
    [{ full_name: "\u{1f600}".repeat(81) }, "\u{1f600}".repeat(80)],
    [undefined, ""],
  ])("reads the name of a person from %o", async (user_metadata, displayName) => {
    const verifier = createSupabaseAuthVerifier({
      supabaseUrl: "https://example.supabase.co",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: async (url) =>
        Response.json(
          String(url).endsWith("/settings")
            ? { mailer_autoconfirm: false }
            : {
                id: "supa-u1",
                email: "u1@example.com",
                email_confirmed_at: "2026-12-20T00:00:00.000Z",
                identities: emailIdentity(),
                user_metadata,
              },
        ),
    });
    expect(await verifier.verifyAccessToken("hdr.valid.sig")).toMatchObject({ displayName });
  });

  it("trusts an email from Microsoft only when Microsoft says who owns it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    log.mockClear();
    const verify = (identities: unknown) => verifyWith(identities);
    const proof = { email: "u1@example.com", email_verified: true };
    const google = { provider: "google", identity_data: proof };
    const microsoft = (xms_edov?: unknown) => ({
      provider: "azure",
      identity_data: { ...proof, custom_claims: { xms_edov } },
    });
    expect(await verify([google])).toBe(true);
    for (const owned of [true, "1", "true"]) expect(await verify([microsoft(owned)])).toBe(true);
    expect(log).not.toHaveBeenCalled();
    for (const unknown of [undefined, false, "0", 1]) {
      expect(await verify([microsoft(unknown)])).toBe(false);
    }
    expect(await verify([{ provider: "azure" }])).toBe(false);
    // Then making the email the main one would not help, so the log must not ask for that.
    const denied = { ...proof, email_verified: false, custom_claims: { xms_edov: false } };
    expect(await verify([{ provider: "azure", identity_data: denied }])).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toContain("main email");
    // Somebody may have joined the account of another person this way.
    expect(await verify([google, microsoft()])).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("xms_edov"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("supa-u1"));
    expect(JSON.stringify(log.mock.calls)).not.toContain("u1@example.com");
  });

  it.each(["google", "azure", "github", "discord"])(
    "trusts an email only when %s says that it is the one of the person",
    async (provider) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      log.mockClear();
      const service = (email?: unknown, email_verified?: unknown) => ({
        provider,
        identity_data: { email, email_verified, custom_claims: { xms_edov: true } },
      });
      expect(await verifyWith([service("U1@Example.com", true)])).toBe(true);
      expect(log).not.toHaveBeenCalled();
      for (const doubtful of [
        service("other@example.com", true),
        service("u1@example.com", false),
        service("u1@example.com"),
        service(undefined, true),
      ]) {
        expect(await verifyWith([doubtful])).toBe(false);
        // A password does not take the doubt away.
        expect(await verifyWith([...emailIdentity(), doubtful])).toBe(false);
      }
      expect(log).toHaveBeenCalledWith(expect.stringContaining("main email"));
      expect(JSON.stringify(log.mock.calls)).not.toContain("example.com");
    },
  );

  it("trusts an email with a password only when the person or an administrator confirmed it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    log.mockClear();
    const verify = (identity_data: unknown, createdAt?: string) =>
      verifyWith([{ provider: "email", identity_data }], undefined, 200, createdAt);
    // Supabase calls the email of a user unverified when an administrator adds the user, and
    // confirms it in the same moment.
    const added = { email: "u1@example.com", email_verified: false };
    expect(await verify(added, "2026-12-19T23:59:59.950Z")).toBe(true);
    expect(log).not.toHaveBeenCalled();
    for (const createdAt of ["2026-12-19T23:59:58.000Z", "2026-12-20T00:01:00.000Z", "never"]) {
      expect(await verify(added, createdAt), createdAt).toBe(false);
    }
    const sameMoment = "2026-12-20T00:00:00.000Z";
    expect(await verify({ email: "other@example.com" }, sameMoment)).toBe(false);
    expect(await verify(undefined, sameMoment)).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Nobody confirmed"));
    expect(JSON.stringify(log.mock.calls)).not.toContain("example.com");
  });

  it("trusts no email from a service that KYRON does not offer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const verify = (identities: unknown) => verifyWith(identities);
    expect(await verify(emailIdentity())).toBe(true);
    log.mockClear();
    for (const provider of ["slack", "sso:1b2c", "phone", undefined]) {
      expect(await verify([{ provider }])).toBe(false);
      expect(await verify([{ provider: "email" }, { provider }])).toBe(false);
    }
    for (const missing of [undefined, null, [], {}, [null]]) {
      expect(await verify(missing)).toBe(false);
    }
    expect(log).toHaveBeenCalledTimes(13);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("supa-u1"));
  });

  it("accepts a verified Discord identity and rejects an unverified one", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    log.mockClear();
    expect(
      await verifyWith([
        { provider: "discord", identity_data: { email: "u1@example.com", email_verified: true } },
      ]),
    ).toBe(true);
    expect(log).not.toHaveBeenCalled();

    expect(
      await verifyWith([
        { provider: "discord", identity_data: { email: "u1@example.com", email_verified: false } },
      ]),
    ).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Discord"));
  });
});
