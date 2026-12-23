export type LiveConnectionState = "live" | "reconnecting" | "stale" | "revoked";

export interface LiveRefreshState {
  connectionState: LiveConnectionState;
  lastRefreshedAt: string | null;
  selectedSourceLocator: string | null;
  staleReason: string | null;
  revokedNotice: string | null;
  refreshSequence: number;
}

export function createInitialLiveState(
  selectedSourceLocator: string | null = null,
): LiveRefreshState {
  return {
    connectionState: "live",
    lastRefreshedAt: null,
    selectedSourceLocator,
    staleReason: null,
    revokedNotice: null,
    refreshSequence: 0,
  };
}

export function selectSourceDrilldown(
  state: LiveRefreshState,
  locator: string | null,
): LiveRefreshState {
  const base = locator ? (locator.split("#")[0] ?? locator) : null;
  return {
    ...state,
    selectedSourceLocator: base,
    revokedNotice: null,
  };
}

export function markConnectionLost(
  state: LiveRefreshState,
  reason = "การเชื่อมต่อขาดหาย ข้อมูลที่แสดงอาจเก่าแล้ว",
): LiveRefreshState {
  return {
    ...state,
    connectionState: "stale",
    staleReason: reason,
  };
}

export function beginReconnectRefresh(state: LiveRefreshState): LiveRefreshState {
  return {
    ...state,
    connectionState: "reconnecting",
    refreshSequence: state.refreshSequence + 1,
  };
}

export function applyRefreshSuccess(
  state: LiveRefreshState,
  sequence: number,
  params: {
    refreshedAt: string;
    availableLocators: readonly string[];
    isDataStale: boolean;
    staleReason?: string | null;
  },
): LiveRefreshState {
  if (sequence !== state.refreshSequence) return state;

  const availableSet = new Set(params.availableLocators);
  let nextLocator = state.selectedSourceLocator;
  let revokedNotice: string | null = null;

  if (nextLocator && !availableSet.has(nextLocator)) {
    // Source drilldown was revoked or removed; clear it immediately.
    nextLocator = null;
    revokedNotice = "หลักฐานที่เปิดไว้ถูกถอนสิทธิ์หรือนำออกแล้ว ระบบจึงล้างเนื้อหาออกจากหน้าจอ";
  }

  return {
    ...state,
    connectionState: params.isDataStale ? "stale" : "live",
    lastRefreshedAt: params.refreshedAt,
    selectedSourceLocator: nextLocator,
    staleReason: params.isDataStale ? (params.staleReason ?? "ข้อมูลซิงก์ค้างเก่า กรุณารีเฟรชอีกครั้ง") : null,
    revokedNotice,
  };
}

export function applyRefreshRevoked(
  state: LiveRefreshState,
  sequence: number,
  message = "สิทธิ์เข้าถึงโครงการนี้ถูกถอนแล้ว ระบบล้างเนื้อหาเดิมออกทั้งหมด",
): LiveRefreshState {
  if (sequence !== state.refreshSequence) return state;
  return {
    ...state,
    connectionState: "revoked",
    selectedSourceLocator: null,
    staleReason: null,
    revokedNotice: message,
  };
}

export function applyRefreshTransientError(
  state: LiveRefreshState,
  sequence: number,
  reason = "ไม่สามารถรีเฟรชข้อมูลได้ ข้อมูลที่แสดงอาจเก่าแล้ว",
): LiveRefreshState {
  if (sequence !== state.refreshSequence) return state;
  return {
    ...state,
    connectionState: "stale",
    staleReason: reason,
  };
}

export interface LiveRefreshCycleResult<TViews> {
  outcome:
    | "ignored_stale_switch"
    | "ignored_stale_refresh"
    | "success"
    | "revoked"
    | "transient_error";
  sequence: number;
  views?: TViews;
  message?: string;
}

export async function runLiveRefreshCycle<
  TViews extends {
    documents: readonly { sourceLocator: string }[];
    githubActivity: { freshness: { isStale: boolean } };
  },
>(params: {
  nextSequence: number;
  getCurrentRefreshSequence: () => number;
  switchSequenceAtStart: number;
  getCurrentSwitchSequence: () => number;
  fetchViews: () => Promise<
    { ok: true; views: TViews } | { ok: false; kind: "denied" | "error"; message: string }
  >;
  onBegin: (sequence: number) => void;
  onSuccess: (sequence: number, views: TViews) => void;
  onRevoked: (sequence: number, message: string) => void;
  onTransientError: (sequence: number, message: string) => void;
}): Promise<LiveRefreshCycleResult<TViews>> {
  const {
    nextSequence,
    getCurrentRefreshSequence,
    switchSequenceAtStart,
    getCurrentSwitchSequence,
  } = params;
  params.onBegin(nextSequence);

  const viewsResult = await params.fetchViews();
  if (getCurrentSwitchSequence() !== switchSequenceAtStart) {
    return { outcome: "ignored_stale_switch", sequence: nextSequence };
  }
  if (getCurrentRefreshSequence() !== nextSequence) {
    return { outcome: "ignored_stale_refresh", sequence: nextSequence };
  }

  if (viewsResult.ok) {
    params.onSuccess(nextSequence, viewsResult.views);
    return { outcome: "success", sequence: nextSequence, views: viewsResult.views };
  }

  if (viewsResult.kind === "denied") {
    params.onRevoked(nextSequence, viewsResult.message);
    return { outcome: "revoked", sequence: nextSequence, message: viewsResult.message };
  }

  params.onTransientError(nextSequence, viewsResult.message);
  return { outcome: "transient_error", sequence: nextSequence, message: viewsResult.message };
}
