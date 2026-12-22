import { randomBytes, randomUUID } from "node:crypto";

export interface RunGrantScope {
  tenantId: string;
  projectId: string;
  actorUserId: string;
  conversationId: string;
  policyVersion: number;
}

export interface IssuedGrant {
  grantId: string;
  token: string;
  scope: RunGrantScope;
  expiresAtMs: number;
  maxToolCalls: number;
}

export type GrantDenialReason = "invalid" | "revoked" | "expired" | "tool_limit_exceeded";

export type ConsumeToolCallResult =
  | { ok: true; scope: RunGrantScope; remainingCalls: number }
  | { ok: false; reason: GrantDenialReason };

interface StoredGrant extends IssuedGrant {
  toolCallsUsed: number;
  revoked: boolean;
}

export class GrantStore {
  private readonly grants = new Map<string, StoredGrant>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private pruneExpired(): void {
    const nowMs = this.now();
    for (const [token, grant] of this.grants.entries()) {
      if (nowMs >= grant.expiresAtMs) {
        this.grants.delete(token);
      }
    }
  }

  issue(
    scope: RunGrantScope,
    options: { ttlMs?: number; maxToolCalls?: number } = {},
  ): IssuedGrant {
    this.pruneExpired();
    const ttlMs = options.ttlMs ?? 45_000;
    const maxToolCalls = options.maxToolCalls ?? 8;
    const token = randomBytes(24).toString("base64url");
    const grant: StoredGrant = {
      grantId: `grant-${randomUUID()}`,
      token,
      scope: { ...scope },
      expiresAtMs: this.now() + ttlMs,
      maxToolCalls,
      toolCallsUsed: 0,
      revoked: false,
    };
    this.grants.set(token, grant);
    return {
      grantId: grant.grantId,
      token: grant.token,
      scope: { ...grant.scope },
      expiresAtMs: grant.expiresAtMs,
      maxToolCalls: grant.maxToolCalls,
    };
  }

  consumeToolCall(token: string): ConsumeToolCallResult {
    const grant = this.grants.get(token);
    if (!grant) {
      this.pruneExpired();
      return { ok: false, reason: "invalid" };
    }
    if (grant.revoked) return { ok: false, reason: "revoked" };
    if (this.now() >= grant.expiresAtMs) {
      this.grants.delete(token);
      return { ok: false, reason: "expired" };
    }
    if (grant.toolCallsUsed >= grant.maxToolCalls) {
      return { ok: false, reason: "tool_limit_exceeded" };
    }
    grant.toolCallsUsed += 1;
    return {
      ok: true,
      scope: { ...grant.scope },
      remainingCalls: grant.maxToolCalls - grant.toolCallsUsed,
    };
  }

  revoke(token: string): void {
    const grant = this.grants.get(token);
    if (grant) grant.revoked = true;
  }
}
