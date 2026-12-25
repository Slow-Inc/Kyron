import { afterEach, describe, expect, it, vi } from "vitest";
import { createShutdown, runtimeSettings } from "../scripts/opencode-runtime-settings.mts";

const valid = {
  OPENCODE_GO_API_KEY: "synthetic-provider-key",
  OPENCODE_SERVICE_AUTH: "synthetic-runtime-password-0123456789",
  OPENCODE_BASE_URL: "http://127.0.0.1:4096",
};

describe("#104: settings of `bun run dev:ai`", () => {
  it("accepts an address on this computer", () => {
    const expected = {
      key: valid.OPENCODE_GO_API_KEY,
      password: valid.OPENCODE_SERVICE_AUTH,
      port: 4096,
    };
    expect(runtimeSettings(valid)).toEqual(expected);
    expect(runtimeSettings({ ...valid, OPENCODE_BASE_URL: "http://localhost:4096" })).toEqual(
      expected,
    );
  });

  it.each([
    ["no key", "OPENCODE_GO_API_KEY", ""],
    ["a line break in the key", "OPENCODE_GO_API_KEY", "synthetic-provider\nkey"],
    ["a short password", "OPENCODE_SERVICE_AUTH", "short-password"],
    [
      "a password that Bun and Node.js read differently",
      "OPENCODE_SERVICE_AUTH",
      `${valid.OPENCODE_SERVICE_AUTH}$abc`,
    ],
    ["no address", "OPENCODE_BASE_URL", undefined],
    ["another computer", "OPENCODE_BASE_URL", "http://192.0.2.10:4096"],
    ["an address the server does not listen on", "OPENCODE_BASE_URL", "http://[::1]:4096"],
    ["no port", "OPENCODE_BASE_URL", "http://localhost"],
    ["https, which the server does not speak", "OPENCODE_BASE_URL", "https://127.0.0.1:4096"],
    ["text that is not an address", "OPENCODE_BASE_URL", "not an address"],
    ["a path", "OPENCODE_BASE_URL", "http://127.0.0.1:4096/api"],
    ["a query", "OPENCODE_BASE_URL", "http://127.0.0.1:4096?x=1"],
    ["a sign-in in the address", "OPENCODE_BASE_URL", "http://user:embedded-secret@127.0.0.1:4096"],
  ])("refuses %s without printing the value", (_name, field, value) => {
    let message = "";
    try {
      runtimeSettings({ ...valid, [field]: value });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(field);
    if (value) expect(message).not.toContain(value);
    expect(message).not.toContain("embedded-secret");
  });
});

describe("#104: stopping `bun run dev:ai`", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs every cleanup and still exits when one fails", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const events: string[] = [];
    const shutdown = createShutdown((code) => events.push(`exit ${code}`));
    shutdown.onCleanup(async () => {
      throw new Error("folder is locked");
    });
    // A program can reject with anything, even with nothing.
    for (const reason of [undefined, null, "text", Object.create(null)]) {
      shutdown.onCleanup(() => Promise.reject(reason));
    }
    shutdown.onCleanup(async () => {
      events.push("last cleanup");
    });

    await shutdown.stop(0);

    expect(events).toEqual(["last cleanup", "exit 0"]);
    expect(report.mock.calls.flat()).toEqual([
      "Cleanup failed: folder is locked",
      "Cleanup failed: undefined",
      "Cleanup failed: null",
      "Cleanup failed: text",
      "Cleanup failed: unknown reason",
    ]);
  });

  it("cleans up once and exits only after that, however often it is asked", async () => {
    const events: string[] = [];
    let finishCleanup = () => {};
    const shutdown = createShutdown((code) => events.push(`exit ${code}`));
    shutdown.onCleanup(async () => {
      events.push("cleanup started");
      await new Promise<void>((resolve) => {
        finishCleanup = resolve;
      });
      events.push("folder deleted");
    });
    expect(shutdown.isStopping()).toBe(false);

    const first = shutdown.stop(0);
    const second = shutdown.stop(1);
    expect(shutdown.isStopping()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual(["cleanup started"]);

    finishCleanup();
    await Promise.all([first, second]);
    expect(events).toEqual(["cleanup started", "folder deleted", "exit 0"]);
  });
});
