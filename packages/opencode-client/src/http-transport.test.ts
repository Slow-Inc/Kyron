import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GrantStore } from "./grants.ts";
import { createOpenCodeHttpTransport } from "./http-transport.ts";
import { AssistantCancelledError, AssistantTimeoutError, runScopedAssistant } from "./runner.ts";

const PASSWORD = "synthetic-runtime-password-0123456789";
const PROVIDER_DETAIL = "upstream rejected key oc_sk_synthetic";
const SCOPE = {
  tenantId: "ws-1",
  projectId: "proj-alpha",
  actorUserId: "user-lead",
  conversationId: "conv-1",
  policyVersion: 1,
};

interface Call {
  route: string;
  authorization: string | undefined;
  body: unknown;
}
type Reply = (res: ServerResponse) => void;

const json =
  (body: unknown, status = 200): Reply =>
  (res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

const closers: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) close();
});

/** A local stand-in for the OpenCode server that records what it is asked. */
async function startFakeOpenCode(overrides: Record<string, Reply> = {}) {
  const calls: Call[] = [];
  const replies: Record<string, Reply> = {
    "POST /session": json({ id: "ses_1" }),
    "POST /session/ses_1/message": json({
      info: { role: "assistant" },
      parts: [
        { type: "reasoning", text: "hidden thinking" },
        { type: "text", text: "PR 101 merged " },
        { type: "text", text: "[github:pr-101]" },
      ],
    }),
    "POST /session/ses_1/abort": json(true),
    "DELETE /session/ses_1": json(true),
    ...overrides,
  };
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const route = `${req.method} ${req.url}`;
    calls.push({
      route,
      authorization: req.headers.authorization,
      body: raw ? JSON.parse(raw) : undefined,
    });
    (replies[route] ?? json({}, 404))(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const failures: string[] = [];
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const transport = createOpenCodeHttpTransport({
    baseUrl,
    password: PASSWORD,
    onFailure: (message) => failures.push(message),
  });
  return { baseUrl, calls, failures, transport, routes: () => calls.map((call) => call.route) };
}

const ask = (
  transport: ReturnType<typeof createOpenCodeHttpTransport>,
  options: { signal?: AbortSignal; timeoutMs?: number; allowTools?: string[] } = {},
) =>
  runScopedAssistant({
    transport,
    grants: new GrantStore(),
    scope: SCOPE,
    prompt: "Question: PR 101?",
    ...options,
  });

describe("#104: OpenCode server transport", () => {
  it("asks the approved model in a session with every tool denied, then deletes the session", async () => {
    const fake = await startFakeOpenCode();

    const result = await ask(fake.transport);

    expect(result.text).toBe("PR 101 merged [github:pr-101]");
    expect(fake.routes()).toEqual([
      "POST /session",
      "POST /session/ses_1/message",
      "DELETE /session/ses_1",
    ]);
    expect(fake.calls[0]?.body).toEqual({
      title: "kyron:proj-alpha:conv-1",
      permission: [{ permission: "*", pattern: "*", action: "deny" }],
    });
    expect(fake.calls[1]?.body).toEqual({
      model: { providerID: "opencode-go", modelID: "deepseek-v4.1-flash" },
      variant: "low",
      parts: [{ type: "text", text: "Question: PR 101?" }],
    });
    const basic = `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`;
    expect(fake.calls.map((call) => call.authorization)).toEqual([basic, basic, basic]);
    expect(fake.failures).toEqual([]);
  });

  it("refuses to allow a tool, because a grant cannot be bound to a session yet", async () => {
    const fake = await startFakeOpenCode();
    await expect(
      ask(fake.transport, { allowTools: ["kyron_project_get_progress"] }),
    ).rejects.toThrow("tools are not supported");
    expect(fake.routes()).toEqual([]);
  });

  it.each([
    ["cancel", AssistantCancelledError],
    ["timeout", AssistantTimeoutError],
  ])("stops and deletes the session on %s", async (kind, expected) => {
    const controller = new AbortController();
    const fake = await startFakeOpenCode({
      "POST /session/ses_1/message": () => {
        if (kind === "cancel") controller.abort();
      },
    });

    await expect(
      ask(fake.transport, kind === "cancel" ? { signal: controller.signal } : { timeoutMs: 300 }),
    ).rejects.toBeInstanceOf(expected);

    expect(fake.routes().slice(2)).toEqual(["POST /session/ses_1/abort", "DELETE /session/ses_1"]);
    // A timeout can hide a fault in the runtime; a cancel cannot.
    expect(fake.failures).toEqual(kind === "cancel" ? [] : ["OpenCode prompt failed (timed out)"]);
  });

  it("deletes a session that was still being created when the run was cancelled", async () => {
    const controller = new AbortController();
    const fake = await startFakeOpenCode({
      "POST /session": (res) => {
        controller.abort();
        setTimeout(() => json({ id: "ses_1" })(res), 100);
      },
    });

    await expect(ask(fake.transport, { signal: controller.signal })).rejects.toBeInstanceOf(
      AssistantCancelledError,
    );

    await expect
      .poll(fake.routes)
      .toEqual(["POST /session", "POST /session/ses_1/abort", "DELETE /session/ses_1"]);
  });

  it.each<[string, Record<string, Reply>, string]>([
    [
      "provider error",
      {
        "POST /session/ses_1/message": json({
          info: { error: { name: "APIError", data: { message: PROVIDER_DETAIL } } },
          parts: [],
        }),
      },
      "OpenCode prompt failed (APIError)",
    ],
    [
      "provider error with an unsafe name",
      {
        "POST /session/ses_1/message": json({
          info: { error: { name: PROVIDER_DETAIL } },
          parts: [],
        }),
      },
      "OpenCode prompt failed (provider error)",
    ],
    [
      "provider error named like a key",
      {
        "POST /session/ses_1/message": json({
          info: { error: { name: "oc_sk_synthetic" } },
          parts: [],
        }),
      },
      "OpenCode prompt failed (provider error)",
    ],
    [
      "provider error without a name",
      { "POST /session/ses_1/message": json({ info: { error: {} }, parts: [] }) },
      "OpenCode prompt failed (provider error)",
    ],
    [
      "HTTP error",
      { "POST /session/ses_1/message": json({ message: PROVIDER_DETAIL }, 500) },
      "OpenCode prompt failed (HTTP 500)",
    ],
    [
      "malformed answer",
      { "POST /session/ses_1/message": json({ unexpected: PROVIDER_DETAIL }) },
      "OpenCode prompt failed (invalid response)",
    ],
    [
      "answer without a list of parts",
      { "POST /session/ses_1/message": json({ info: {}, parts: PROVIDER_DETAIL }) },
      "OpenCode prompt failed (invalid response)",
    ],
    [
      "answer that is not JSON",
      { "POST /session/ses_1/message": (res) => res.end(PROVIDER_DETAIL) },
      "OpenCode prompt failed (invalid response)",
    ],
    [
      "session without an ID",
      { "POST /session": json({}) },
      "OpenCode create session failed (invalid response)",
    ],
    [
      "wrong password",
      { "POST /session": json({ message: PROVIDER_DETAIL }, 401) },
      "OpenCode create session failed (HTTP 401)",
    ],
    [
      "session that was not deleted",
      { "DELETE /session/ses_1": json({ message: PROVIDER_DETAIL }, 500) },
      "OpenCode delete session failed (HTTP 500)",
    ],
  ])("reports a %s without provider details", async (_name, overrides, message) => {
    const fake = await startFakeOpenCode(overrides);

    const outcome = await ask(fake.transport).then(
      () => "answered",
      (error: Error) => error.message,
    );

    expect(fake.failures).toEqual([message]);
    expect(outcome).toBe(message.includes("delete") ? "answered" : message);
    if (!message.includes("create")) expect(fake.routes()).toContain("DELETE /session/ses_1");
  });

  it("accepts an address that ends with a slash", async () => {
    const fake = await startFakeOpenCode();
    const transport = createOpenCodeHttpTransport({
      baseUrl: `${fake.baseUrl}/`,
      password: PASSWORD,
    });
    await ask(transport);
    expect(fake.routes()[0]).toBe("POST /session");
  });

  it("fails the same way when nobody listens for failures", async () => {
    const fake = await startFakeOpenCode({ "POST /session": json({}, 500) });
    const transport = createOpenCodeHttpTransport({ baseUrl: fake.baseUrl, password: PASSWORD });
    await expect(ask(transport)).rejects.toThrow("OpenCode create session failed (HTTP 500)");
  });

  it("gives up on a server that never creates the session", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 10_000 ? 50 : ms));
    const fake = await startFakeOpenCode({ "POST /session": () => {} });

    await expect(ask(fake.transport)).rejects.toThrow();

    expect(fake.failures).toEqual(["OpenCode create session failed (timed out)"]);
    expect(fake.routes()).toEqual(["POST /session"]);
  });

  it("tells whether the server stopped the session", async () => {
    const stopped = await startFakeOpenCode();
    const refused = await startFakeOpenCode({ "POST /session/ses_1/abort": json(false) });
    const signal = AbortSignal.timeout(5_000);
    expect(await stopped.transport.abortSession("ses_1", signal)).toBe(true);
    expect(await refused.transport.abortSession("ses_1", signal)).toBe(false);
  });

  it("does not follow a redirect with project evidence", async () => {
    const fake = await startFakeOpenCode({
      "POST /session/ses_1/message": (res) => {
        res.writeHead(307, { location: "/elsewhere" });
        res.end();
      },
    });
    await expect(ask(fake.transport)).rejects.toThrow("OpenCode prompt failed");
    expect(fake.routes()).not.toContain("POST /elsewhere");
  });

  it("reports an unreachable runtime without its address", async () => {
    const failures: string[] = [];
    const transport = createOpenCodeHttpTransport({
      baseUrl: "http://127.0.0.1:1",
      password: PASSWORD,
      onFailure: (message) => failures.push(message),
    });
    await expect(ask(transport)).rejects.toThrow("OpenCode create session failed (unreachable)");
    expect(failures).toEqual(["OpenCode create session failed (unreachable)"]);
  });
});
