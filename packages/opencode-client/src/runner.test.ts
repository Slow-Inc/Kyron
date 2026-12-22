import { describe, expect, it } from "vitest";
import { GrantStore, type RunGrantScope } from "./grants.ts";
import {
  AssistantCancelledError,
  AssistantTimeoutError,
  type OpenCodeSessionTransport,
  runScopedAssistant,
} from "./runner.ts";

const SCOPE_ALPHA: RunGrantScope = {
  tenantId: "ws-1",
  projectId: "proj-alpha",
  actorUserId: "user-lead",
  conversationId: "conv-1",
  policyVersion: 1,
};

const SCOPE_BETA: RunGrantScope = {
  tenantId: "ws-1",
  projectId: "proj-beta",
  actorUserId: "user-other",
  conversationId: "conv-2",
  policyVersion: 1,
};

describe("P3-01 (#37): Scoped OpenCode Go runner, expiring grants, cancel/timeout & tool limits", () => {
  it("runs concurrent prompts with isolated sessions and revokes grants on completion", async () => {
    const grants = new GrantStore();
    const issuedTokens: string[] = [];
    const createdSessions: string[] = [];
    const deletedSessions: string[] = [];
    let seq = 0;

    const transport: OpenCodeSessionTransport = {
      async createSession({ grantToken }) {
        const id = `sess-${++seq}`;
        createdSessions.push(id);
        issuedTokens.push(grantToken);
        return { id };
      },
      async prompt({ sessionID, providerID, modelID, variant, text }) {
        expect(providerID).toBe("opencode-go");
        expect(modelID).toBe("deepseek-v4.1-flash");
        expect(variant).toBe("low");
        return { text: `${sessionID}:${text}` };
      },
      async abortSession() {
        return true;
      },
      async deleteSession(sessionID) {
        deletedSessions.push(sessionID);
      },
    };

    const [resA, resB] = await Promise.all([
      runScopedAssistant({ transport, grants, scope: SCOPE_ALPHA, prompt: "alpha status" }),
      runScopedAssistant({ transport, grants, scope: SCOPE_BETA, prompt: "beta status" }),
    ]);

    expect(resA.sessionID).not.toBe(resB.sessionID);
    expect(resA.model).toBe("opencode-go/deepseek-v4.1-flash");
    expect(deletedSessions.sort()).toEqual(createdSessions.sort());
    for (const token of issuedTokens) {
      expect(grants.consumeToolCall(token)).toEqual({ ok: false, reason: "revoked" });
    }
  });

  it("enforces expiring grant lifetime and bounded tool call limit", () => {
    let now = 1_000_000;
    const grants = new GrantStore(() => now);
    const grant = grants.issue(SCOPE_ALPHA, { ttlMs: 10_000, maxToolCalls: 2 });

    expect(grants.consumeToolCall(grant.token)).toMatchObject({ ok: true, remainingCalls: 1 });
    expect(grants.consumeToolCall(grant.token)).toMatchObject({ ok: true, remainingCalls: 0 });
    expect(grants.consumeToolCall(grant.token)).toEqual({
      ok: false,
      reason: "tool_limit_exceeded",
    });

    const expiring = grants.issue(SCOPE_ALPHA, { ttlMs: 5_000, maxToolCalls: 8 });
    now += 5_000;
    expect(grants.consumeToolCall(expiring.token)).toEqual({ ok: false, reason: "expired" });
  });

  it("stops further access, aborts, and deletes session on external cancel", async () => {
    const grants = new GrantStore();
    const controller = new AbortController();
    let activeToken = "";
    const aborted: string[] = [];
    const deleted: string[] = [];

    const transport: OpenCodeSessionTransport = {
      async createSession({ grantToken }) {
        activeToken = grantToken;
        return { id: "sess-cancel" };
      },
      async prompt(_input, signal) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          controller.abort();
        });
      },
      async abortSession(sessionID) {
        aborted.push(sessionID);
        return true;
      },
      async deleteSession(sessionID) {
        deleted.push(sessionID);
      },
    };

    await expect(
      runScopedAssistant({
        transport,
        grants,
        scope: SCOPE_ALPHA,
        prompt: "slow question",
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(AssistantCancelledError);

    expect(aborted).toEqual(["sess-cancel"]);
    expect(deleted).toEqual(["sess-cancel"]);
    expect(grants.consumeToolCall(activeToken)).toEqual({ ok: false, reason: "revoked" });
  });

  it("stops further access, aborts, and deletes session on timeout", async () => {
    const grants = new GrantStore();
    let activeToken = "";
    const aborted: string[] = [];
    const deleted: string[] = [];

    const transport: OpenCodeSessionTransport = {
      async createSession({ grantToken }) {
        activeToken = grantToken;
        return { id: "sess-timeout" };
      },
      async prompt(_input, signal) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
      async abortSession(sessionID) {
        aborted.push(sessionID);
        return true;
      },
      async deleteSession(sessionID) {
        deleted.push(sessionID);
      },
    };

    await expect(
      runScopedAssistant({
        transport,
        grants,
        scope: SCOPE_ALPHA,
        prompt: "hanging question",
        timeoutMs: 30,
      }),
    ).rejects.toBeInstanceOf(AssistantTimeoutError);

    expect(aborted).toEqual(["sess-timeout"]);
    expect(deleted).toEqual(["sess-timeout"]);
    expect(grants.consumeToolCall(activeToken)).toEqual({ ok: false, reason: "revoked" });
  });

  it("times out and cleans up even when a transport ignores AbortSignal", async () => {
    const grants = new GrantStore();
    const aborted: string[] = [];
    const deleted: string[] = [];

    const transport: OpenCodeSessionTransport = {
      async createSession() {
        return { id: "sess-hung" };
      },
      async prompt() {
        // Deliberately ignore AbortSignal and never resolve.
        return new Promise(() => {});
      },
      async abortSession(sessionID) {
        aborted.push(sessionID);
        return true;
      },
      async deleteSession(sessionID) {
        deleted.push(sessionID);
      },
    };

    await expect(
      runScopedAssistant({
        transport,
        grants,
        scope: SCOPE_ALPHA,
        prompt: "non-cooperating transport",
        timeoutMs: 30,
      }),
    ).rejects.toBeInstanceOf(AssistantTimeoutError);

    expect(aborted).toEqual(["sess-hung"]);
    expect(deleted).toEqual(["sess-hung"]);
  });

  it("cleans up a late-resolving createSession after timeout", async () => {
    const grants = new GrantStore();
    const aborted: string[] = [];
    const deleted: string[] = [];
    let resolveLateSession!: (value: { id: string }) => void;

    const transport: OpenCodeSessionTransport = {
      async createSession() {
        return new Promise<{ id: string }>((resolve) => {
          resolveLateSession = resolve;
        });
      },
      async prompt() {
        return { text: "unused" };
      },
      async abortSession(sessionID) {
        aborted.push(sessionID);
        return true;
      },
      async deleteSession(sessionID) {
        deleted.push(sessionID);
      },
    };

    await expect(
      runScopedAssistant({
        transport,
        grants,
        scope: SCOPE_ALPHA,
        prompt: "slow session create",
        timeoutMs: 25,
      }),
    ).rejects.toBeInstanceOf(AssistantTimeoutError);

    resolveLateSession({ id: "sess-late" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(aborted).toEqual(["sess-late"]);
    expect(deleted).toEqual(["sess-late"]);
  });
});
