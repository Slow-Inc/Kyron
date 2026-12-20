import type { AccessibleProject } from "@kyron/contracts";
import { describe, expect, it } from "vitest";
import {
  beginProjectSwitch,
  buildProjectTabHref,
  completeProjectSwitch,
  createInitialSwitcherState,
  denyProjectSwitch,
  executeProjectSwitch,
  failProjectSwitch,
  type ProjectSwitcherState,
  resolveRetainedProjectId,
} from "./project-switcher.ts";

const PROJECT_A: AccessibleProject = {
  id: "proj-alpha",
  workspaceId: "ws-1",
  slug: "alpha",
  name: "Atlas Auth",
  summary: "Auth project",
  role: "owner",
  integrations: [],
};

const PROJECT_B: AccessibleProject = {
  id: "proj-beta",
  workspaceId: "ws-1",
  slug: "beta",
  name: "Beacon Billing",
  summary: "Billing project",
  role: "member",
  integrations: [],
};

describe("P1-06 (#28) project switcher state machine", () => {
  it("clears previous project immediately on loading, denied, and failed requests", () => {
    let state = createInitialSwitcherState();
    state = beginProjectSwitch(state, PROJECT_A.id);
    expect(state.status).toBe("loading");
    expect(state.activeProject).toBeNull();

    state = completeProjectSwitch(state, state.requestId, PROJECT_A);
    expect(state.status).toBe("ready");
    expect(state.activeProject?.id).toBe("proj-alpha");

    // Switching to another project immediately clears PROJECT_A during loading.
    const loadingB = beginProjectSwitch(state, PROJECT_B.id);
    expect(loadingB.status).toBe("loading");
    expect(loadingB.activeProject).toBeNull();

    // Denied request keeps activeProject null (never restores PROJECT_A).
    const denied = denyProjectSwitch(loadingB, loadingB.requestId);
    expect(denied.status).toBe("denied");
    expect(denied.activeProject).toBeNull();

    // Failed request also keeps activeProject null.
    const loadingRetry = beginProjectSwitch(state, PROJECT_B.id);
    const failed = failProjectSwitch(loadingRetry, loadingRetry.requestId);
    expect(failed.status).toBe("error");
    expect(failed.activeProject).toBeNull();
  });

  it("ignores stale out-of-order responses from an earlier project request", () => {
    let state = createInitialSwitcherState();
    const req1 = beginProjectSwitch(state, PROJECT_A.id);
    const req2 = beginProjectSwitch(req1, PROJECT_B.id);

    // Slow response for req1 arrives after req2 started — must be ignored.
    state = completeProjectSwitch(req2, req1.requestId, PROJECT_A);
    expect(state.status).toBe("loading");
    expect(state.activeProject).toBeNull();

    state = completeProjectSwitch(state, req2.requestId, PROJECT_B);
    expect(state.status).toBe("ready");
    expect(state.activeProject?.id).toBe("proj-beta");
  });

  it("retains the selected project across navigation and onboarding links", () => {
    expect(resolveRetainedProjectId("proj-beta", [PROJECT_A, PROJECT_B])).toBe("proj-beta");
    expect(resolveRetainedProjectId("proj-unknown", [PROJECT_A, PROJECT_B])).toBe("proj-alpha");
    expect(buildProjectTabHref("integrations", "proj-beta")).toBe(
      "/?tab=integrations&project=proj-beta",
    );
    expect(buildProjectTabHref("onboarding", "proj-beta")).toBe(
      "/?tab=onboarding&project=proj-beta",
    );
    expect(buildProjectTabHref("overview", "proj-beta")).toBe("/?project=proj-beta");
  });

  it("reaches ready under deferred React-style state updaters when fetch resolves immediately", async () => {
    let state = createInitialSwitcherState();
    const queue: Array<(prev: ProjectSwitcherState) => ProjectSwitcherState> = [];
    const flush = () => {
      while (queue.length > 0) {
        const updater = queue.shift();
        if (updater) state = updater(state);
      }
    };

    await executeProjectSwitch({
      projectId: PROJECT_A.id,
      requestId: 1,
      dispatch: (updater) => {
        queue.push(updater);
      },
      fetchProject: async () => ({ kind: "ready", project: PROJECT_A }),
    });

    flush();
    expect(state.status).toBe("ready");
    expect(state.activeProject?.id).toBe("proj-alpha");
    expect(state.requestId).toBe(1);
  });
});
