import { parseApiConfig } from "@kyron/config";
import { HealthResponseSchema, SeededWorkspaceSchema } from "@kyron/contracts";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

const SECRET = "test-app-session-secret-0123456789ab";

describe("@kyron/api", () => {
  it("returns validated health and seeded workspace payloads", async () => {
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: SECRET,
      WEB_ORIGIN: "http://127.0.0.1:3000",
    });
    const app = buildApp(config);

    try {
      const healthRes = await app.inject({ method: "GET", url: "/health" });
      expect(healthRes.statusCode).toBe(200);
      const health = HealthResponseSchema.parse(healthRes.json());
      expect(health.mode).toBe("seeded");
      expect(health.env).toBe("test");

      const seedRes = await app.inject({ method: "GET", url: "/api/v1/workspace/seed" });
      expect(seedRes.statusCode).toBe(200);
      expect(seedRes.headers["access-control-allow-origin"]).toBe("http://127.0.0.1:3000");

      const workspace = SeededWorkspaceSchema.parse(seedRes.json());
      expect(workspace.projects).toHaveLength(2);
      expect(workspace.projects[0]?.progressPercent).toBe(100);
      expect(workspace.projects[0]?.readiness).toBe("pending_checks");
    } finally {
      await app.close();
    }
  });

  it.each([
    ["development", "http://localhost:3000", "http://localhost:3000"],
    ["development", "http://127.0.0.1:3000", "http://127.0.0.1:3000"],
    ["development", "http://localhost:3001", null],
    ["development", "https://localhost:3000", null],
    ["development", "http://localhost.example.com:3000", null],
    ["test", "http://localhost:3000", null],
    ["production", "http://localhost:3000", null],
  ] as const)("in %s, a page at %s may read a reply: %s", async (env, origin, allowed) => {
    const WEB_ORIGIN = "http://127.0.0.1:3000";
    const app = buildApp({
      ...parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET, WEB_ORIGIN }),
      KYRON_ENV: env,
    });
    const res = await app.inject({ method: "GET", url: "/health", headers: { origin } });
    await app.close();
    expect(res.headers["access-control-allow-origin"]).toBe(allowed ?? WEB_ORIGIN);
    expect(res.headers.vary).toBe("Origin");
  });

  it("allows no other address in development when the web app has a real one", async () => {
    const WEB_ORIGIN = "https://kyron.example.com";
    const config = parseApiConfig({ KYRON_ENV: "test", KYRON_SESSION_SECRET: SECRET, WEB_ORIGIN });
    const app = buildApp({ ...config, KYRON_ENV: "development" });
    const origin = "https://localhost";
    const res = await app.inject({ method: "GET", url: "/health", headers: { origin } });
    await app.close();
    expect(res.headers["access-control-allow-origin"]).toBe(WEB_ORIGIN);
  });
});
