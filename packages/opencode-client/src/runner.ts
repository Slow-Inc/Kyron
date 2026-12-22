import type { GrantStore, IssuedGrant, RunGrantScope } from "./grants.ts";

export const DEFAULT_GO_MODEL_ID = "deepseek-v4.1-flash";
export const DEFAULT_GO_VARIANT = "low";

export class AssistantCancelledError extends Error {
  constructor(message = "Assistant run was cancelled") {
    super(message);
    this.name = "AssistantCancelledError";
  }
}

export class AssistantTimeoutError extends Error {
  constructor(message = "Assistant run timed out") {
    super(message);
    this.name = "AssistantTimeoutError";
  }
}

export interface OpenCodeSessionTransport {
  createSession(
    input: { title: string; allowTools: readonly string[]; grantToken: string },
    signal: AbortSignal,
  ): Promise<{ id: string }>;
  prompt(
    input: {
      sessionID: string;
      providerID: "opencode-go";
      modelID: string;
      variant?: string;
      text: string;
    },
    signal: AbortSignal,
  ): Promise<{ text: string }>;
  abortSession(sessionID: string, signal: AbortSignal): Promise<boolean>;
  deleteSession(sessionID: string, signal: AbortSignal): Promise<void>;
}

export interface RunScopedAssistantInput {
  transport: OpenCodeSessionTransport;
  grants: GrantStore;
  scope: RunGrantScope;
  prompt: string;
  allowTools?: readonly string[];
  modelID?: string;
  variant?: string;
  timeoutMs?: number;
  maxToolCalls?: number;
  signal?: AbortSignal;
  onGrantIssued?: (grant: IssuedGrant) => void;
}

export interface RunScopedAssistantResult {
  text: string;
  sessionID: string;
  grantId: string;
  model: string;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export async function runScopedAssistant(
  input: RunScopedAssistantInput,
): Promise<RunScopedAssistantResult> {
  const timeoutMs = input.timeoutMs ?? 45_000;
  const modelID = input.modelID ?? DEFAULT_GO_MODEL_ID;
  const variant = input.variant ?? DEFAULT_GO_VARIANT;

  if (input.signal?.aborted) {
    throw new AssistantCancelledError();
  }

  const grant = input.grants.issue(input.scope, {
    ttlMs: timeoutMs,
    maxToolCalls: input.maxToolCalls ?? 8,
  });
  input.onGrantIssued?.(grant);

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal;

  let sessionID: string | null = null;

  const onAbort = () => {
    input.grants.revoke(grant.token);
  };
  combinedSignal.addEventListener("abort", onAbort, { once: true });

  try {
    const createPromise = input.transport.createSession(
      {
        title: `kyron:${input.scope.projectId}:${input.scope.conversationId}`,
        allowTools: input.allowTools ?? [],
        grantToken: grant.token,
      },
      combinedSignal,
    );
    // If abort/timeout fires while createSession is in flight and it later resolves, still clean up the remote session.
    void createPromise
      .then((lateSession) => {
        if (combinedSignal.aborted && sessionID === null) {
          void input.transport
            .abortSession(lateSession.id, AbortSignal.timeout(3_000))
            .catch(() => false);
          void input.transport
            .deleteSession(lateSession.id, AbortSignal.timeout(3_000))
            .catch(() => {});
        }
      })
      .catch(() => {});

    const session = await raceWithAbort(createPromise, combinedSignal);
    sessionID = session.id;

    const response = await raceWithAbort(
      input.transport.prompt(
        {
          sessionID,
          providerID: "opencode-go",
          modelID,
          variant,
          text: input.prompt,
        },
        combinedSignal,
      ),
      combinedSignal,
    );

    if (combinedSignal.aborted) {
      throw input.signal?.aborted ? new AssistantCancelledError() : new AssistantTimeoutError();
    }

    return {
      text: response.text,
      sessionID,
      grantId: grant.grantId,
      model: `opencode-go/${modelID}`,
    };
  } catch (error) {
    input.grants.revoke(grant.token);
    if (sessionID && combinedSignal.aborted) {
      await input.transport.abortSession(sessionID, AbortSignal.timeout(3_000)).catch(() => false);
    }
    if (input.signal?.aborted) {
      throw new AssistantCancelledError();
    }
    if (timeoutSignal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
      throw new AssistantTimeoutError();
    }
    throw error;
  } finally {
    combinedSignal.removeEventListener("abort", onAbort);
    input.grants.revoke(grant.token);
    if (sessionID) {
      await input.transport.deleteSession(sessionID, AbortSignal.timeout(3_000)).catch(() => {});
    }
  }
}
