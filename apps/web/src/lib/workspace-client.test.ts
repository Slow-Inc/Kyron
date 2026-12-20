import { describe, expect, it } from "vitest";
import { loadSeededWorkspace } from "./workspace-client.ts";

describe("@kyron/web workspace client", () => {
  it("returns validated seeded workspace data from API", async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          workspaceId: "ws-1",
          workspaceName: "KYRON Seeded Workspace",
          mode: "seeded",
          generatedAt: "2026-12-14T00:00:00.000Z",
          projects: [
            {
              id: "p1",
              slug: "atlas",
              name: "Atlas Auth",
              summary: "Login isolation",
              owner: "Mina",
              progressPercent: 100,
              completedTasks: 8,
              totalTasks: 8,
              readiness: "pending_checks",
              pendingChecks: ["Security review"],
              observedAt: "2026-12-14T00:00:00.000Z",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const result = await loadSeededWorkspace({ API_BASE_URL: "http://127.0.0.1:4000" }, fakeFetch);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.workspace.projects[0]?.name).toBe("Atlas Auth");
    }
  });

  it("returns a safe diagnostic on invalid API_BASE_URL without leaking secrets", async () => {
    const result = await loadSeededWorkspace({
      API_BASE_URL: "ftp://internal-secret-host/api",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("config");
      expect(result.message).toContain("API_BASE_URL");
      expect(result.message).not.toContain("internal-secret-host");
    }
  });

  it("returns unreachable diagnostic when API cannot be reached", async () => {
    const failingFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;

    const result = await loadSeededWorkspace(
      { API_BASE_URL: "http://127.0.0.1:4000" },
      failingFetch,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("unreachable");
    }
  });
});
