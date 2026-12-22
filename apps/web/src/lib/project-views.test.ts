import { describe, expect, it } from "vitest";
import { classifyViewStates, loadProjectDashboardViews } from "./project-views.ts";

describe("P3-05 (#41): Dashboard views distinguish ready, empty, stale, denied and failed states", () => {
  it("classifies empty, stale, and ready views deterministically without calendar or RAG", () => {
    const baseProgress = {
      projectId: "proj-alpha",
      scope: "all_tasks" as const,
      completedTasks: 0,
      totalTasks: 0,
      progressPercent: null,
      uncertainties: ["zero_denominator" as const],
      freshness: { status: "idle" as const, isStale: false, lastSyncedAt: null },
      features: [],
    };

    expect(
      classifyViewStates({
        progress: baseProgress,
        apiPlans: [],
        githubTotal: 0,
        githubIsStale: false,
      }),
    ).toEqual({ work: "empty", api: "empty", github: "empty", knowledge: "empty" });

    expect(
      classifyViewStates({
        progress: {
          ...baseProgress,
          freshness: { status: "stale", isStale: true, lastSyncedAt: "2026-12-19T01:00:00.000Z" },
          features: [
            {
              featureId: "f1",
              title: "Auth",
              status: "in_progress",
              ownerId: "u1",
              completedTasks: 1,
              totalTasks: 2,
              progressPercent: 50,
              uncertainties: ["stale_sync"],
              inputs: { taskIds: ["t1", "t2"], completedTaskIds: ["t1"], excludedSubtaskCount: 0 },
            },
          ],
        },
        apiPlans: [
          {
            id: "api-1",
            projectId: "proj-alpha",
            featureId: "f1",
            method: "POST",
            path: "/v1/payments",
            environment: "production",
            ownerId: "u1",
            readiness: "pending_checks",
            version: 1,
          },
        ],
        githubTotal: 1,
        githubIsStale: true,
        documentsCount: 2,
        decisionsCount: 1,
      }),
    ).toEqual({ work: "stale", api: "ready", github: "stale", knowledge: "ready" });

    expect(
      classifyViewStates({
        progress: {
          ...baseProgress,
          freshness: { status: "fresh", isStale: false, lastSyncedAt: "2026-12-19T02:00:00.000Z" },
          features: [
            {
              featureId: "f1",
              title: "Auth",
              status: "in_progress",
              ownerId: "u1",
              completedTasks: 1,
              totalTasks: 2,
              progressPercent: 50,
              uncertainties: [],
              inputs: { taskIds: ["t1", "t2"], completedTaskIds: ["t1"], excludedSubtaskCount: 0 },
            },
          ],
        },
        apiPlans: [
          {
            id: "api-1",
            projectId: "proj-alpha",
            featureId: "f1",
            method: "POST",
            path: "/v1/payments",
            environment: "production",
            ownerId: "u1",
            readiness: "ready",
            version: 1,
          },
        ],
        githubTotal: 1,
        githubIsStale: false,
        documentsCount: 2,
        decisionsCount: 1,
      }),
    ).toEqual({ work: "ready", api: "ready", github: "ready", knowledge: "ready" });
  });

  it("surfaces denied and failed network errors safely", async () => {
    const deniedFetch = (async () => new Response("{}", { status: 403 })) as typeof fetch;
    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-beta", {
        fetchImpl: deniedFetch,
      }),
    ).toMatchObject({ ok: false, kind: "denied" });

    const errorFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
        fetchImpl: errorFetch,
      }),
    ).toMatchObject({ ok: false, kind: "error" });
  });
});
