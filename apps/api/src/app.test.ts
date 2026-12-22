import { parseApiConfig } from "@kyron/config";
import { HealthResponseSchema, SeededWorkspaceSchema } from "@kyron/contracts";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

describe("@kyron/api", () => {
  it("returns validated health and seeded workspace payloads", async () => {
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-app-session-secret-0123456789ab",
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
});
