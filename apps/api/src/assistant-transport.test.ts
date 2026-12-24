import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { OpenCodeSessionTransport } from "@kyron/opencode-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { selectAssistantTransport } from "./assistant-transport.ts";

const scripted: OpenCodeSessionTransport = {
  createSession: async () => ({ id: "scripted" }),
  prompt: async () => ({ text: "scripted" }),
  abortSession: async () => true,
  deleteSession: async () => {},
};

afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs `use` with settings for a local stand-in that answers every request the same way. */
async function withServer(
  status: number,
  use: (settings: { OPENCODE_BASE_URL: string; OPENCODE_SERVICE_AUTH: string }) => Promise<void>,
) {
  const server = createServer((_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "ses_real" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await use({
      OPENCODE_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      OPENCODE_SERVICE_AUTH: "synthetic-runtime-password-0123456789",
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const mustNotBeUsed = () => {
  throw new Error("Scripted answers must not be used");
};
const createSession = (transport: OpenCodeSessionTransport | undefined) =>
  transport?.createSession(
    { title: "t", allowTools: [], grantToken: "g" },
    AbortSignal.timeout(5_000),
  );

describe("#104: who answers KYRON questions", () => {
  it("uses scripted answers only in development", () => {
    expect(selectAssistantTransport({ KYRON_ENV: "development" }, () => scripted)).toBe(scripted);
    expect(selectAssistantTransport({ KYRON_ENV: "production" }, () => scripted)).toBeUndefined();
    expect(selectAssistantTransport({ KYRON_ENV: "test" }, () => scripted)).toBeUndefined();
  });

  it.each(["development", "production"] as const)(
    "asks the configured server in %s",
    async (mode) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      await withServer(200, async (settings) => {
        const transport = selectAssistantTransport({ KYRON_ENV: mode, ...settings }, mustNotBeUsed);
        expect(await createSession(transport)).toEqual({ id: "ses_real" });
      });
    },
  );

  it("logs why the configured server failed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await withServer(500, async (settings) => {
      const transport = selectAssistantTransport(
        { KYRON_ENV: "production", ...settings },
        mustNotBeUsed,
      );
      await expect(createSession(transport)).rejects.toThrow();
    });
    expect(warn.mock.calls).toEqual([["OpenCode create session failed (HTTP 500)"]]);
  });
});
