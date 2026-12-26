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
    expect(
      classifyViewStates({
        progress: baseProgress,
        apiPlans: [],
        githubTotal: 0,
        githubIsStale: false,
        documentsCount: 1,
        decisionsCount: 0,
      }).knowledge,
    ).toBe("ready");

    expect(
      classifyViewStates({
        progress: baseProgress,
        apiPlans: [],
        githubTotal: 0,
        githubIsStale: false,
        documentsCount: 0,
        decisionsCount: 1,
      }).knowledge,
    ).toBe("ready");
  });

  it("surfaces denied and failed network errors safely and parses success responses", async () => {
    const okJson = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const makePerUrlFetch = (overrides: Record<string, Response>): typeof fetch =>
      (async (input: RequestInfo | URL) => {
        const url = String(input);
        for (const [needle, response] of Object.entries(overrides)) {
          if (url.includes(needle)) return response.clone();
        }
        if (url.includes("/progress")) {
          return okJson({
            projectId: "proj-alpha",
            scope: "all_tasks",
            completedTasks: 1,
            totalTasks: 2,
            progressPercent: 50,
            uncertainties: [],
            freshness: {
              status: "fresh",
              isStale: false,
              lastSyncedAt: "2026-12-19T02:00:00.000Z",
            },
            features: [],
          });
        }
        if (url.includes("/features")) return okJson({ features: [] });
        if (url.includes("/api-plans")) return okJson({ plans: [] });
        if (url.includes("/github/activity")) {
          return okJson({
            items: [],
            total: 0,
            page: 1,
            pageSize: 8,
            freshness: { status: "idle", isStale: false, lastSyncedAt: null },
          });
        }
        if (url.includes("/github/repositories")) return okJson({ repositories: [] });
        if (url.includes("/documents/revisions")) {
          return okJson({
            revisions: [
              {
                id: "rev-1",
                documentId: "doc-1",
                projectId: "proj-alpha",
                title: "Spec",
                revisionNumber: 1,
                filename: "spec.md",
                mimeType: "text/markdown",
                sizeBytes: 10,
                sha256: "a".repeat(64),
                sourceLocator: "kyron://projects/proj-alpha/documents/doc-1/revisions/1",
                content: "# Spec",
                status: "active",
                uploadedBy: "user-lead",
                createdAt: "2026-12-19T00:00:00.000Z",
              },
            ],
          });
        }
        if (url.includes("/decisions")) {
          return okJson({
            decisions: [
              {
                id: "dec-1",
                projectId: "proj-alpha",
                decisionKey: "k1",
                revisionNumber: 1,
                title: "T1",
                decision: "D1",
                rationale: "R1",
                alternatives: [],
                sourceLocators: [],
                status: "draft",
                reviewerId: null,
                effectiveAt: null,
                supersededById: null,
                supersededAt: null,
                createdBy: "user-lead",
                createdAt: "2026-12-19T00:00:00.000Z",
              },
            ],
          });
        }
        if (url.includes("/proj-alpha/tasks")) return okJson({ tasks: [] });
        if (url.includes("/my-work")) {
          return okJson({
            userId: "user-lead",
            projectId: "proj-alpha",
            assignedTaskCount: 1,
            countedTaskCount: 1,
            excludedParentCount: 0,
            totalWeight: 10,
            completedWeight: 5,
            progressPercent: 50,
            tasks: [
              {
                taskId: "task-1",
                projectId: "proj-alpha",
                featureId: "feat-1",
                parentTaskId: null,
                title: "Implement auth",
                status: "in_progress",
                weight: 10,
                countedInTotal: true,
                excludedReason: null,
              },
            ],
            ownedFeatures: [],
            ownedApiPlans: [],
          });
        }
        if (url.includes("/scheduling/requests")) {
          return okJson({ requests: [] });
        }
        if (url.includes("/inbox/scheduling")) {
          return okJson({ items: [] });
        }
        if (url.includes("/team/admin")) {
          return okJson({
            projectId: "proj-alpha",
            members: [
              {
                userId: "user-lead",
                email: "lead@example.com",
                displayName: "Mina Lead",
                role: "owner",
                status: "active",
                revokedAt: null,
              },
            ],
            integrationHealth: [
              {
                provider: "github",
                status: "healthy",
                detail: "Synced recently",
                lastSyncedAt: "2026-12-19T02:00:00.000Z",
              },
            ],
          });
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch;

    const success = await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
      fetchImpl: makePerUrlFetch({}),
    });
    expect(success.ok).toBe(true);
    if (success.ok) {
      expect(success.views.documents).toHaveLength(1);
      expect(success.views.decisions).toHaveLength(1);
      expect(success.views.myWork?.progressPercent).toBe(50);
      expect(success.views.myWork?.tasks).toHaveLength(1);
      expect(success.views.schedulingRequests).toEqual([]);
      expect(success.views.schedulingInbox).toEqual([]);
      expect(success.views.teamAdmin?.members).toHaveLength(1);
      expect(success.views.teamAdmin?.integrationHealth).toHaveLength(1);
      expect(success.views.viewState.knowledge).toBe("ready");
    }

    const memberWithoutAdmin = await loadProjectDashboardViews(
      "http://127.0.0.1:4000",
      "tok",
      "proj-alpha",
      {
        fetchImpl: makePerUrlFetch({ "/team/admin": new Response("{}", { status: 403 }) }),
      },
    );
    expect(memberWithoutAdmin.ok).toBe(true);
    if (memberWithoutAdmin.ok) {
      expect(memberWithoutAdmin.views.teamAdmin).toBeNull();
    }

    const degradedSecondary = await loadProjectDashboardViews(
      "http://127.0.0.1:4000",
      "tok",
      "proj-alpha",
      {
        fetchImpl: makePerUrlFetch({
          "/my-work": new Response("{}", { status: 500 }),
          "/scheduling/requests": new Response("{}", { status: 500 }),
        }),
      },
    );
    expect(degradedSecondary.ok).toBe(true);
    if (degradedSecondary.ok) {
      expect(degradedSecondary.views.myWork).toBeNull();
      expect(degradedSecondary.views.schedulingRequests).toEqual([]);
    }

    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
        fetchImpl: makePerUrlFetch({ "/documents/revisions": new Response("{}", { status: 403 }) }),
      }),
    ).toMatchObject({ ok: false, kind: "denied" });

    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
        fetchImpl: makePerUrlFetch({ "/decisions": new Response("{}", { status: 403 }) }),
      }),
    ).toMatchObject({ ok: false, kind: "denied" });

    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
        fetchImpl: makePerUrlFetch({ "/documents/revisions": new Response("{}", { status: 500 }) }),
      }),
    ).toMatchObject({ ok: false, kind: "error" });

    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
        fetchImpl: makePerUrlFetch({ "/decisions": new Response("{}", { status: 500 }) }),
      }),
    ).toMatchObject({ ok: false, kind: "error" });

    for (const [status, kind] of [
      [401, "denied"],
      [403, "denied"],
      [500, "error"],
    ] as const) {
      expect(
        await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
          fetchImpl: makePerUrlFetch({ "/proj-alpha/tasks": new Response("{}", { status }) }),
        }),
      ).toMatchObject({ ok: false, kind });
      expect(
        await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
          fetchImpl: makePerUrlFetch({ "/proj-alpha/features": new Response("{}", { status }) }),
        }),
      ).toMatchObject({ ok: false, kind });
    }

    const features = [{ id: "f1", title: "Sign-in", version: 3 }];
    expect(
      await loadProjectDashboardViews("http://127.0.0.1:4000", "tok", "proj-alpha", {
        fetchImpl: makePerUrlFetch({ "/proj-alpha/features": okJson({ features }) }),
      }),
    ).toMatchObject({ ok: true, views: { features } });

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
