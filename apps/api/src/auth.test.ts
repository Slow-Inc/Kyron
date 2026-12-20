import { PGlite } from "@electric-sql/pglite";
import { applyMigrations } from "@kyron/database";
import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import {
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
      INSERT INTO user_identities (id, user_id, provider, external_id)
      VALUES ('ident-1', 'user-1', 'discord', 'disc-42');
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
});
