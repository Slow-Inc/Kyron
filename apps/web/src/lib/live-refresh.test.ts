import { describe, expect, it } from "vitest";
import {
  applyRefreshRevoked,
  applyRefreshSuccess,
  applyRefreshTransientError,
  beginReconnectRefresh,
  createInitialLiveState,
  markConnectionLost,
  runLiveRefreshCycle,
  selectSourceDrilldown,
} from "./live-refresh";

describe("P7-03 (#61): Live refresh & reconnect restores authorized drilldowns, marks stale, and clears revoked content", () => {
  it("restores an authorized source drilldown after disconnect + reconnect", () => {
    let state = createInitialLiveState();
    state = selectSourceDrilldown(
      state,
      "kyron://projects/proj-alpha/documents/doc-1/revisions/2#p=1",
    );
    expect(state.selectedSourceLocator).toBe(
      "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
    );

    state = markConnectionLost(state, "Offline");
    expect(state.connectionState).toBe("stale");
    expect(state.staleReason).toBe("Offline");

    state = beginReconnectRefresh(state);
    expect(state.connectionState).toBe("reconnecting");

    state = applyRefreshSuccess(state, state.refreshSequence, {
      refreshedAt: "2026-12-20T01:45:00.000Z",
      availableLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
      isDataStale: false,
    });
    expect(state.connectionState).toBe("live");
    expect(state.staleReason).toBeNull();
    expect(state.revokedNotice).toBeNull();
    expect(state.selectedSourceLocator).toBe(
      "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
    );
  });

  it("clears a source drilldown immediately when its revision is revoked on refresh", () => {
    let state = selectSourceDrilldown(
      createInitialLiveState(),
      "kyron://projects/proj-alpha/documents/doc-1/revisions/1",
    );
    state = beginReconnectRefresh(state);
    state = applyRefreshSuccess(state, state.refreshSequence, {
      refreshedAt: "2026-12-20T01:46:00.000Z",
      availableLocators: ["kyron://projects/proj-alpha/documents/doc-1/revisions/2"],
      isDataStale: false,
    });

    expect(state.connectionState).toBe("live");
    expect(state.selectedSourceLocator).toBeNull();
    expect(state.revokedNotice).toContain("ถูกถอนสิทธิ์");
  });

  it("clears all drilldowns on project revocation, surfaces stale on errors, and ignores out-of-order responses", () => {
    let state = selectSourceDrilldown(
      createInitialLiveState(),
      "kyron://projects/proj-alpha/documents/doc-1/revisions/2",
    );
    state = beginReconnectRefresh(state);
    const staleSeq = state.refreshSequence;
    state = beginReconnectRefresh(state);
    const latestSeq = state.refreshSequence;

    // Older out-of-order responses MUST be ignored across all apply helpers.
    const ignored = applyRefreshTransientError(state, staleSeq, "Old error");
    expect(ignored.connectionState).toBe("reconnecting");
    const ignoredSuccess = applyRefreshSuccess(state, staleSeq, {
      refreshedAt: "2026-12-20T01:50:00.000Z",
      availableLocators: [],
      isDataStale: false,
    });
    expect(ignoredSuccess.connectionState).toBe("reconnecting");
    const ignoredRevoked = applyRefreshRevoked(state, staleSeq, "Old revoke");
    expect(ignoredRevoked.connectionState).toBe("reconnecting");

    // Transient error on latest sequence marks stale while keeping drilldown ready for retry.
    state = applyRefreshTransientError(state, latestSeq, "Network timeout");
    expect(state.connectionState).toBe("stale");
    expect(state.staleReason).toBe("Network timeout");

    // Project revocation clears drilldown and enters revoked state.
    state = beginReconnectRefresh(state);
    state = applyRefreshRevoked(state, state.refreshSequence);
    expect(state.connectionState).toBe("revoked");
    expect(state.selectedSourceLocator).toBeNull();
    expect(state.revokedNotice).toBeTruthy();
  });

  it("runLiveRefreshCycle ignores stale responses after a project switch or overlapping newer refresh and wipes on 403", async () => {
    let switchSeq = 1;
    let currentRefreshSeq = 1;
    let onSuccessCalled = false;
    let onRevokedCalled = false;
    let onTransientCalled = false;

    const ignoredSwitch = await runLiveRefreshCycle({
      nextSequence: 1,
      getCurrentRefreshSequence: () => currentRefreshSeq,
      switchSequenceAtStart: 1,
      getCurrentSwitchSequence: () => switchSeq,
      fetchViews: async () => {
        switchSeq = 2;
        return {
          ok: true,
          views: {
            documents: [],
            githubActivity: { freshness: { isStale: false } },
          },
        };
      },
      onBegin: () => {},
      onSuccess: () => {
        onSuccessCalled = true;
      },
      onRevoked: () => {
        onRevokedCalled = true;
      },
      onTransientError: () => {
        onTransientCalled = true;
      },
    });
    expect(ignoredSwitch.outcome).toBe("ignored_stale_switch");
    expect(onSuccessCalled).toBe(false);

    // Overlapping refresh: seq 2 resolves AFTER newer seq 3 was started/revoked -> MUST NOT call onSuccess.
    currentRefreshSeq = 2;
    const ignoredOverlap = await runLiveRefreshCycle({
      nextSequence: 2,
      getCurrentRefreshSequence: () => currentRefreshSeq,
      switchSequenceAtStart: 2,
      getCurrentSwitchSequence: () => switchSeq,
      fetchViews: async () => {
        currentRefreshSeq = 3;
        return {
          ok: true,
          views: {
            documents: [],
            githubActivity: { freshness: { isStale: false } },
          },
        };
      },
      onBegin: () => {},
      onSuccess: () => {
        onSuccessCalled = true;
      },
      onRevoked: () => {},
      onTransientError: () => {},
    });
    expect(ignoredOverlap.outcome).toBe("ignored_stale_refresh");
    expect(onSuccessCalled).toBe(false);

    currentRefreshSeq = 3;
    const revoked = await runLiveRefreshCycle({
      nextSequence: 3,
      getCurrentRefreshSequence: () => currentRefreshSeq,
      switchSequenceAtStart: 2,
      getCurrentSwitchSequence: () => switchSeq,
      fetchViews: async () => ({ ok: false, kind: "denied", message: "Access revoked" }),
      onBegin: () => {},
      onSuccess: () => {},
      onRevoked: () => {
        onRevokedCalled = true;
      },
      onTransientError: () => {},
    });
    expect(revoked.outcome).toBe("revoked");
    expect(onRevokedCalled).toBe(true);

    currentRefreshSeq = 4;
    const transient = await runLiveRefreshCycle({
      nextSequence: 4,
      getCurrentRefreshSequence: () => currentRefreshSeq,
      switchSequenceAtStart: 2,
      getCurrentSwitchSequence: () => switchSeq,
      fetchViews: async () => ({ ok: false, kind: "error", message: "Network down" }),
      onBegin: () => {},
      onSuccess: () => {},
      onRevoked: () => {},
      onTransientError: () => {
        onTransientCalled = true;
      },
    });
    expect(transient.outcome).toBe("transient_error");
    expect(onTransientCalled).toBe(true);
  });
});
