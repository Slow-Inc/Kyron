import type { OpenCodeSessionTransport } from "./runner.ts";

export interface OpenCodeHttpTransportOptions {
  /** Address of the isolated OpenCode server. */
  baseUrl: string;
  /** The server's OPENCODE_SERVER_PASSWORD. */
  password: string;
  /** Receives a message that is safe to log: no address, prompt, or provider detail. */
  onFailure?: (message: string) => void;
}

const CREATE_TIMEOUT_MS = 10_000;

/** The error names an OpenCode answer can carry. Any other text could be provider detail. */
const ERROR_NAMES = new Set<unknown>([
  "APIError",
  "ContentFilterError",
  "ContextOverflowError",
  "MessageAbortedError",
  "MessageOutputLengthError",
  "ProviderAuthError",
  "StructuredOutputError",
  "UnknownError",
]);

type Operation = "create session" | "prompt" | "abort session" | "delete session";

/** Talks to the session API of OpenCode 1.18.15, the version pinned in docs/VERSIONS.md. */
export function createOpenCodeHttpTransport(
  options: OpenCodeHttpTransportOptions,
): OpenCodeSessionTransport {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const authorization = `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`;

  function fail(operation: Operation, reason: string): Error {
    const message = `OpenCode ${operation} failed (${reason})`;
    options.onFailure?.(message);
    return new Error(message);
  }

  /** Rethrows the abort. A timeout is reported because it can hide a fault; a cancel is not. */
  function rethrowIfAborted(operation: Operation, signal: AbortSignal): void {
    if (!signal.aborted) return;
    if ((signal.reason as Error | undefined)?.name === "TimeoutError") fail(operation, "timed out");
    throw signal.reason;
  }

  async function call(
    operation: Operation,
    method: "POST" | "DELETE",
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { authorization, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect would send project evidence to another address.
        redirect: "error",
        signal,
      });
    } catch {
      rethrowIfAborted(operation, signal);
      throw fail(operation, "unreachable");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw fail(operation, `HTTP ${response.status}`);
    }
    try {
      return await response.json();
    } catch {
      rethrowIfAborted(operation, signal);
      throw fail(operation, "invalid response");
    }
  }

  const sessionPath = (sessionID: string) => `/session/${encodeURIComponent(sessionID)}`;

  return {
    async createSession({ title, allowTools }) {
      // The run's grant cannot be bound to an OpenCode session yet, so no tool may be opened.
      if (allowTools.length > 0) throw new Error("OpenCode tools are not supported");
      // Not tied to the run's signal: the runner needs the ID to delete a session created too late.
      const signal = AbortSignal.timeout(CREATE_TIMEOUT_MS);
      const session = (await call("create session", "POST", "/session", signal, {
        title,
        permission: [{ permission: "*", pattern: "*", action: "deny" }],
      })) as { id?: unknown } | null;
      if (typeof session?.id !== "string" || !session.id) {
        throw fail("create session", "invalid response");
      }
      return { id: session.id };
    },

    async prompt({ sessionID, providerID, modelID, variant, text }, signal) {
      const message = (await call("prompt", "POST", `${sessionPath(sessionID)}/message`, signal, {
        model: { providerID, modelID },
        variant,
        parts: [{ type: "text", text }],
      })) as { info?: { error?: { name?: unknown } }; parts?: unknown } | null;

      // OpenCode answers 200 even when the provider failed.
      const error = message?.info?.error;
      if (error) {
        throw fail("prompt", ERROR_NAMES.has(error.name) ? String(error.name) : "provider error");
      }
      if (!message?.info || !Array.isArray(message.parts)) throw fail("prompt", "invalid response");
      const parts = message.parts as { type?: unknown; text?: unknown }[];
      return {
        text: parts
          .filter((part) => part?.type === "text" && typeof part.text === "string")
          .map((part) => part.text)
          .join(""),
      };
    },

    async abortSession(sessionID, signal) {
      return (
        (await call("abort session", "POST", `${sessionPath(sessionID)}/abort`, signal)) === true
      );
    },

    async deleteSession(sessionID, signal) {
      await call("delete session", "DELETE", sessionPath(sessionID), signal);
    },
  };
}
