import { spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

// npm for Windows starts Bun with a script, which `spawn` cannot run. Bun tells where it is itself.
const runner = process.env.npm_execpath;
const bun = runner && /bunx?(\.exe)?$/.test(runner) ? runner.replace(/bunx/, "bun") : "bun";

async function findFreePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

const running: { stop: () => Promise<unknown> }[] = [];

/** Starts the program of the worker. Nothing listens at the address of its database. */
function run(settings: Record<string, string>) {
  const child = spawn(bun, [fileURLToPath(new URL("./start-worker.ts", import.meta.url))], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      KYRON_ENV: "test",
      DATABASE_URL: "postgres://user:hidden-password@127.0.0.1:1/db",
      ...settings,
    },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (text) => {
      output += text;
    });
  }
  const ended = once(child, "close").then(([code]) => code as number | null);
  const stop = () => {
    child.kill("SIGTERM");
    return ended;
  };
  running.push({ stop });
  return { ended, stop, readOutput: () => output };
}

afterEach(async () => {
  await Promise.all(running.splice(0).map(({ stop }) => stop()));
});

describe("the program of the worker", () => {
  it("stays up without its database and says so, takes its address alone, and stops", async () => {
    const port = await findFreePort();
    const worker = run({ WORKER_PORT: `${port}` });
    const read = () => fetch(`http://127.0.0.1:${port}/health`);
    const health = await vi.waitFor(
      async () => {
        const response = await read();
        const body = (await response.json()) as { failing: string[] };
        expect(body.failing).toContain("outbox");
        return { status: response.status, body };
      },
      { timeout: 15_000, interval: 100 },
    );
    expect(health).toEqual({
      status: 503,
      body: { status: "failing", failing: ["outbox", "database"], queues: [] },
    });

    const second = run({ WORKER_PORT: `${port}` });
    expect(await second.ended).toBe(1);
    expect(second.readOutput()).toContain("WORKER_PORT");

    const code = await worker.stop();
    // Windows has no signals, so there the process just ends.
    if (process.platform !== "win32") expect(code).toBe(0);
    await expect(read()).rejects.toThrow();
    expect(worker.readOutput()).not.toContain("hidden-password");
  });

  it("names the worker when a setting is wrong", async () => {
    const worker = run({ GITHUB_APP_ID: "9", GITHUB_APP_PRIVATE_KEY_PATH: "no-such-key.pem" });
    expect(await worker.ended).toBe(1);
    expect(worker.readOutput()).toContain("Invalid Worker configuration");
    expect(worker.readOutput()).toContain("GITHUB_APP_PRIVATE_KEY_PATH");
  });
});
