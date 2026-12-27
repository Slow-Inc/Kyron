import { describe, expect, it } from "vitest";
import { EmailSchema, HealthResponseSchema, SeededWorkspaceSchema } from "./index.ts";

describe("@kyron/contracts", () => {
  it("validates a seeded workspace where 100% progress can still have pending readiness checks", () => {
    const parsed = SeededWorkspaceSchema.parse({
      workspaceId: "ws-demo",
      workspaceName: "KYRON Demo Workspace",
      mode: "seeded",
      generatedAt: "2026-12-14T00:00:00.000Z",
      projects: [
        {
          id: "proj-atlas",
          slug: "atlas",
          name: "Atlas Auth",
          summary: "Login and session isolation",
          owner: "Mina",
          progressPercent: 100,
          completedTasks: 8,
          totalTasks: 8,
          readiness: "pending_checks",
          pendingChecks: ["Staging smoke test", "Security review"],
          observedAt: "2026-12-14T00:00:00.000Z",
        },
      ],
    });

    expect(parsed.projects[0]?.progressPercent).toBe(100);
    expect(parsed.projects[0]?.readiness).toBe("pending_checks");
  });

  it("accepts an email of up to 254 characters", () => {
    const longest = `me@${`${"b".repeat(61)}.`.repeat(4)}com`;
    expect(longest).toHaveLength(254);
    expect(EmailSchema.safeParse(longest).success).toBe(true);
    expect(EmailSchema.safeParse(`a${longest}`).success).toBe(false);
  });

  it("reads an email without spaces around it and in lower case", () => {
    expect(EmailSchema.parse(" Pim@Example.com ")).toBe("pim@example.com");
  });

  it("validates health response schema", () => {
    const health = HealthResponseSchema.parse({
      status: "ok",
      service: "kyron-api",
      mode: "seeded",
      env: "test",
      timestamp: "2026-12-14T00:00:00.000Z",
    });

    expect(health.status).toBe("ok");
  });
});
