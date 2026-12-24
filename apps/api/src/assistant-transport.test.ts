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
      const server = createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: "ses_real" }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const transport = selectAssistantTransport(
          {
            KYRON_ENV: mode,
            OPENCODE_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
            OPENCODE_SERVICE_AUTH: "synthetic-runtime-password-0123456789",
          },
          () => {
            throw new Error("Scripted answers must not be used");
          },
        );
        const session = await transport?.createSession(
          { title: "t", allowTools: [], grantToken: "g" },
          AbortSignal.timeout(5_000),
        );
        expect(session).toEqual({ id: "ses_real" });
      } finally {
        server.close();
        server.closeAllConnections();
      }
    },
  );
});
