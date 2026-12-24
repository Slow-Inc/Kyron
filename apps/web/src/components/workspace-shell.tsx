"use client";

import type {
  AccessibleProject,
  DocumentSearchResponse,
  ProgressScope,
  ProjectRole,
  ProviderCatalogEntry,
  ProviderId,
  SchedulingResponseAction,
  SeededWorkspace,
} from "@kyron/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { draftApproval, isProjectManager } from "../lib/decision-approval";
import { buildConfirmDecisionPayload, buildEvidenceTraceChains } from "../lib/evidence-graph";
import {
  applyRefreshRevoked,
  applyRefreshSuccess,
  applyRefreshTransientError,
  beginReconnectRefresh,
  createInitialLiveState,
  type LiveRefreshState,
  markConnectionLost,
  runLiveRefreshCycle,
  selectSourceDrilldown,
} from "../lib/live-refresh";
import {
  buildProjectTabHref,
  createInitialSwitcherState,
  denyProjectSwitch,
  executeProjectSwitch,
  type ProjectSwitcherState,
  resolveRetainedProjectId,
  type WorkspaceTab,
} from "../lib/project-switcher";
import { loadProjectDashboardViews, type ProjectDashboardViews } from "../lib/project-views";

import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  ClockIcon,
  DownloadSimpleIcon,
  FileTextIcon,
  WarningCircleIcon,
} from "./icons";
import {
  CAPABILITY_LABELS,
  CAPTURE_STATUS,
  CONNECTION_STATUS,
  DECISION_STATUS,
  ENVIRONMENT_LABELS,
  HEALTH_STATUS,
  KYRON_STATUS,
  MINUTES_STATUS,
  PROPOSAL_LABELS,
  READINESS_STATUS,
  REVOKED,
  SCHEDULING_STATUS,
  SCOPE_LABELS,
  UNCERTAINTY_LABELS,
  WORK_STATUS,
} from "./statuses";
import {
  Button,
  buttonClass,
  ConfirmDialog,
  type ConfirmRequest,
  EmptyState,
  Field,
  fieldClass,
  LoadingState,
  linkClass,
  Notice,
  Panel,
  PanelList,
  ProgressBar,
  SectionTitle,
  StatusBadge,
  Tag,
  Time,
  Toast,
  type ToastMessage,
} from "./ui";
import {
  Account,
  Brand,
  MenuSheet,
  MobileBar,
  PAGES,
  ProjectSwitcher,
  WorkspaceNav,
} from "./workspace-nav";

/** These pages need a project, but not the data that the other pages load for it. */
const TABS_WITHOUT_VIEWS = new Set<WorkspaceTab>(["kyron", "integrations", "onboarding"]);

const KYRON_EXAMPLES = [
  { label: "สถานะ GitHub PR 101", question: "สถานะ PR 101 เป็นอย่างไร", asOf: "" },
  {
    label: "เหตุผลที่เปลี่ยนมติ (ธ.ค. 2026)",
    question: "ทำไมทีมถึงเปลี่ยน sync-transport จาก polling เป็น webhook",
    asOf: "2026-12-01T00:00:00.000Z",
  },
  {
    label: "มติที่ใช้ในเดือน ต.ค. 2026",
    question: "ในเดือนตุลาคม 2026 ทีมใช้ sync-transport แบบไหน",
    asOf: "2026-10-15T00:00:00.000Z",
  },
  {
    label: "ร่างที่ยังไม่ยืนยัน (UNKNOWN)",
    question: "นโยบาย draft-log-retention ยืนยันแล้วหรือยัง",
    asOf: "",
  },
];

const DISCUSS_REASON = "ขอคุยเวลาเพิ่มเติม";
const DECLINE_REASON = "ติดภารกิจช่วงเวลานี้";

/** A link or button that opens a source. Tall enough to tap when several are in a list. */
const sourceClass = `inline-flex min-h-11 items-center gap-1.5 text-left pointer-fine:min-h-7 ${linkClass}`;

export interface WorkspaceShellProps {
  apiBaseUrl: string;
  installerUrl: string | null;
  providers: readonly ProviderCatalogEntry[];
  initialSeed:
    | { ok: true; workspace: SeededWorkspace }
    | { ok: false; kind: string; message: string };
  initialTab?: WorkspaceTab;
  initialProjectId?: string | null;
}

interface KyronCitationItem {
  id: string;
  label: string;
  url: string;
  observedAt: string;
}

interface KyronWebReply {
  status: string;
  answer?: string;
  citations?: KyronCitationItem[];
  formattedReply?: string;
  safeMessage?: string;
  observedAt?: string;
}

/** A change that is being saved, and the project that it belongs to. */
interface PendingChange {
  key: string;
  projectId: string | null;
}

type QuestionKind = "kyron" | "search" | "suggest";

/** A question that waits for a reply, and the sign-in and project that asked it. */
interface Question {
  token: string;
  projectId: string;
}

export function WorkspaceShell({
  apiBaseUrl,
  installerUrl,
  providers,
  initialSeed,
  initialTab = "overview",
  initialProjectId = null,
}: WorkspaceShellProps) {
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [email, setEmail] = useState("lead@example.com");
  const [token, setToken] = useState<string | null>(null);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [projectList, setProjectList] = useState<"loading" | "ready" | "error">("loading");
  const [projects, setProjects] = useState<AccessibleProject[]>([]);
  const [switcher, setSwitcher] = useState<ProjectSwitcherState>(() =>
    createInitialSwitcherState(initialProjectId),
  );
  const [views, setViews] = useState<ProjectDashboardViews | null>(null);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const [scope, setScope] = useState<ProgressScope>("all_tasks");
  const [githubPage, setGithubPage] = useState(1);
  const [actionMessage, setActionMessage] = useState<ToastMessage | null>(null);
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(null);
  const pendingChangeRef = useRef<PendingChange | null>(null);
  const [questions, setQuestions] = useState<Partial<Record<QuestionKind, Question>>>({});
  const questionsRef = useRef(questions);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const closeToast = useCallback(() => setActionMessage(null), []);
  const closeConfirm = useCallback(() => setConfirmRequest(null), []);
  const [linkProvider, setLinkProvider] = useState<ProviderId>("discord");
  const [linkExternalId, setLinkExternalId] = useState("");
  const switchRequestSeqRef = useRef(0);
  const liveRefreshSeqRef = useRef(0);
  const [kyronQuestion, setKyronQuestion] = useState("สถานะ PR 101 เป็นอย่างไร");
  const [kyronAsOf, setKyronAsOf] = useState<string>("");
  const [kyronReply, setKyronReply] = useState<KyronWebReply | null>(null);
  const [searchQuery, setSearchQuery] = useState("signed webhook");
  const [searchResult, setSearchResult] = useState<DocumentSearchResponse | null>(null);
  const [meetingSuggestInput, setMeetingSuggestInput] = useState(
    "ควรเพิ่ม dead-letter queue สำหรับ webhook ไหม",
  );
  const [meetingMentionBot, setMeetingMentionBot] = useState(true);
  const [meetingSuggestReply, setMeetingSuggestReply] = useState<
    | { silent: true }
    | {
        silent: false;
        confirmedFacts: Array<{ citationId: string; summary: string; source: string }>;
        suggestions: Array<{ label: string; idea: string }>;
      }
    | null
  >(null);
  const mainRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDialogElement>(null);
  const highlightRef = useRef<HTMLElement>(null);
  const [inspectCount, setInspectCount] = useState(0);
  const [liveState, setLiveState] = useState<LiveRefreshState>(() => createInitialLiveState());
  const highlightedLocator = liveState.selectedSourceLocator;
  const [selectedEvidenceByDecision, setSelectedEvidenceByDecision] = useState<
    Record<string, string>
  >({});

  // A handler keeps the token and project it started with. This ref has what is open now.
  const openProjectId = switcher.selectedProjectId;
  const openRef = useRef({ token, projectId: openProjectId });
  useEffect(() => {
    openRef.current = { token, projectId: openProjectId };
  }, [token, openProjectId]);

  const showMessage = (message: ToastMessage) => {
    if (openRef.current.token === token) setActionMessage(message);
  };
  const succeed = (text: string) => showMessage({ tone: "success", text });
  const fail = (text: string) => showMessage({ tone: "danger", text });

  /** Runs one change at a time in a project, so a double tap cannot send it twice. */
  const runAction = async (key: string, action: () => Promise<void>) => {
    if (pendingChangeRef.current?.projectId === openProjectId) return;
    const change = { key, projectId: openProjectId };
    pendingChangeRef.current = change;
    setActionMessage(null);
    setPendingChange(change);
    try {
      await action();
    } finally {
      if (pendingChangeRef.current === change) {
        pendingChangeRef.current = null;
        setPendingChange(null);
      }
    }
  };

  const setQuestion = (kind: QuestionKind, question: Question | undefined) => {
    questionsRef.current = { ...questionsRef.current, [kind]: question };
    setQuestions(questionsRef.current);
  };

  /** Only the newest question of its kind may answer, and only in the project that asked it. */
  const runQuestion = async (kind: QuestionKind, ask: (isOpen: () => boolean) => Promise<void>) => {
    if (!token || !openProjectId) return;
    const question = { token, projectId: openProjectId };
    setQuestion(kind, question);
    try {
      await ask(
        () =>
          questionsRef.current[kind] === question &&
          openRef.current.token === token &&
          openRef.current.projectId === openProjectId,
      );
    } finally {
      if (questionsRef.current[kind] === question) setQuestion(kind, undefined);
    }
  };
  const isAsking = (kind: QuestionKind) =>
    questions[kind]?.token === token && questions[kind]?.projectId === openProjectId;

  const providerLabel = (id: ProviderId) =>
    providers.find((entry) => entry.provider === id)?.label ?? id;

  const syncUrl = useCallback((nextTab: WorkspaceTab, projectId: string | null) => {
    if (typeof window === "undefined") return;
    window.history.replaceState(null, "", buildProjectTabHref(nextTab, projectId));
  }, []);

  const loadSingleProject = useCallback(
    async (
      authToken: string,
      projectId: string,
      nextScope: ProgressScope = scope,
      nextGithubPage = 1,
    ) => {
      switchRequestSeqRef.current += 1;
      const requestId = switchRequestSeqRef.current;
      setViews(null);
      setViewsError(null);
      setKyronReply(null);
      setGithubPage(nextGithubPage);
      setSearchResult(null);
      setMeetingSuggestReply(null);
      setLiveState(createInitialLiveState());
      syncUrl(tab, projectId);

      let loaded = false;
      await executeProjectSwitch({
        projectId,
        requestId,
        dispatch: setSwitcher,
        fetchProject: async () => {
          const res = await fetch(new URL(`/api/v1/projects/${projectId}`, apiBaseUrl), {
            headers: { authorization: `Bearer ${authToken}` },
            cache: "no-store",
          });
          if (res.status === 401 || res.status === 403) return { kind: "denied" };
          if (!res.ok) return { kind: "error" };
          const data = (await res.json()) as { project: AccessibleProject };
          loaded = true;
          return { kind: "ready", project: data.project };
        },
      });

      if (!loaded || switchRequestSeqRef.current !== requestId) return;
      const viewsResult = await loadProjectDashboardViews(apiBaseUrl, authToken, projectId, {
        scope: nextScope,
        githubPage: nextGithubPage,
      });
      if (switchRequestSeqRef.current !== requestId) return;
      if (viewsResult.ok) {
        setViews(viewsResult.views);
        setLiveState((prev) => {
          const next = beginReconnectRefresh(prev);
          return applyRefreshSuccess(next, next.refreshSequence, {
            refreshedAt: new Date().toISOString(),
            availableLocators: viewsResult.views.documents.map((doc) => doc.sourceLocator),
            isDataStale: viewsResult.views.githubActivity.freshness.isStale,
          });
        });
      } else {
        setViewsError(viewsResult.message);
      }
    },
    [apiBaseUrl, scope, syncUrl, tab],
  );

  const handleLiveRefresh = useCallback(async () => {
    if (!token || !openProjectId) return;
    if (openRef.current.token !== token || openRef.current.projectId !== openProjectId) return;
    const targetProjectId = openProjectId;
    const switchSeq = switchRequestSeqRef.current;
    liveRefreshSeqRef.current += 1;
    const seq = liveRefreshSeqRef.current;

    await runLiveRefreshCycle({
      nextSequence: seq,
      getCurrentRefreshSequence: () => liveRefreshSeqRef.current,
      switchSequenceAtStart: switchSeq,
      getCurrentSwitchSequence: () => switchRequestSeqRef.current,
      fetchViews: () =>
        loadProjectDashboardViews(apiBaseUrl, token, targetProjectId, {
          scope,
          githubPage,
        }),
      onBegin: (sequence) => {
        setLiveState((prev) => ({
          ...beginReconnectRefresh(prev),
          refreshSequence: sequence,
        }));
      },
      onSuccess: (sequence, nextViews) => {
        setViews(nextViews);
        setViewsError(null);
        setLiveState((prev) =>
          applyRefreshSuccess(prev, sequence, {
            refreshedAt: new Date().toISOString(),
            availableLocators: nextViews.documents.map((doc) => doc.sourceLocator),
            isDataStale: nextViews.githubActivity.freshness.isStale,
          }),
        );
      },
      onRevoked: (sequence, message) => {
        // Clear all revoked content immediately so no previously loaded data remains visible.
        setViews(null);
        setSearchResult(null);
        setKyronReply(null);
        setProjects((prev) => prev.filter((item) => item.id !== targetProjectId));
        setSwitcher((prev) => denyProjectSwitch(prev, prev.requestId, message));
        setLiveState((prev) => applyRefreshRevoked(prev, sequence, message));
      },
      onTransientError: (sequence, message) => {
        setLiveState((prev) => applyRefreshTransientError(prev, sequence, message));
      },
    });
  }, [apiBaseUrl, githubPage, openProjectId, scope, token]);

  /** Shows the result of a change, unless the reader has left the project or signed out. */
  const reloadAfterChange = async () => {
    if (!token || !openProjectId) return;
    if (openRef.current.token !== token || openRef.current.projectId !== openProjectId) return;
    await loadSingleProject(token, openProjectId);
  };

  const handleUpdateMemberRole = async (targetUserId: string, role: ProjectRole) => {
    if (!token || !switcher.activeProject) return;
    try {
      const res = await fetch(
        new URL(`/api/v1/projects/${switcher.activeProject.id}/team/members`, apiBaseUrl),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ userId: targetUserId, role }),
        },
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        fail(err.error ?? "อัปเดตบทบาทสมาชิกไม่สำเร็จ");
        return;
      }
      succeed(`อัปเดตบทบาทเป็น ${role} เรียบร้อยแล้ว`);
      await reloadAfterChange();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleRevokeMember = async (targetUserId: string) => {
    if (!token || !switcher.activeProject) return;
    try {
      const res = await fetch(
        new URL(
          `/api/v1/projects/${switcher.activeProject.id}/team/members/${targetUserId}/revoke`,
          apiBaseUrl,
        ),
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        fail(err.error ?? "เพิกถอนสิทธิ์สมาชิกไม่สำเร็จ");
        return;
      }
      succeed("เพิกถอนสิทธิ์สมาชิกเรียบร้อยแล้ว");
      await reloadAfterChange();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOffline = () => {
      setLiveState((prev) => markConnectionLost(prev));
    };
    const onOnline = () => {
      void handleLiveRefresh();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [handleLiveRefresh]);

  const loadProjectList = async (authToken: string) => {
    setProjectList("loading");
    const requestId = switchRequestSeqRef.current;
    const signedOut = () => switchRequestSeqRef.current !== requestId;
    try {
      const res = await fetch(new URL("/api/v1/projects", apiBaseUrl), {
        headers: { authorization: `Bearer ${authToken}` },
        cache: "no-store",
      });
      const data = res.ok ? ((await res.json()) as { projects: AccessibleProject[] }) : null;
      if (signedOut()) return;
      if (!data) {
        setProjectList("error");
        return;
      }
      setProjects(data.projects);
      setProjectList("ready");
      const retained = resolveRetainedProjectId(switcher.selectedProjectId, data.projects);
      if (retained) {
        await loadSingleProject(authToken, retained);
      } else {
        setSwitcher(createInitialSwitcherState(null));
      }
    } catch {
      if (!signedOut()) setProjectList("error");
    }
  };

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError(null);
    setActionMessage(null);
    try {
      const res = await fetch(new URL("/api/v1/auth/session", apiBaseUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        setAuthError("ไม่พบบัญชีผู้ใช้ตัวอย่างนี้ (ลอง lead@example.com หรือ dev@example.com)");
        return;
      }
      const session = (await res.json()) as {
        token: string;
        user: { id: string; displayName: string; email: string };
      };
      setToken(session.token);
      setSessionUserId(session.user.id);
      setUserLabel(`${session.user.displayName} (${session.user.email})`);
      // The form is about to leave the page, so move focus to what replaces it.
      mainRef.current?.focus({ preventScroll: true });
      void loadProjectList(session.token);
    } catch {
      setAuthError("ไม่สามารถเชื่อมต่อ KYRON API ได้ (กรุณารัน bun run dev:api)");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = () => {
    menuRef.current?.close();
    // Drops replies that are still on their way for this account.
    switchRequestSeqRef.current += 1;
    pendingChangeRef.current = null;
    setPendingChange(null);
    questionsRef.current = {};
    setQuestions({});
    setToken(null);
    setSessionUserId(null);
    setUserLabel(null);
    setProjects([]);
    setProjectList("loading");
    setViews(null);
    setViewsError(null);
    setSwitcher(createInitialSwitcherState(null));
    setKyronReply(null);
    setSearchResult(null);
    setMeetingSuggestReply(null);
    setActionMessage(null);
    mainRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };

  const handleTabChange = (nextTab: WorkspaceTab) => {
    setTab(nextTab);
    setActionMessage(null);
    menuRef.current?.close();
    window.scrollTo(0, 0);
    syncUrl(nextTab, switcher.selectedProjectId);
  };

  const handleRevokeRepository = async (bindingId: string) => {
    if (!token || !switcher.activeProject) return;
    try {
      const res = await fetch(
        new URL(
          `/api/v1/projects/${switcher.activeProject.id}/github/repositories/${bindingId}/revoke`,
          apiBaseUrl,
        ),
        { method: "POST", headers: { authorization: `Bearer ${token}` } },
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        fail(err.error ?? "เพิกถอนสิทธิ์ repository ไม่สำเร็จ");
        return;
      }
      succeed("เพิกถอนสิทธิ์ repository เรียบร้อยแล้ว");
      await reloadAfterChange();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleConnectIntegration = async (entry: ProviderCatalogEntry) => {
    if (!token || !switcher.activeProject) return;
    const existing = switcher.activeProject.integrations.find(
      (item) => item.provider === entry.provider,
    );
    const nextStatus = existing?.status === "connected" ? "disconnected" : "connected";
    try {
      const res = await fetch(
        new URL(`/api/v1/projects/${switcher.activeProject.id}/integrations`, apiBaseUrl),
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            provider: entry.provider,
            capabilities: [...entry.supportedCapabilities],
            status: nextStatus,
            config: {},
          }),
        },
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        fail(err.error ?? "ไม่สามารถอัปเดตการเชื่อมต่อได้");
        return;
      }
      succeed(`${entry.label}: ${nextStatus === "connected" ? "เชื่อมต่อแล้ว" : "ตัดการเชื่อมต่อแล้ว"}`);
      await reloadAfterChange();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleLinkIdentity = async () => {
    if (!token || !linkExternalId.trim()) return;
    try {
      const res = await fetch(new URL("/api/v1/identities/link", apiBaseUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ provider: linkProvider, externalId: linkExternalId.trim() }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        fail(err.error ?? "เชื่อมบัญชีไม่สำเร็จ");
        return;
      }
      setLinkExternalId("");
      succeed(`เชื่อมบัญชี ${providerLabel(linkProvider)} เรียบร้อยแล้ว`);
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleAskKyron = (event: React.FormEvent) => {
    event.preventDefault();
    const projectId = switcher.activeProject?.id;
    if (!token || !projectId || !kyronQuestion.trim()) return;
    setKyronReply(null);
    void runQuestion("kyron", async (isOpen) => {
      let reply: KyronWebReply;
      try {
        const payload: { question: string; asOf?: string } = { question: kyronQuestion.trim() };
        if (kyronAsOf) payload.asOf = kyronAsOf;
        const res = await fetch(new URL(`/api/v1/projects/${projectId}/kyron/ask`, apiBaseUrl), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        });
        const body = (await res.json()) as Partial<KyronWebReply> & { error?: string };
        reply = {
          ...body,
          status: body.status ?? "rejected",
          safeMessage: body.safeMessage ?? body.error ?? "KYRON ตอบคำถามนี้ไม่สำเร็จ กรุณาลองใหม่",
        };
      } catch {
        reply = { status: "rejected", safeMessage: "ไม่สามารถติดต่อ KYRON API ได้" };
      }
      if (isOpen()) setKyronReply(reply);
    });
  };

  const handleSearchDocuments = (event: React.FormEvent) => {
    event.preventDefault();
    const projectId = switcher.activeProject?.id;
    if (!token || !projectId || !searchQuery.trim()) return;
    setActionMessage(null);
    void runQuestion("search", async (isOpen) => {
      try {
        const url = new URL(`/api/v1/projects/${projectId}/documents/search`, apiBaseUrl);
        url.searchParams.set("q", searchQuery.trim());
        const res = await fetch(url, {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          if (isOpen()) fail(err.error ?? "ค้นหาเอกสารไม่สำเร็จ");
          return;
        }
        const data = (await res.json()) as DocumentSearchResponse;
        if (isOpen()) setSearchResult(data);
      } catch {
        if (isOpen()) fail("เชื่อมต่อ API สำหรับค้นหาเอกสารไม่สำเร็จ");
      }
    });
  };

  const handleConfirmDraft = async (decisionId: string, sourceLocator?: string) => {
    if (!token || !switcher.activeProject || !sessionUserId) return;
    try {
      const res = await fetch(
        new URL(
          `/api/v1/projects/${switcher.activeProject.id}/decisions/${decisionId}/confirm`,
          apiBaseUrl,
        ),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(buildConfirmDecisionPayload(sessionUserId, sourceLocator)),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        fail(`ยืนยันร่างไม่สำเร็จ (${res.status}): ${body.error ?? "ขาดหลักฐานหรือผู้ตรวจ"}`);
        return;
      }
      succeed("ยืนยันมติเรียบร้อยแล้ว");
      await reloadAfterChange();
    } catch {
      fail("ไม่สามารถเชื่อมต่อ API เพื่อยืนยันมติได้");
    }
  };

  const handleInspectLocator = (locator: string) => {
    setLiveState((prev) => selectSourceDrilldown(prev, locator));
    setTab("knowledge");
    setInspectCount((count) => count + 1);
    syncUrl("knowledge", switcher.selectedProjectId);
  };

  useEffect(() => {
    if (inspectCount === 0) return;
    highlightRef.current?.scrollIntoView({ block: "center" });
    highlightRef.current?.focus({ preventScroll: true });
  }, [inspectCount]);

  const handleRespondSchedulingCard = async (
    requestId: string,
    expectedVersion: number,
    action: SchedulingResponseAction,
    reason?: string,
  ) => {
    if (!token || !switcher.activeProject) return;
    try {
      const res = await fetch(
        new URL(
          `/api/v1/projects/${switcher.activeProject.id}/scheduling/requests/${requestId}/respond`,
          apiBaseUrl,
        ),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action,
            expectedVersion,
            ...(reason ? { reason } : {}),
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        fail(`ตอบบัตรนัดหมายไม่สำเร็จ (${res.status}): ${body.error ?? "ไม่สำเร็จ"}`);
        return;
      }
      succeed("บันทึกคำตอบแล้ว");
      await handleLiveRefresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับนัดหมายไม่สำเร็จ");
    }
  };

  const handleBookSchedulingRequest = async (requestId: string) => {
    if (!token || !switcher.activeProject) return;
    try {
      const res = await fetch(
        new URL(
          `/api/v1/projects/${switcher.activeProject.id}/scheduling/requests/${requestId}/book`,
          apiBaseUrl,
        ),
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        outcome?: string;
        externalEventId?: string;
        error?: string;
      };
      if (!res.ok) {
        fail(`จองนัดไม่สำเร็จ (${res.status}): ${body.error ?? body.outcome ?? "ชนเวลา"}`);
        await handleLiveRefresh();
        return;
      }
      succeed(`จองนัดสำเร็จ${body.externalEventId ? ` (${body.externalEventId})` : ""}`);
      await handleLiveRefresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับจองนัดไม่สำเร็จ");
    }
  };

  const handleReviewMinutes = async (minutesId: string, action: "publish" | "retract") => {
    if (!token || !switcher.activeProject || !sessionUserId) return;
    try {
      const res = await fetch(
        new URL(
          `/api/v1/projects/${switcher.activeProject.id}/meetings/minutes/${minutesId}/review`,
          apiBaseUrl,
        ),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action, reviewerId: sessionUserId }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        fail(`อัปเดตรายงานประชุมไม่สำเร็จ (${res.status}): ${body.error ?? "ไม่สำเร็จ"}`);
        return;
      }
      succeed(
        action === "publish"
          ? "เผยแพร่รายงานประชุมเข้าสู่ระบบค้นหาของโครงการแล้ว"
          : "ถอนรายงานประชุมและนำออกจากผลค้นหาแล้ว",
      );
      await handleLiveRefresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับรายงานประชุมไม่สำเร็จ");
    }
  };

  const handleMeetingSuggest = async (isOpen: () => boolean) => {
    if (!token || !switcher.activeProject || !meetingSuggestInput.trim()) return;
    setMeetingSuggestReply(null);
    try {
      const res = await fetch(
        new URL(`/api/v1/projects/${switcher.activeProject.id}/meetings/suggest`, apiBaseUrl),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            message: meetingSuggestInput.trim(),
            botMentioned: meetingMentionBot,
          }),
        },
      );
      if (!res.ok) {
        if (isOpen()) fail("ขอข้อเสนอจาก KYRON ไม่สำเร็จ กรุณาลองใหม่");
        return;
      }
      const reply = await res.json();
      if (isOpen()) setMeetingSuggestReply(reply);
    } catch {
      if (isOpen()) fail("เชื่อมต่อ API สำหรับข้อเสนอระหว่างประชุมไม่สำเร็จ");
    }
  };

  useEffect(() => {
    syncUrl(tab, switcher.selectedProjectId);
  }, [syncUrl, tab, switcher.selectedProjectId]);

  const activeProject = switcher.activeProject;
  const isManager = isProjectManager(activeProject?.role);
  const pendingAction = pendingChange?.projectId === openProjectId ? pendingChange?.key : undefined;
  const busy = pendingAction !== undefined;
  /** While one change runs, every action button is off and its own button shows the spinner. */
  const actionProps = (key: string, action: () => Promise<void>) => ({
    busy: pendingAction === key,
    disabled: busy,
    onClick: () => void runAction(key, action),
  });
  const page = PAGES[tab];
  const selectProject = (projectId: string) => {
    if (token) void loadSingleProject(token, projectId);
  };
  const reloadProject = (nextScope = scope, nextGithubPage = githubPage) => {
    if (token && switcher.selectedProjectId) {
      void loadSingleProject(token, switcher.selectedProjectId, nextScope, nextGithubPage);
    }
  };

  /** What replaces the page content until the project can be shown, or null when it can. */
  const renderBlocker = () => {
    if (!token) {
      if (tab === "overview" || TABS_WITHOUT_VIEWS.has(tab)) return null;
      return (
        <EmptyState title="เข้าสู่ระบบเพื่อดูหน้านี้">ระบบแสดงเฉพาะข้อมูลที่บัญชีของคุณมีสิทธิ์ในโครงการนั้น</EmptyState>
      );
    }
    if (projectList === "loading") return <LoadingState label="กำลังโหลดรายการโครงการ" />;
    if (projectList === "error") {
      return (
        <Notice
          tone="danger"
          title="โหลดรายการโครงการไม่สำเร็จ"
          action={<Button onClick={() => void loadProjectList(token)}>ลองใหม่</Button>}
        >
          ตรวจสอบการเชื่อมต่อ แล้วลองอีกครั้ง
        </Notice>
      );
    }
    if (switcher.status === "loading") {
      return <LoadingState label="กำลังโหลดโครงการที่เลือก ข้อมูลโครงการเดิมถูกซ่อนแล้ว" />;
    }
    if (switcher.status === "denied") {
      return (
        <Notice tone="danger" title="ไม่มีสิทธิ์เข้าถึงโครงการ">
          {switcher.errorMessage}
        </Notice>
      );
    }
    if (switcher.status === "error") {
      return (
        <Notice
          tone="danger"
          title="โหลดโครงการไม่สำเร็จ"
          action={<Button onClick={() => reloadProject()}>ลองใหม่</Button>}
        >
          {switcher.errorMessage}
        </Notice>
      );
    }
    if (!activeProject) {
      return (
        <EmptyState title="ยังไม่มีโครงการ">
          ขอให้ Owner หรือ Maintainer เพิ่มบัญชีนี้เข้าโครงการ แล้วเข้าสู่ระบบอีกครั้ง
        </EmptyState>
      );
    }
    // With viewsError, the notice above the page explains the failure and offers a retry.
    if (views || viewsError || TABS_WITHOUT_VIEWS.has(tab)) return null;
    return <LoadingState label={`กำลังโหลด${page.title}`} />;
  };
  const blocker = renderBlocker();
  const shownTab = blocker ? null : tab;

  return (
    <div className="lg:flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-action focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-on-fill"
      >
        ข้ามไปยังเนื้อหาหลัก
      </a>

      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-5 overflow-y-auto border-r border-line bg-surface px-3 py-5 lg:flex">
        <div className="px-3">
          <Brand />
        </div>
        {projects.length > 0 && (
          <div>
            <ProjectSwitcher
              projects={projects}
              selectedId={switcher.selectedProjectId}
              onSelect={selectProject}
            />
          </div>
        )}
        <WorkspaceNav current={tab} onSelect={handleTabChange} />
        {userLabel && (
          <div className="mt-auto">
            <Account userLabel={userLabel} onSignOut={handleSignOut} />
          </div>
        )}
      </aside>

      <div className="min-w-0 flex-1">
        <header className="border-b border-line bg-surface px-4 py-2.5 md:px-6 lg:hidden">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Brand />
            <div className="flex min-w-0 max-w-72 flex-1 basis-28">
              <ProjectSwitcher
                compact
                projects={projects}
                selectedId={switcher.selectedProjectId}
                onSelect={selectProject}
              />
            </div>
          </div>
        </header>

        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          className="mx-auto max-w-[75rem] space-y-6 px-4 [&>section+section]:mt-8 pt-6 pb-[calc(var(--bottom-bar)+2rem)] outline-none md:px-6 lg:px-8 lg:pt-8 xl:px-12"
        >
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0 flex-1 basis-72 space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] lg:text-3xl">
                {tab === "overview" && activeProject ? activeProject.name : page.title}
              </h1>
              <p className="max-w-[65ch] text-sm text-muted">
                {tab === "overview" && activeProject ? activeProject.summary : page.description}
              </p>
            </div>
            {tab === "overview" && activeProject && (
              <div className="w-full sm:w-60">
                <label htmlFor="progress-scope" className="mb-1.5 block text-xs text-muted">
                  ขอบเขตการคำนวณความคืบหน้า
                </label>
                <select
                  id="progress-scope"
                  value={scope}
                  onChange={(event) => {
                    const nextScope = event.target.value as ProgressScope;
                    setScope(nextScope);
                    reloadProject(nextScope, 1);
                  }}
                  className={fieldClass}
                >
                  {Object.entries(SCOPE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </header>

          {!token && (
            <Panel className="grid gap-6 p-4 sm:p-6 md:grid-cols-2">
              <form onSubmit={handleLogin} className="space-y-4">
                <h2 className="text-lg font-semibold">เข้าสู่ระบบตัวอย่าง</h2>
                <Field id="login-email" label="อีเมล">
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    aria-invalid={authError ? true : undefined}
                    aria-describedby={authError ? "login-error" : "login-hint"}
                    className={fieldClass}
                  />
                  {authError ? (
                    <p id="login-error" role="alert" className="text-sm text-danger-text">
                      {authError}
                    </p>
                  ) : (
                    <p id="login-hint" className="text-sm text-muted">
                      บัญชีตัวอย่างคือ lead@example.com และ dev@example.com
                    </p>
                  )}
                </Field>
                <Button
                  type="submit"
                  variant="primary"
                  busy={authBusy}
                  className="w-full sm:w-auto"
                >
                  {authBusy ? "กำลังเข้าสู่ระบบ" : "เข้าสู่ระบบ"}
                </Button>
              </form>
              {installerUrl && (
                <section
                  aria-label="แอปสำหรับ Windows"
                  className="space-y-4 border-t border-line pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-6"
                >
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold">แอปสำหรับ Windows</h2>
                    <p className="text-sm text-muted">
                      ใช้บนเว็บนี้ได้เลย หรือติดตั้งแอปซึ่งใช้ข้อมูลชุดเดียวกัน เปิดแอปครั้งแรกให้ใส่ที่อยู่เว็บนี้
                    </p>
                  </div>
                  <a
                    href={installerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonClass("secondary")}
                  >
                    <DownloadSimpleIcon aria-hidden className="size-5 shrink-0" />
                    ดาวน์โหลดสำหรับ Windows
                  </a>
                </section>
              )}
            </Panel>
          )}

          {token && views && (
            <div className="flex items-center justify-between gap-3 text-xs text-muted">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <StatusBadge meta={CONNECTION_STATUS[liveState.connectionState]} />
                {liveState.lastRefreshedAt && (
                  <span>
                    อัปเดตเมื่อ <Time value={liveState.lastRefreshedAt} />
                  </span>
                )}
              </div>
              <Button
                variant="quiet"
                onClick={() => void handleLiveRefresh()}
                disabled={liveState.connectionState === "reconnecting"}
                className="shrink-0 md:-mr-4"
              >
                <ArrowClockwiseIcon aria-hidden className="size-5 shrink-0" />
                <span className="sr-only sm:not-sr-only">รีเฟรชข้อมูล</span>
              </Button>
            </div>
          )}

          {views && liveState.revokedNotice && (
            <Notice tone="danger">{liveState.revokedNotice}</Notice>
          )}

          {views && liveState.staleReason && (
            <Notice tone="warning" title={CONNECTION_STATUS.stale.label}>
              <p>{liveState.staleReason}</p>
              {views.githubActivity.freshness.isStale && (
                <p>
                  ซิงก์ GitHub ครบล่าสุดเมื่อ{" "}
                  {views.githubActivity.freshness.lastSyncedAt ? (
                    <Time value={views.githubActivity.freshness.lastSyncedAt} />
                  ) : (
                    "ไม่ทราบเวลา"
                  )}
                </p>
              )}
            </Notice>
          )}

          {token && viewsError && (
            <Notice tone="danger" action={<Button onClick={() => reloadProject()}>ลองใหม่</Button>}>
              {viewsError}
            </Notice>
          )}

          {blocker}

          {tab === "overview" && !token && !initialSeed.ok && (
            <Notice
              tone="danger"
              title={`โหลดข้อมูลตัวอย่างไม่สำเร็จ (${initialSeed.kind})`}
              action={<Button onClick={() => window.location.reload()}>ลองใหม่</Button>}
            >
              {initialSeed.message}
            </Notice>
          )}

          {tab === "overview" && !token && initialSeed.ok && (
            <section className="space-y-3">
              <SectionTitle>โครงการตัวอย่าง</SectionTitle>
              <PanelList>
                {initialSeed.workspace.projects.map((project) => (
                  <li
                    key={project.id}
                    className="flex flex-wrap items-center gap-x-8 gap-y-3 p-4 text-sm"
                  >
                    <div className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
                      <h3 className="text-base font-semibold">{project.name}</h3>
                      <p className="max-w-[65ch] text-muted">{project.summary}</p>
                    </div>
                    <div className="w-full space-y-2 sm:w-56">
                      <div className="flex items-center justify-between gap-3">
                        <StatusBadge
                          meta={READINESS_STATUS[project.readiness]}
                          value={project.readiness}
                        />
                        <span className="tabular-nums">
                          <span className="font-medium">{project.progressPercent}%</span>{" "}
                          <span className="text-xs text-muted">
                            ({project.completedTasks}/{project.totalTasks})
                          </span>
                        </span>
                      </div>
                      <ProgressBar percent={project.progressPercent} />
                    </div>
                  </li>
                ))}
              </PanelList>
            </section>
          )}

          {shownTab === "overview" &&
            token &&
            views &&
            (views.viewState.work === "empty" ? (
              <EmptyState title="ยังไม่มีฟีเจอร์หรืองานในโครงการนี้">
                เมื่อทีมเพิ่มฟีเจอร์ ความคืบหน้าจะแสดงที่นี่
              </EmptyState>
            ) : (
              <>
                <Panel className="space-y-3 p-4 sm:p-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <h2 className="font-semibold">ความคืบหน้ารวม</h2>
                    <p className="tabular-nums">
                      {views.progress.progressPercent === null ? (
                        UNCERTAINTY_LABELS.zero_denominator
                      ) : (
                        <>
                          <strong className="font-semibold">
                            {views.progress.progressPercent}%
                          </strong>{" "}
                          <span className="text-sm text-muted">
                            เสร็จ {views.progress.completedTasks} จาก {views.progress.totalTasks} งาน
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <ProgressBar percent={views.progress.progressPercent} />
                </Panel>
                <Panel className="overflow-x-auto">
                  <table className="data-table">
                    <caption className="sr-only">ความคืบหน้าของแต่ละฟีเจอร์</caption>
                    <thead>
                      <tr>
                        <th scope="col">ฟีเจอร์</th>
                        <th scope="col" className="hidden sm:table-cell">
                          สถานะ
                        </th>
                        <th scope="col" className="w-28 text-right sm:w-44">
                          ความคืบหน้า
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {views.progress.features.map((feature) => (
                        <tr key={feature.featureId}>
                          <th scope="row">
                            {feature.title}
                            <span className="mt-1.5 block sm:hidden">
                              <StatusBadge
                                meta={WORK_STATUS[feature.status]}
                                value={feature.status}
                              />
                            </span>
                            {feature.uncertainties.length > 0 && (
                              <span className="mt-1 block text-xs font-normal text-warning-text">
                                ข้อจำกัด:{" "}
                                {feature.uncertainties
                                  .map((item) => UNCERTAINTY_LABELS[item] ?? item)
                                  .join(", ")}
                              </span>
                            )}
                          </th>
                          <td className="hidden sm:table-cell">
                            <StatusBadge
                              meta={WORK_STATUS[feature.status]}
                              value={feature.status}
                            />
                          </td>
                          <td className="space-y-2 text-right tabular-nums">
                            {feature.progressPercent === null ? (
                              <span className="text-muted">ยังไม่มีงาน</span>
                            ) : (
                              <>
                                <span className="font-medium">{feature.progressPercent}%</span>{" "}
                                <span className="text-xs text-muted">
                                  ({feature.completedTasks}/{feature.totalTasks})
                                </span>
                                <ProgressBar percent={feature.progressPercent} />
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>
              </>
            ))}

          {shownTab === "api" &&
            views &&
            (views.viewState.api === "empty" ? (
              <EmptyState title="ยังไม่มีแผน API ในโครงการนี้">
                เมื่อทีมเพิ่มแผน API ความพร้อมของแต่ละสภาพแวดล้อมจะแสดงที่นี่
              </EmptyState>
            ) : (
              <Panel className="overflow-x-auto">
                <table className="data-table">
                  <caption className="sr-only">ความพร้อมของ API แต่ละเส้นทาง</caption>
                  <thead>
                    <tr>
                      <th scope="col">เส้นทาง</th>
                      <th scope="col" className="hidden sm:table-cell">
                        สภาพแวดล้อม
                      </th>
                      <th scope="col" className="hidden text-right sm:table-cell">
                        เวอร์ชัน
                      </th>
                      <th scope="col">ความพร้อม</th>
                    </tr>
                  </thead>
                  <tbody>
                    {views.apiPlans.map((plan) => (
                      <tr key={plan.id}>
                        <th scope="row" className="font-mono">
                          {plan.method} {plan.path}
                          <span className="mt-1 block font-sans text-xs font-normal text-muted sm:hidden">
                            {ENVIRONMENT_LABELS[plan.environment] ?? plan.environment} เวอร์ชัน{" "}
                            {plan.version}
                          </span>
                        </th>
                        <td className="hidden sm:table-cell">
                          {ENVIRONMENT_LABELS[plan.environment] ?? plan.environment}
                        </td>
                        <td className="hidden text-right tabular-nums sm:table-cell">
                          {plan.version}
                        </td>
                        <td>
                          <StatusBadge
                            meta={READINESS_STATUS[plan.readiness]}
                            value={plan.readiness}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>
            ))}

          {shownTab === "github" && views && (
            <>
              <section className="space-y-3">
                <SectionTitle>Repository ที่อนุมัติแล้ว ({views.githubRepositories.length})</SectionTitle>
                {views.githubRepositories.length === 0 ? (
                  <EmptyState title="ยังไม่มี repository ที่ผูกกับโครงการนี้" />
                ) : (
                  <PanelList>
                    {views.githubRepositories.map((repo) => (
                      <li
                        key={repo.id}
                        className="flex flex-wrap items-center justify-between gap-3 p-4"
                      >
                        <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
                          <span className="font-mono font-medium">{repo.fullName}</span>{" "}
                          <span className="text-muted">อ่านอย่างเดียว</span>
                        </p>
                        <Button
                          variant="dangerQuiet"
                          aria-label={`เพิกถอนสิทธิ์ ${repo.fullName}`}
                          disabled={busy}
                          busy={pendingAction === `repo:${repo.id}`}
                          onClick={() =>
                            setConfirmRequest({
                              title: "เพิกถอนสิทธิ์อ่าน repository",
                              body: `KYRON จะหยุดอ่าน ${repo.fullName} ในโครงการนี้ จนกว่าจะอนุมัติใหม่`,
                              confirmLabel: "เพิกถอนสิทธิ์",
                              onConfirm: () =>
                                void runAction(`repo:${repo.id}`, () =>
                                  handleRevokeRepository(repo.id),
                                ),
                            })
                          }
                        >
                          เพิกถอนสิทธิ์
                        </Button>
                      </li>
                    ))}
                  </PanelList>
                )}
              </section>

              <section className="space-y-3">
                <SectionTitle>PR, Issue และ Commit</SectionTitle>
                {views.viewState.github === "empty" ? (
                  <EmptyState title="ยังไม่มีกิจกรรม GitHub ที่ซิงก์ในโครงการนี้" />
                ) : (
                  <>
                    <PanelList>
                      {views.githubActivity.items.map((item) => (
                        <li
                          key={item.id}
                          className="flex flex-wrap items-baseline gap-x-3 gap-y-1 p-4"
                        >
                          <span className="w-16 shrink-0">
                            <Tag>{item.kind.toUpperCase()}</Tag>
                          </span>
                          <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className={`text-sm font-medium ${sourceClass}`}
                            >
                              {item.title}
                            </a>
                            <p className="text-xs text-muted">
                              {item.state} โดย {item.author} ซิงก์เมื่อ <Time value={item.syncedAt} />
                            </p>
                          </div>
                        </li>
                      ))}
                    </PanelList>
                    <nav
                      aria-label="หน้าของรายการ GitHub"
                      className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted"
                    >
                      <p className="tabular-nums">
                        หน้า {githubPage} จาก{" "}
                        {Math.max(
                          1,
                          Math.ceil(views.githubActivity.total / views.githubActivity.pageSize),
                        )}{" "}
                        ทั้งหมด {views.githubActivity.total} รายการ
                      </p>
                      <div className="flex gap-2">
                        <Button
                          disabled={githubPage <= 1}
                          onClick={() => reloadProject(scope, githubPage - 1)}
                        >
                          ก่อนหน้า
                        </Button>
                        <Button
                          disabled={
                            githubPage * views.githubActivity.pageSize >= views.githubActivity.total
                          }
                          onClick={() => reloadProject(scope, githubPage + 1)}
                        >
                          ถัดไป
                        </Button>
                      </div>
                    </nav>
                  </>
                )}
              </section>
            </>
          )}

          {shownTab === "knowledge" && views && (
            <>
              <section className="space-y-3">
                <SectionTitle>ค้นหาในเอกสาร</SectionTitle>
                <form onSubmit={handleSearchDocuments} className="flex flex-wrap items-end gap-3">
                  <Field id="document-search" label="คำค้น" className="min-w-0 flex-1 basis-60">
                    <input
                      id="document-search"
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="เช่น signed webhook หรือ ลดความล่าช้า"
                      className={fieldClass}
                    />
                  </Field>
                  <Button
                    type="submit"
                    variant="primary"
                    busy={isAsking("search")}
                    disabled={!searchQuery.trim()}
                  >
                    {isAsking("search") ? "กำลังค้นหา" : "ค้นหาเอกสาร"}
                  </Button>
                </form>
                <div aria-live="polite">
                  {searchResult && (
                    <div className="space-y-3">
                      <p className="text-sm text-muted">
                        พบ {searchResult.hits.length} ข้อความ{" "}
                        <span className="font-mono text-xs [overflow-wrap:anywhere]">
                          ({searchResult.searchMode}, {searchResult.embeddingVersion})
                        </span>
                      </p>
                      {searchResult.hits.length === 0 ? (
                        <EmptyState title="ไม่พบข้อความที่ตรงกับคำค้น">
                          ลองใช้คำที่สั้นลง หรือคำที่ปรากฏในเอกสารโดยตรง
                        </EmptyState>
                      ) : (
                        <PanelList>
                          {searchResult.hits.map((hit) => (
                            <li
                              key={hit.passageId}
                              className="space-y-1.5 p-4 text-sm [overflow-wrap:anywhere]"
                            >
                              <h3 className="font-semibold">
                                {hit.title}{" "}
                                <span className="font-normal text-muted">
                                  รุ่น {hit.revisionNumber} ส่วนที่ {hit.passageIndex}
                                </span>
                              </h3>
                              <p className="max-w-[75ch]">{hit.snippet}</p>
                              <p className="font-mono text-xs text-muted">
                                คะแนน {hit.hybridScore}, {hit.embeddingVersion}
                              </p>
                              <button
                                type="button"
                                onClick={() => handleInspectLocator(hit.sourceLocator)}
                                className={sourceClass}
                              >
                                <FileTextIcon aria-hidden className="size-4 shrink-0" />
                                <span>
                                  เปิดต้นทาง{" "}
                                  <span className="font-mono text-xs">{hit.passageLocator}</span>
                                </span>
                              </button>
                            </li>
                          ))}
                        </PanelList>
                      )}
                    </div>
                  )}
                </div>
              </section>

              <section className="space-y-3">
                <SectionTitle hint="แต่ละมติเรียงจากรุ่นแรกไปรุ่นล่าสุด พร้อมหลักฐานที่ใช้ตัดสินใจ">
                  มติและหลักฐาน
                </SectionTitle>
                {views.decisions.length === 0 ? (
                  <EmptyState title="ยังไม่มีมติในโครงการนี้" />
                ) : (
                  buildEvidenceTraceChains(
                    views.decisions,
                    views.documents,
                    views.githubActivity.items,
                  ).map((chain) => (
                    <Panel key={chain.decisionKey}>
                      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
                        <div className="min-w-0 [overflow-wrap:anywhere]">
                          <h3 className="font-semibold">{chain.title}</h3>
                          <p className="font-mono text-xs text-muted">{chain.decisionKey}</p>
                        </div>
                        <StatusBadge
                          meta={DECISION_STATUS[chain.currentStatus]}
                          value={chain.currentStatus}
                        />
                      </div>
                      <ol className="divide-y divide-line border-t border-line">
                        {chain.steps.map(({ decision, evidenceNodes }) => {
                          const approval = draftApproval(decision.status, activeProject?.role);
                          const evidence = selectedEvidenceByDecision[decision.id] ?? "";
                          return (
                            <li
                              key={decision.id}
                              className="space-y-2 p-4 text-sm [overflow-wrap:anywhere]"
                            >
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                                <span className="text-sm font-semibold text-text">
                                  รุ่น {decision.revisionNumber}
                                </span>
                                <StatusBadge
                                  meta={DECISION_STATUS[decision.status]}
                                  value={decision.status}
                                />
                                <span>
                                  ผู้ตรวจ{" "}
                                  {decision.reviewerId ? (
                                    <span className="font-mono">{decision.reviewerId}</span>
                                  ) : (
                                    "ยังไม่มี"
                                  )}
                                </span>
                                <span>
                                  {decision.effectiveAt ? (
                                    <>
                                      มีผล <Time value={decision.effectiveAt} />
                                    </>
                                  ) : (
                                    "ยังไม่มีผล"
                                  )}
                                </span>
                              </div>
                              <p className="max-w-[75ch] font-medium">{decision.decision}</p>
                              <p className="max-w-[75ch] text-muted">เหตุผล: {decision.rationale}</p>
                              {decision.alternatives.length > 0 && (
                                <p className="max-w-[75ch] text-muted">
                                  ทางเลือกที่พิจารณา: {decision.alternatives.join(", ")}
                                </p>
                              )}
                              {evidenceNodes.length === 0 ? (
                                <StatusBadge
                                  meta={{ label: "ยังไม่มีหลักฐาน จึงยืนยันไม่ได้", tone: "danger" }}
                                />
                              ) : (
                                <ul
                                  aria-label="หลักฐาน"
                                  className="flex flex-wrap items-center gap-x-5 gap-y-1"
                                >
                                  {evidenceNodes.map((node) => (
                                    <li key={node.locator}>
                                      {node.href ? (
                                        <a
                                          href={node.href}
                                          target="_blank"
                                          rel="noreferrer"
                                          className={sourceClass}
                                        >
                                          <ArrowSquareOutIcon
                                            aria-hidden
                                            className="size-4 shrink-0"
                                          />
                                          {node.label}
                                        </a>
                                      ) : node.unavailable ? (
                                        <span className="inline-flex items-center gap-1.5 text-danger-text">
                                          <WarningCircleIcon
                                            aria-hidden
                                            className="size-4 shrink-0"
                                          />
                                          เอกสารถูกเพิกถอนหรือเปิดไม่ได้: {node.locator}
                                        </span>
                                      ) : node.kind === "reference" ? (
                                        <span className="font-mono text-xs text-muted">
                                          {node.label}
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => handleInspectLocator(node.locator)}
                                          className={sourceClass}
                                        >
                                          <FileTextIcon aria-hidden className="size-4 shrink-0" />
                                          {node.label}
                                        </button>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}

                              {approval === "waiting" && (
                                <p className="text-muted">รอ owner หรือ maintainer ของโปรเจกต์ยืนยัน</p>
                              )}
                              {approval === "confirm" && (
                                <div className="flex flex-wrap items-end gap-3 pt-1">
                                  {views.documents.length > 0 && (
                                    <>
                                      <Field
                                        id={`evidence-${decision.id}`}
                                        label="เอกสารหลักฐาน"
                                        className="min-w-0 flex-1 basis-60 sm:max-w-sm"
                                      >
                                        <select
                                          id={`evidence-${decision.id}`}
                                          value={evidence}
                                          onChange={(event) =>
                                            setSelectedEvidenceByDecision((prev) => ({
                                              ...prev,
                                              [decision.id]: event.target.value,
                                            }))
                                          }
                                          className={fieldClass}
                                        >
                                          <option value="">เลือกเอกสารหลักฐาน</option>
                                          {views.documents.map((doc) => (
                                            <option key={doc.id} value={doc.sourceLocator}>
                                              {doc.title} (รุ่น {doc.revisionNumber})
                                            </option>
                                          ))}
                                        </select>
                                      </Field>
                                      <Button
                                        variant="primary"
                                        {...actionProps(`confirm:${decision.id}`, () =>
                                          handleConfirmDraft(decision.id, evidence || undefined),
                                        )}
                                        disabled={
                                          busy ||
                                          (!evidence && decision.sourceLocators.length === 0)
                                        }
                                      >
                                        ยืนยันมติพร้อมแนบหลักฐาน
                                      </Button>
                                    </>
                                  )}
                                  {decision.sourceLocators.length === 0 && (
                                    <Button
                                      {...actionProps(`confirm:${decision.id}`, () =>
                                        handleConfirmDraft(decision.id),
                                      )}
                                    >
                                      ทดลองยืนยันโดยไม่มีหลักฐาน (ระบบต้องบล็อก)
                                    </Button>
                                  )}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    </Panel>
                  ))
                )}
              </section>

              <section className="space-y-3">
                <SectionTitle>เอกสารต้นทาง ({views.documents.length})</SectionTitle>
                {views.documents.length === 0 ? (
                  <EmptyState title="ยังไม่มีเอกสารในโครงการนี้" />
                ) : (
                  <Panel className="divide-y divide-line overflow-hidden">
                    {views.documents.map((doc) => {
                      const highlighted = highlightedLocator === doc.sourceLocator;
                      return (
                        <article
                          key={doc.id}
                          ref={highlighted ? highlightRef : undefined}
                          tabIndex={highlighted ? -1 : undefined}
                          className={`space-y-2 p-4 text-sm -outline-offset-2 transition-colors [overflow-wrap:anywhere] ${
                            highlighted ? "bg-action-soft" : ""
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <h3 className="font-semibold">
                              {doc.title}{" "}
                              <span className="font-normal text-muted">
                                รุ่น {doc.revisionNumber}
                              </span>
                            </h3>
                            {highlighted && (
                              <StatusBadge meta={{ label: "หลักฐานที่เปิดอยู่", tone: "action" }} />
                            )}
                          </div>
                          <p className="font-mono text-xs text-muted">
                            {doc.filename}, sha256 {doc.sha256.slice(0, 12)}…
                            <span className="block">{doc.sourceLocator}</span>
                          </p>
                          <p className="max-w-[75ch] whitespace-pre-wrap">{doc.content}</p>
                        </article>
                      );
                    })}
                  </Panel>
                )}
              </section>
            </>
          )}

          {shownTab === "kyron" && (
            <div className="max-w-3xl space-y-6">
              <form onSubmit={handleAskKyron} className="space-y-4">
                <Field id="kyron-question" label="คำถาม">
                  <textarea
                    id="kyron-question"
                    rows={3}
                    value={kyronQuestion}
                    onChange={(event) => setKyronQuestion(event.target.value)}
                    className={fieldClass}
                  />
                </Field>
                <fieldset className="space-y-2">
                  <legend className="text-sm text-muted">ลองใช้คำถามตัวอย่าง</legend>
                  <div className="flex flex-wrap gap-2">
                    {KYRON_EXAMPLES.map((example) => (
                      <Button
                        key={example.label}
                        onClick={() => {
                          setKyronQuestion(example.question);
                          setKyronAsOf(example.asOf);
                        }}
                      >
                        {example.label}
                      </Button>
                    ))}
                  </div>
                </fieldset>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <Field id="kyron-as-of" label="อ้างอิงมติ ณ วันที่" className="w-full sm:w-64">
                    <select
                      id="kyron-as-of"
                      value={kyronAsOf}
                      onChange={(event) => setKyronAsOf(event.target.value)}
                      className={fieldClass}
                    >
                      <option value="">ล่าสุด</option>
                      <option value="2026-10-15T00:00:00.000Z">15 ตุลาคม 2026</option>
                      <option value="2026-12-01T00:00:00.000Z">1 ธันวาคม 2026</option>
                    </select>
                  </Field>
                  <Button
                    type="submit"
                    variant="primary"
                    busy={isAsking("kyron")}
                    disabled={!activeProject || !kyronQuestion.trim()}
                    className="w-full sm:w-auto"
                  >
                    {isAsking("kyron") ? "กำลังค้นหาหลักฐาน" : token ? "ถาม KYRON" : "เข้าสู่ระบบเพื่อถาม"}
                  </Button>
                </div>
              </form>
              <div aria-live="polite">
                {kyronReply && (
                  <Panel className="enter-up space-y-4 p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                      <StatusBadge
                        meta={KYRON_STATUS[kyronReply.status]}
                        value={kyronReply.status}
                      />
                      {kyronReply.observedAt && (
                        <span>
                          ข้อมูล ณ <Time value={kyronReply.observedAt} />
                        </span>
                      )}
                    </div>
                    <p className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {kyronReply.answer ?? kyronReply.safeMessage ?? kyronReply.formattedReply}
                    </p>
                    {kyronReply.citations && kyronReply.citations.length > 0 && (
                      <div className="space-y-2 border-t border-line pt-4 text-sm">
                        <h2 className="font-semibold">หลักฐานอ้างอิง</h2>
                        <ul className="space-y-1">
                          {kyronReply.citations.map((citation) => (
                            <li
                              key={citation.id}
                              className="flex items-center gap-2 [overflow-wrap:anywhere]"
                            >
                              <Tag tone="assistant">{citation.id}</Tag>
                              {/^https?:\/\//i.test(citation.url) ? (
                                <a
                                  href={citation.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={sourceClass}
                                >
                                  {citation.label}
                                  <ArrowSquareOutIcon aria-hidden className="size-4 shrink-0" />
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleInspectLocator(citation.url)}
                                  className={sourceClass}
                                >
                                  <span>
                                    {citation.label}{" "}
                                    <span className="font-mono text-xs">({citation.url})</span>
                                  </span>
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </Panel>
                )}
              </div>
            </div>
          )}

          {shownTab === "my-work" && views && !views.myWork && (
            <EmptyState title="ยังไม่มีข้อมูลงานของฉันในโครงการนี้" />
          )}

          {shownTab === "my-work" && views?.myWork && (
            <>
              <Panel className="p-4 sm:p-5">
                <dl className="flex flex-wrap gap-x-10 gap-y-4 text-sm">
                  <div>
                    <dt className="text-muted">ความคืบหน้าตามน้ำหนัก</dt>
                    <dd className="font-semibold tabular-nums">
                      {views.myWork.progressPercent === null
                        ? UNCERTAINTY_LABELS.zero_denominator
                        : `${views.myWork.progressPercent}%`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">น้ำหนักที่เสร็จ</dt>
                    <dd className="font-semibold tabular-nums">
                      {views.myWork.completedWeight} จาก {views.myWork.totalWeight}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">งานที่นับ</dt>
                    <dd className="font-semibold tabular-nums">
                      {views.myWork.countedTaskCount} งาน{" "}
                      <span className="font-normal text-muted">
                        ไม่นับงานแม่ {views.myWork.excludedParentCount} งาน
                      </span>
                    </dd>
                  </div>
                </dl>
              </Panel>
              {views.myWork.tasks.length === 0 ? (
                <EmptyState title="คุณยังไม่มีงานที่ได้รับมอบหมายในโครงการนี้" />
              ) : (
                <Panel className="overflow-x-auto">
                  <table className="data-table">
                    <caption className="sr-only">งานที่ได้รับมอบหมาย</caption>
                    <thead>
                      <tr>
                        <th scope="col">งาน</th>
                        <th scope="col">สถานะ</th>
                        <th scope="col" className="text-right">
                          น้ำหนัก
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {views.myWork.tasks.map((task) => (
                        <tr key={task.taskId}>
                          <th scope="row">
                            {task.title}
                            {!task.countedInTotal && (
                              <span className="block text-xs font-normal text-muted">
                                ไม่บวกซ้ำ เพราะนับงานย่อยแล้ว
                              </span>
                            )}
                          </th>
                          <td className="whitespace-nowrap">
                            <StatusBadge meta={WORK_STATUS[task.status]} value={task.status} />
                          </td>
                          <td className="text-right tabular-nums">{task.weight}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>
              )}
            </>
          )}

          {shownTab === "meetings" && views && (
            <>
              <section className="space-y-3">
                <SectionTitle hint="KYRON ตอบเฉพาะเมื่อถูกเรียกด้วย @KYRON">
                  ขอข้อเสนอระหว่างประชุม
                </SectionTitle>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runAction("suggest", () => runQuestion("suggest", handleMeetingSuggest));
                  }}
                  className="space-y-3"
                >
                  <Field id="meeting-message" label="ข้อความในประชุม">
                    <input
                      id="meeting-message"
                      type="text"
                      value={meetingSuggestInput}
                      onChange={(event) => setMeetingSuggestInput(event.target.value)}
                      className={fieldClass}
                    />
                  </Field>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="flex min-h-11 items-center gap-3 text-sm pointer-fine:min-h-8">
                      <input
                        type="checkbox"
                        checked={meetingMentionBot}
                        onChange={(event) => setMeetingMentionBot(event.target.checked)}
                        className="size-5 shrink-0 accent-action"
                      />
                      เรียก @KYRON ในข้อความนี้
                    </label>
                    <Button
                      type="submit"
                      variant="primary"
                      busy={pendingAction === "suggest"}
                      disabled={busy || !meetingSuggestInput.trim()}
                    >
                      ส่งข้อความทดสอบ
                    </Button>
                  </div>
                </form>
                <div aria-live="polite">
                  {meetingSuggestReply?.silent && (
                    <p className="text-sm text-muted">
                      KYRON ไม่ตอบ เพราะข้อความนี้ไม่ได้เรียก @KYRON (silent=true)
                    </p>
                  )}
                  {meetingSuggestReply && !meetingSuggestReply.silent && (
                    <Panel className="divide-y divide-line text-sm [overflow-wrap:anywhere]">
                      <div className="space-y-2 p-4">
                        <h3 className="font-semibold">ข้อเสนอที่ยังไม่ยืนยัน</h3>
                        {meetingSuggestReply.suggestions.map((suggestion) => (
                          <p key={suggestion.idea}>
                            <Tag tone="warning">{suggestion.label}</Tag> {suggestion.idea}
                          </p>
                        ))}
                      </div>
                      <div className="space-y-2 p-4">
                        <h3 className="font-semibold">ข้อเท็จจริงจากมติที่ยืนยันแล้ว</h3>
                        {meetingSuggestReply.confirmedFacts.length === 0 ? (
                          <p className="text-muted">ยังไม่มีมติที่ยืนยัน</p>
                        ) : (
                          meetingSuggestReply.confirmedFacts.map((fact) => (
                            <p key={fact.citationId}>
                              <Tag tone="assistant">{fact.citationId}</Tag> {fact.summary}
                            </p>
                          ))
                        )}
                      </div>
                    </Panel>
                  )}
                </div>
              </section>

              <section className="space-y-3">
                <SectionTitle>ประวัติการประชุม</SectionTitle>
                {views.meetings.length === 0 ? (
                  <EmptyState title="ยังไม่มีประวัติการประชุมในโครงการนี้" />
                ) : (
                  views.meetings.map(({ meeting, sourceLabel, tracks, ...entry }) => (
                    <Panel
                      key={meeting.id}
                      className="divide-y divide-line text-sm [overflow-wrap:anywhere]"
                    >
                      <div className="space-y-2 p-4">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                          <h3 className="mr-auto text-base font-semibold">{meeting.title}</h3>
                          <Tag tone={sourceLabel === "manual_import" ? "warning" : "neutral"}>
                            {sourceLabel}
                          </Tag>
                          <StatusBadge
                            meta={CAPTURE_STATUS[meeting.captureState]}
                            value={meeting.captureState}
                          />
                        </div>
                        <p className="max-w-[75ch]">{meeting.purpose}</p>
                        <p className="max-w-[75ch] text-xs text-muted">
                          ผู้เข้าถึง {meeting.audience}, เก็บ {meeting.retentionDays} วัน, ยินยอมแล้ว{" "}
                          {meeting.consentedUserIds.length} จาก{" "}
                          {meeting.expectedParticipantIds.length} คน (รอบ {meeting.consentRound}),{" "}
                          {tracks.length} แทร็กเสียง, วิธีหยุดบันทึก: {meeting.stopControl}
                        </p>
                      </div>

                      {entry.transcriptSegments.length > 0 && (
                        <div className="space-y-3 p-4">
                          <h4 className="font-semibold">บทถอดเสียง</h4>
                          <ul className="space-y-3">
                            {entry.transcriptSegments.map((segment) => (
                              <li key={segment.id} className="space-y-0.5">
                                <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                                  <Tag>{segment.language.toUpperCase()}</Tag>
                                  <span className="tabular-nums">
                                    {(segment.startOffsetMs / 1000).toFixed(1)} ถึง{" "}
                                    {(segment.endOffsetMs / 1000).toFixed(1)} วินาที
                                  </span>
                                  <span>รุ่น {segment.revisionNumber}</span>
                                  {segment.speakerUncertain && (
                                    <StatusBadge meta={{ label: "ไม่แน่ใจผู้พูด", tone: "warning" }} />
                                  )}
                                </p>
                                <p className="max-w-[75ch]">{segment.text}</p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {entry.minutes.map((minutes) => (
                        <div key={minutes.id} className="space-y-2 p-4">
                          <div className="flex flex-wrap items-center gap-3">
                            <h4 className="font-semibold">
                              รายงานการประชุม รุ่น {minutes.revisionNumber}
                            </h4>
                            <StatusBadge
                              meta={MINUTES_STATUS[minutes.status]}
                              value={minutes.status}
                            />
                            {minutes.status === "draft" && (
                              <Button
                                variant="primary"
                                className="sm:ml-auto"
                                {...actionProps(`minutes:${minutes.id}`, () =>
                                  handleReviewMinutes(minutes.id, "publish"),
                                )}
                              >
                                เผยแพร่เข้าการค้นหา
                              </Button>
                            )}
                            {minutes.status === "published" && (
                              <Button
                                variant="dangerQuiet"
                                className="sm:ml-auto"
                                {...actionProps(`minutes:${minutes.id}`, () =>
                                  handleReviewMinutes(minutes.id, "retract"),
                                )}
                              >
                                ถอนรายงาน
                              </Button>
                            )}
                          </div>
                          <p className="max-w-[75ch]">{minutes.summary}</p>
                          {minutes.proposals.length > 0 && (
                            <ul className="list-disc space-y-1 pl-5 text-muted">
                              {minutes.proposals.map((proposal) => (
                                <li key={proposal.decisionKey}>
                                  <span className="font-medium text-text">{proposal.title}</span>{" "}
                                  {PROPOSAL_LABELS[proposal.status] ?? proposal.status}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                    </Panel>
                  ))
                )}
              </section>
            </>
          )}

          {shownTab === "scheduling" &&
            views &&
            (views.schedulingRequests.length === 0 ? (
              <EmptyState title="ยังไม่มีคำขอนัดหมายในโครงการนี้" />
            ) : (
              <PanelList>
                {views.schedulingRequests.map((request) => {
                  const inbox = views.schedulingInbox.find((item) => item.requestId === request.id);
                  const respond = (action: SchedulingResponseAction, reason?: string) =>
                    actionProps(`${action}:${request.id}`, () =>
                      handleRespondSchedulingCard(request.id, request.version, action, reason),
                    );
                  return (
                    <li key={request.id} className="space-y-2 p-4 text-sm [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-3">
                        <h2 className="text-base font-semibold">{request.title}</h2>
                        <StatusBadge
                          meta={SCHEDULING_STATUS[request.status]}
                          value={request.status}
                        />
                      </div>
                      <p>
                        <Time value={request.slotStart} /> ถึง <Time value={request.slotEnd} />
                      </p>
                      <p className="text-xs text-muted">
                        คำขอรุ่น {request.version}
                        {inbox &&
                          `, กล่องแจ้งเตือน: ${
                            inbox.needsAction ? "รอคำตอบจากคุณ" : "ไม่มีสิ่งที่คุณต้องตอบ"
                          }, การแจ้งเตือน ${inbox.deliveries.length} รายการ`}
                        {request.externalEventId && (
                          <>
                            , ปฏิทิน <span className="font-mono">{request.externalEventId}</span>
                          </>
                        )}
                      </p>
                      {request.status === "pending" && inbox?.needsAction && (
                        <>
                          <div className="flex flex-wrap gap-3 pt-1">
                            <Button variant="primary" {...respond("accept")}>
                              ตอบรับ
                            </Button>
                            <Button {...respond("discuss", DISCUSS_REASON)}>ขอคุยเพิ่ม</Button>
                            <Button variant="dangerQuiet" {...respond("decline", DECLINE_REASON)}>
                              ปฏิเสธ
                            </Button>
                          </div>
                          <p className="text-xs text-muted">
                            ขอคุยเพิ่มจะส่งเหตุผล “{DISCUSS_REASON}” ส่วนปฏิเสธจะส่ง “{DECLINE_REASON}”
                          </p>
                        </>
                      )}
                      {request.status === "approved" &&
                        (isManager || request.organizerId === sessionUserId) && (
                          <Button
                            variant="primary"
                            {...actionProps(`book:${request.id}`, () =>
                              handleBookSchedulingRequest(request.id),
                            )}
                          >
                            ตรวจเวลาซ้ำและจองนัด
                          </Button>
                        )}
                    </li>
                  );
                })}
              </PanelList>
            ))}

          {shownTab === "team" && views && !views.teamAdmin && (
            <Notice tone="warning" title="บัญชีนี้ไม่มีสิทธิ์จัดการทีม">
              เฉพาะ Owner และ Maintainer ของโครงการเท่านั้นที่ดูและแก้ไขหน้านี้ได้
            </Notice>
          )}

          {shownTab === "team" && views?.teamAdmin && (
            <>
              <section className="space-y-3">
                <SectionTitle>สมาชิกโครงการ ({views.teamAdmin.members.length})</SectionTitle>
                <PanelList>
                  {views.teamAdmin.members.map((member) => (
                    <li
                      key={member.userId}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 text-sm"
                    >
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="font-medium">{member.displayName}</p>
                        <p className="text-muted">{member.email}</p>
                        <p className="mt-1 flex flex-wrap items-center gap-2">
                          <Tag>{member.role}</Tag>
                          {member.status === "revoked" && <StatusBadge meta={REVOKED} />}
                        </p>
                      </div>
                      {isManager &&
                        member.userId !== sessionUserId &&
                        !(activeProject?.role !== "owner" && member.role === "owner") && (
                          <div className="flex min-w-0 flex-wrap items-center gap-3">
                            <div className="w-36 max-w-full">
                              <select
                                aria-label={`เปลี่ยนบทบาทของ ${member.displayName}`}
                                value={member.role}
                                disabled={busy}
                                onChange={(event) => {
                                  const role = event.target.value as ProjectRole;
                                  void runAction(`role:${member.userId}`, () =>
                                    handleUpdateMemberRole(member.userId, role),
                                  );
                                }}
                                className={fieldClass}
                              >
                                {activeProject?.role === "owner" && (
                                  <option value="owner">owner</option>
                                )}
                                <option value="maintainer">maintainer</option>
                                <option value="member">member</option>
                                <option value="viewer">viewer</option>
                              </select>
                            </div>
                            {member.status === "active" && (
                              <Button
                                variant="dangerQuiet"
                                aria-label={`เพิกถอนสิทธิ์ ${member.displayName}`}
                                busy={pendingAction === `member:${member.userId}`}
                                disabled={busy}
                                onClick={() =>
                                  setConfirmRequest({
                                    title: "เพิกถอนสิทธิ์สมาชิก",
                                    body: `${member.displayName} (${member.email}) จะเข้าถึงโครงการ ${activeProject?.name} ไม่ได้ จนกว่าจะได้รับบทบาทใหม่`,
                                    confirmLabel: "เพิกถอนสิทธิ์",
                                    onConfirm: () =>
                                      void runAction(`member:${member.userId}`, () =>
                                        handleRevokeMember(member.userId),
                                      ),
                                  })
                                }
                              >
                                เพิกถอนสิทธิ์
                              </Button>
                            )}
                          </div>
                        )}
                    </li>
                  ))}
                </PanelList>
              </section>

              <section className="space-y-3">
                <SectionTitle>สุขภาพการเชื่อมต่อ</SectionTitle>
                {views.teamAdmin.integrationHealth.length === 0 ? (
                  <EmptyState title="ยังไม่มีการเชื่อมต่อในโครงการนี้" />
                ) : (
                  <PanelList>
                    {views.teamAdmin.integrationHealth.map((item) => (
                      <li
                        key={item.provider}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 text-sm"
                      >
                        <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
                          <p className="font-medium">{providerLabel(item.provider)}</p>
                          <p className="text-muted">{item.detail}</p>
                        </div>
                        <StatusBadge meta={HEALTH_STATUS[item.status]} value={item.status} />
                      </li>
                    ))}
                  </PanelList>
                )}
              </section>
            </>
          )}

          {shownTab === "integrations" && (
            <PanelList>
              {providers.map((entry) => {
                const connected = activeProject?.integrations.some(
                  (item) => item.provider === entry.provider && item.status === "connected",
                );
                const comingSoon = entry.adapterStatus === "coming_soon";
                return (
                  <li
                    key={entry.provider}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 text-sm"
                  >
                    <div className="min-w-0 flex-1 basis-64 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <h2 className="text-base font-semibold">{entry.label}</h2>
                        <StatusBadge
                          meta={
                            connected
                              ? { label: "เชื่อมต่อแล้ว", tone: "success" }
                              : comingSoon
                                ? { label: "ยังไม่เปิดให้ใช้", tone: "neutral", icon: ClockIcon }
                                : { label: "พร้อมเชื่อมต่อ", tone: "action" }
                          }
                        />
                      </div>
                      <p className="text-muted">
                        {entry.supportedCapabilities
                          .map((capability) => CAPABILITY_LABELS[capability])
                          .join(", ")}
                      </p>
                    </div>
                    <Button
                      variant={connected ? "dangerQuiet" : "secondary"}
                      aria-label={
                        isManager && !comingSoon
                          ? `${connected ? "ตัดการเชื่อมต่อ" : "เชื่อมต่อ"} ${entry.label}`
                          : undefined
                      }
                      className="w-full sm:w-52"
                      {...actionProps(`provider:${entry.provider}`, () =>
                        handleConnectIntegration(entry),
                      )}
                      disabled={comingSoon || !token || !isManager || busy}
                    >
                      {comingSoon
                        ? "รองรับในระยะถัดไป"
                        : !token
                          ? "เข้าสู่ระบบเพื่อเชื่อมต่อ"
                          : !isManager
                            ? "เฉพาะ Owner และ Maintainer"
                            : connected
                              ? "ตัดการเชื่อมต่อ"
                              : "เชื่อมต่อ"}
                    </Button>
                  </li>
                );
              })}
            </PanelList>
          )}

          {shownTab === "onboarding" && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void runAction("link", handleLinkIdentity);
              }}
              className="max-w-xl space-y-5"
            >
              <p className="text-sm text-muted">
                โครงการที่เลือก:{" "}
                <span className="font-medium text-text">{activeProject?.name ?? "ยังไม่ได้เลือก"}</span>
              </p>
              <Field id="link-provider" label="ผู้ให้บริการบัญชี">
                <select
                  id="link-provider"
                  value={linkProvider}
                  onChange={(event) => setLinkProvider(event.target.value as ProviderId)}
                  className={fieldClass}
                >
                  {providers.map((entry) => (
                    <option key={entry.provider} value={entry.provider}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="link-external-id" label="รหัสบัญชีภายนอก">
                <input
                  id="link-external-id"
                  type="text"
                  value={linkExternalId}
                  onChange={(event) => setLinkExternalId(event.target.value)}
                  aria-describedby="link-external-id-hint"
                  autoComplete="off"
                  className={fieldClass}
                />
                <p id="link-external-id-hint" className="text-sm text-muted">
                  เช่น Discord User ID อย่าง discord-user-123
                </p>
              </Field>
              <Button
                type="submit"
                variant="primary"
                busy={pendingAction === "link"}
                disabled={!token || busy || !linkExternalId.trim()}
                className="w-full sm:w-auto"
              >
                {token ? "เชื่อมบัญชี" : "เข้าสู่ระบบเพื่อเชื่อมบัญชี"}
              </Button>
            </form>
          )}
        </main>
      </div>

      <MobileBar
        current={tab}
        onSelect={handleTabChange}
        onOpenMenu={() => menuRef.current?.showModal()}
      />
      <MenuSheet ref={menuRef}>
        <WorkspaceNav current={tab} onSelect={handleTabChange} />
        {userLabel && <Account userLabel={userLabel} onSignOut={handleSignOut} />}
      </MenuSheet>
      <ConfirmDialog request={confirmRequest} onClose={closeConfirm} />
      <Toast message={actionMessage} onClose={closeToast} />
    </div>
  );
}
