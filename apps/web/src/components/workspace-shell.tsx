"use client";

import type {
  AccessibleProject,
  DocumentSearchResponse,
  IntegrationCapability,
  ProgressScope,
  ProviderCatalogEntry,
  ProviderId,
  ReadinessState,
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

const CAPABILITY_LABELS: Record<IntegrationCapability, string> = {
  chat_qa: "ถาม-ตอบผ่านแชต (Chat Q&A)",
  repo_sync: "ซิงก์โค้ดและ PR (Repo Sync)",
  calendar_scheduling: "ตรวจเวลาว่างและจองนัด (Scheduling)",
  meeting_capture: "บันทึกและสรุปประชุม (Meetings)",
};

const READINESS_META: Record<ReadinessState, { label: string; tone: string }> = {
  ready: {
    label: "พร้อมส่งมอบ (Ready)",
    tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  },
  pending_checks: {
    label: "รอตรวจรับ (Pending checks)",
    tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  blocked: {
    label: "ติดขัด (Blocked)",
    tone: "bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200",
  },
  unknown: {
    label: "ยังไม่ยืนยัน (Unknown)",
    tone: "bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  },
};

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

const DECISION_STATUS_META: Record<string, { label: string; tone: string }> = {
  confirmed: {
    label: "ยืนยันแล้ว (Confirmed)",
    tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  },
  superseded: {
    label: "ถูกแทนที่ (Superseded)",
    tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  draft: {
    label: "ร่าง (Draft — ยังไม่ยืนยัน)",
    tone: "bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  },
};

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
  const [projects, setProjects] = useState<AccessibleProject[]>([]);
  const [switcher, setSwitcher] = useState<ProjectSwitcherState>(() =>
    createInitialSwitcherState(initialProjectId),
  );
  const [views, setViews] = useState<ProjectDashboardViews | null>(null);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const [scope, setScope] = useState<ProgressScope>("all_tasks");
  const [githubPage, setGithubPage] = useState(1);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [linkProvider, setLinkProvider] = useState<ProviderId>("discord");
  const [linkExternalId, setLinkExternalId] = useState("");
  const switchRequestSeqRef = useRef(0);
  const liveRefreshSeqRef = useRef(0);
  const [kyronQuestion, setKyronQuestion] = useState("สถานะ PR 101 เป็นอย่างไร");
  const [kyronAsOf, setKyronAsOf] = useState<string>("");
  const [kyronReply, setKyronReply] = useState<KyronWebReply | null>(null);
  const [kyronBusy, setKyronBusy] = useState(false);
  const [searchQuery, setSearchQuery] = useState("signed webhook");
  const [searchResult, setSearchResult] = useState<DocumentSearchResponse | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [liveState, setLiveState] = useState<LiveRefreshState>(() => createInitialLiveState());
  const highlightedLocator = liveState.selectedSourceLocator;
  const [selectedEvidenceByDecision, setSelectedEvidenceByDecision] = useState<
    Record<string, string>
  >({});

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
    if (!token || !switcher.selectedProjectId) return;
    const targetProjectId = switcher.selectedProjectId;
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
  }, [apiBaseUrl, githubPage, scope, switcher.selectedProjectId, token]);

  const handleUpdateMemberRole = async (
    targetUserId: string,
    role: "owner" | "maintainer" | "member" | "viewer",
  ) => {
    if (!token || !switcher.activeProject) return;
    setActionMessage(null);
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
        setActionMessage(err.error ?? "อัปเดตบทบาทสมาชิกไม่สำเร็จ");
        return;
      }
      setActionMessage(`อัปเดตบทบาทเป็น ${role} เรียบร้อยแล้ว`);
      await loadSingleProject(token, switcher.activeProject.id);
    } catch {
      setActionMessage("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleRevokeMember = async (targetUserId: string) => {
    if (!token || !switcher.activeProject) return;
    setActionMessage(null);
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
        setActionMessage(err.error ?? "เพิกถอนสิทธิ์สมาชิกไม่สำเร็จ");
        return;
      }
      setActionMessage("เพิกถอนสิทธิ์สมาชิกเรียบร้อยแล้ว");
      await loadSingleProject(token, switcher.activeProject.id);
    } catch {
      setActionMessage("เชื่อมต่อ API ไม่สำเร็จ");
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

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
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

      const listRes = await fetch(new URL("/api/v1/projects", apiBaseUrl), {
        headers: { authorization: `Bearer ${session.token}` },
        cache: "no-store",
      });
      if (!listRes.ok) {
        setAuthError("โหลดรายการโครงการไม่สำเร็จ");
        return;
      }
      const listData = (await listRes.json()) as { projects: AccessibleProject[] };
      setProjects(listData.projects);
      const retained = resolveRetainedProjectId(switcher.selectedProjectId, listData.projects);
      if (retained) {
        await loadSingleProject(session.token, retained);
      } else {
        setSwitcher(createInitialSwitcherState(null));
      }
    } catch {
      setAuthError("ไม่สามารถเชื่อมต่อ KYRON API ได้ (กรุณารัน bun run dev:api)");
    }
  };

  const handleTabChange = (nextTab: WorkspaceTab) => {
    setTab(nextTab);
    setActionMessage(null);
    setMobileMenuOpen(false);
    syncUrl(nextTab, switcher.selectedProjectId);
  };

  const handleConnectIntegration = async (entry: ProviderCatalogEntry) => {
    if (!token || !switcher.activeProject) return;
    setActionMessage(null);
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
        setActionMessage(err.error ?? "ไม่สามารถอัปเดตการเชื่อมต่อได้");
        return;
      }
      setActionMessage(
        `${entry.label}: ${nextStatus === "connected" ? "เชื่อมต่อแล้ว" : "ตัดการเชื่อมต่อแล้ว"}`,
      );
      await loadSingleProject(token, switcher.activeProject.id);
    } catch {
      setActionMessage("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleLinkIdentity = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token || !linkExternalId.trim()) return;
    setActionMessage(null);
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
        setActionMessage(err.error ?? "เชื่อมบัญชีไม่สำเร็จ");
        return;
      }
      setLinkExternalId("");
      setActionMessage(`เชื่อมบัญชี ${linkProvider} เรียบร้อยแล้ว`);
    } catch {
      setActionMessage("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const handleAskKyron = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token || !switcher.activeProject || !kyronQuestion.trim()) return;
    setKyronBusy(true);
    setKyronReply(null);
    try {
      const payload: { question: string; asOf?: string } = { question: kyronQuestion.trim() };
      if (kyronAsOf) payload.asOf = kyronAsOf;
      const res = await fetch(
        new URL(`/api/v1/projects/${switcher.activeProject.id}/kyron/ask`, apiBaseUrl),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        },
      );
      const body = (await res.json()) as KyronWebReply;
      setKyronReply(body);
    } catch {
      setKyronReply({ status: "rejected", safeMessage: "ไม่สามารถติดต่อ KYRON API ได้" });
    } finally {
      setKyronBusy(false);
    }
  };

  const handleSearchDocuments = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token || !switcher.activeProject || !searchQuery.trim()) return;
    setSearchBusy(true);
    setActionMessage(null);
    try {
      const url = new URL(
        `/api/v1/projects/${switcher.activeProject.id}/documents/search`,
        apiBaseUrl,
      );
      url.searchParams.set("q", searchQuery.trim());
      const res = await fetch(url, {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionMessage(err.error ?? "ค้นหาเอกสารไม่สำเร็จ");
        return;
      }
      const data = (await res.json()) as DocumentSearchResponse;
      setSearchResult(data);
    } catch {
      setActionMessage("เชื่อมต่อ API สำหรับค้นหาเอกสารไม่สำเร็จ");
    } finally {
      setSearchBusy(false);
    }
  };

  const handleConfirmDraft = async (decisionId: string, sourceLocator?: string) => {
    if (!token || !switcher.activeProject || !sessionUserId) return;
    setActionMessage(null);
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
        setActionMessage(`ยืนยันร่างไม่สำเร็จ (${res.status}): ${body.error ?? "ขาดหลักฐานหรือผู้ตรวจ"}`);
        return;
      }
      setActionMessage("ยืนยันมติเรียบร้อยแล้ว");
      await loadSingleProject(token, switcher.activeProject.id);
    } catch {
      setActionMessage("ไม่สามารถเชื่อมต่อ API เพื่อยืนยันมติได้");
    }
  };

  const handleInspectLocator = (locator: string) => {
    setLiveState((prev) => selectSourceDrilldown(prev, locator));
    setTab("knowledge");
    setMobileMenuOpen(false);
    syncUrl("knowledge", switcher.selectedProjectId);
  };

  const handleRespondSchedulingCard = async (
    requestId: string,
    expectedVersion: number,
    action: "accept" | "discuss" | "decline",
    reason?: string,
  ) => {
    if (!token || !switcher.activeProject) return;
    setActionMessage(null);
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
        setActionMessage(`ตอบบัตรนัดหมายไม่สำเร็จ (${res.status}): ${body.error ?? "ไม่สำเร็จ"}`);
        return;
      }
      setActionMessage(`บันทึกการตอบบัตรนัดหมาย (${action}) แล้ว`);
      await handleLiveRefresh();
    } catch {
      setActionMessage("เชื่อมต่อ API สำหรับนัดหมายไม่สำเร็จ");
    }
  };

  const handleBookSchedulingRequest = async (requestId: string) => {
    if (!token || !switcher.activeProject) return;
    setActionMessage(null);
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
        setActionMessage(`จองนัดไม่สำเร็จ (${res.status}): ${body.error ?? body.outcome ?? "ชนเวลา"}`);
        await handleLiveRefresh();
        return;
      }
      setActionMessage(`จองนัดสำเร็จ (${body.outcome}: ${body.externalEventId ?? "ok"})`);
      await handleLiveRefresh();
    } catch {
      setActionMessage("เชื่อมต่อ API สำหรับจองนัดไม่สำเร็จ");
    }
  };

  const handleReviewMinutes = async (
    minutesId: string,
    action: "publish" | "retract" | "reject",
  ) => {
    if (!token || !switcher.activeProject || !sessionUserId) return;
    setActionMessage(null);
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
        setActionMessage(`อัปเดตรายงานประชุมไม่สำเร็จ (${res.status}): ${body.error ?? "ไม่สำเร็จ"}`);
        return;
      }
      setActionMessage(
        action === "publish"
          ? "เผยแพร่รายงานประชุมเข้าสู่ระบบค้นหาของโครงการแล้ว"
          : `เปลี่ยนสถานะรายงานประชุมเป็น ${action} และนำออกจากผลค้นหาแล้ว`,
      );
      await handleLiveRefresh();
    } catch {
      setActionMessage("เชื่อมต่อ API สำหรับรายงานประชุมไม่สำเร็จ");
    }
  };

  const handleMeetingSuggest = async (event: React.FormEvent) => {
    event.preventDefault();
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
      if (res.ok) {
        setMeetingSuggestReply(await res.json());
      }
    } catch {
      setActionMessage("เชื่อมต่อ API สำหรับข้อเสนอระหว่างประชุมไม่สำเร็จ");
    }
  };

  useEffect(() => {
    syncUrl(tab, switcher.selectedProjectId);
  }, [syncUrl, tab, switcher.selectedProjectId]);

  const activeProject = switcher.activeProject;
  const isManager = isProjectManager(activeProject?.role);

  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col overflow-x-hidden md:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-indigo-600 focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-white"
      >
        ข้ามไปยังเนื้อหาหลัก
      </a>
      <aside className="w-full shrink-0 border-b border-slate-200 bg-white p-4 md:w-64 md:border-r md:border-b-0 md:p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-cyan-100 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200">
              KYRON
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">Standalone App</span>
          </div>
          <button
            type="button"
            aria-expanded={mobileMenuOpen}
            aria-controls="workspace-nav-panel"
            onClick={() => setMobileMenuOpen((open) => !open)}
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 md:hidden dark:border-slate-700 dark:text-slate-200"
          >
            {mobileMenuOpen ? "ปิดเมนู" : "เมนู (Menu)"}
          </button>
        </div>

        <div id="workspace-nav-panel" className={`${mobileMenuOpen ? "block" : "hidden"} md:block`}>
          <div className="mt-5">
            <label
              htmlFor="project-switcher"
              className="block text-xs font-medium text-slate-500 dark:text-slate-400"
            >
              โครงการที่ใช้งานอยู่
            </label>
            {token && projects.length > 0 ? (
              <select
                id="project-switcher"
                value={switcher.selectedProjectId ?? ""}
                onChange={(event) => {
                  void loadSingleProject(token, event.target.value);
                }}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 dark:border-slate-700 dark:bg-slate-950"
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} ({project.role})
                  </option>
                ))}
              </select>
            ) : (
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                เข้าสู่ระบบเพื่อสลับโครงการตามสิทธิ์ RLS
              </p>
            )}
          </div>

          <nav aria-label="Workspace navigation" className="mt-5 space-y-1">
            {(
              [
                ["overview", "ภาพรวมและงาน (Overview)"],
                ["my-work", "งานของฉัน (My Work)"],
                ["api", "ความพร้อม API (Readiness)"],
                ["github", "ความเคลื่อนไหว GitHub"],
                ["knowledge", "คลังความรู้และมติ (Knowledge)"],
                ["meetings", "การประชุมและรายงาน (Meetings)"],
                ["scheduling", "นัดหมายและกล่องแจ้งเตือน (Inbox)"],
                ["kyron", "ถาม KYRON (Web Q&A)"],
                ["team", "จัดการทีม (Team Admin)"],
                ["integrations", "เชื่อมต่อแอป (Integrations)"],
                ["onboarding", "เริ่มต้นใช้งาน (Onboarding)"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-current={tab === key ? "page" : undefined}
                onClick={() => handleTabChange(key)}
                className={`flex w-full items-center rounded-lg px-3 py-2 text-left text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${
                  tab === key
                    ? "bg-indigo-600 text-white"
                    : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="mt-8 border-t border-slate-200 pt-5 dark:border-slate-800">
            {userLabel ? (
              <div className="space-y-2 text-xs">
                <p className="font-medium text-slate-700 dark:text-slate-200">{userLabel}</p>
                <button
                  type="button"
                  onClick={() => {
                    setToken(null);
                    setUserLabel(null);
                    setProjects([]);
                    setViews(null);
                    setSwitcher(createInitialSwitcherState(null));
                  }}
                  className="text-rose-600 hover:underline dark:text-rose-400"
                >
                  ออกจากระบบ
                </button>
              </div>
            ) : (
              <form onSubmit={handleLogin} className="space-y-2">
                <label
                  htmlFor="login-email"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  เข้าสู่ระบบตัวอย่าง
                </label>
                <input
                  id="login-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="submit"
                  className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                >
                  เข้าสู่ระบบ
                </button>
                {authError && (
                  <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
                    {authError}
                  </p>
                )}
              </form>
            )}
          </div>
        </div>
      </aside>

      <main id="main-content" className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">
        {!token && installerUrl && (
          <section
            aria-label="แอปสำหรับ Windows"
            className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="min-w-0 flex-1 basis-60 text-slate-600 dark:text-slate-400">
              เข้าสู่ระบบเพื่อใช้บนเว็บนี้ได้เลย หรือติดตั้งแอปบน Windows ซึ่งใช้ข้อมูลชุดเดียวกัน เปิดแอปครั้งแรกให้ใส่ที่อยู่เว็บนี้
            </p>
            <a
              href={installerUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              ดาวน์โหลดสำหรับ Windows
            </a>
          </section>
        )}
        {token && switcher.selectedProjectId && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono font-medium ${
                  liveState.connectionState === "live"
                    ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                    : liveState.connectionState === "reconnecting"
                      ? "bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200"
                      : liveState.connectionState === "revoked"
                        ? "bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200"
                        : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                }`}
              >
                {liveState.connectionState === "live"
                  ? "Live"
                  : liveState.connectionState === "reconnecting"
                    ? "Reconnecting..."
                    : liveState.connectionState === "revoked"
                      ? "Revoked"
                      : "Stale"}
              </span>
              {liveState.lastRefreshedAt && (
                <span className="font-mono text-slate-500">
                  refreshed {liveState.lastRefreshedAt}
                </span>
              )}
              {liveState.staleReason && (
                <span className="text-amber-800 dark:text-amber-200">{liveState.staleReason}</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleLiveRefresh()}
              disabled={liveState.connectionState === "reconnecting"}
              className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              รีเฟรชข้อมูลสด (Refresh)
            </button>
          </div>
        )}

        {liveState.revokedNotice && (
          <div
            role="alert"
            className="mb-5 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100"
          >
            {liveState.revokedNotice}
          </div>
        )}

        {actionMessage && (
          <div
            role="status"
            className="mb-5 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-100"
          >
            {actionMessage}
          </div>
        )}

        {views?.githubActivity.freshness.isStale && (
          <div
            role="status"
            className="mb-5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
          >
            <strong>ข้อมูลซิงก์ล้าสมัย (Stale):</strong> การซิงก์ GitHub ล่าสุดยังไม่สมบูรณ์ (อัปเดตล่าสุด:{" "}
            {views.githubActivity.freshness.lastSyncedAt ?? "ไม่ทราบเวลา"})
          </div>
        )}

        {token && switcher.status === "loading" && (
          <section
            aria-busy="true"
            className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          >
            กำลังโหลดข้อมูลโครงการที่เลือก... (ซ่อนข้อมูลโครงการเดิมแล้ว)
          </section>
        )}

        {token && (switcher.status === "denied" || switcher.status === "error") && (
          <section
            role="alert"
            className="rounded-xl border border-rose-300 bg-rose-50 p-6 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100"
          >
            <p className="font-semibold">
              {switcher.status === "denied" ? "ไม่มีสิทธิ์เข้าถึงโครงการ" : "เกิดข้อผิดพลาดในการโหลดโครงการ"}
            </p>
            <p className="mt-1">{switcher.errorMessage}</p>
          </section>
        )}

        {viewsError && (
          <section
            role="alert"
            className="mb-5 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100"
          >
            {viewsError}
          </section>
        )}

        {tab === "overview" && (!token || switcher.status === "ready") && (
          <section className="space-y-6">
            <header className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  {activeProject ? activeProject.name : "Team Knowledge · พื้นที่ทำงานตัวอย่าง"}
                </h1>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  {activeProject
                    ? activeProject.summary
                    : "รู้ว่าเกิดอะไรขึ้น เข้าใจว่าทำไม — แยกความคืบหน้าของงานออกจากความพร้อมส่งมอบเสมอ"}
                </p>
              </div>
              {token && activeProject && (
                <select
                  aria-label="ขอบเขตการคำนวณความคืบหน้า"
                  value={scope}
                  onChange={(event) => {
                    const nextScope = event.target.value as ProgressScope;
                    setScope(nextScope);
                    void loadSingleProject(token, activeProject.id, nextScope);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="all_tasks">นับทุกงานรวม Subtasks</option>
                  <option value="top_level_only">นับเฉพาะงานหลัก</option>
                </select>
              )}
            </header>

            {token && views ? (
              views.viewState.work === "empty" ? (
                <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  ยังไม่มีฟีเจอร์หรือรายการงานในโครงการนี้ (Empty state)
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                      <span>
                        ความคืบหน้ารวม:{" "}
                        <strong className="font-mono tabular-nums">
                          {views.progress.progressPercent === null
                            ? "ยังไม่ระบุ (0 งาน)"
                            : `${views.progress.progressPercent}% (${views.progress.completedTasks}/${views.progress.totalTasks})`}
                        </strong>
                      </span>
                      <span className="font-mono text-xs text-slate-500">
                        scope={views.progress.scope}
                      </span>
                    </div>
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    {views.progress.features.map((feature) => (
                      <article
                        key={feature.featureId}
                        className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="text-base font-semibold">{feature.title}</h2>
                          <span className="font-mono text-xs text-slate-500">{feature.status}</span>
                        </div>
                        <p className="mt-2 font-mono text-sm font-semibold tabular-nums">
                          {feature.progressPercent === null
                            ? "ยังไม่ระบุ (ตัวหารเป็น 0)"
                            : `${feature.progressPercent}% (${feature.completedTasks}/${feature.totalTasks})`}
                        </p>
                        {feature.uncertainties.length > 0 && (
                          <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                            ข้อจำกัด: {feature.uncertainties.join(", ")}
                          </p>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              )
            ) : !initialSeed.ok ? (
              <div
                role="alert"
                className="rounded-lg border border-rose-300 bg-rose-50 p-5 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100"
              >
                <p className="font-semibold">ไม่สามารถโหลดข้อมูลตัวอย่างได้ ({initialSeed.kind})</p>
                <p className="mt-1">{initialSeed.message}</p>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {initialSeed.workspace.projects.map((project) => {
                  const badge = READINESS_META[project.readiness];
                  return (
                    <article
                      key={project.id}
                      className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h2 className="text-base font-semibold">{project.name}</h2>
                          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                            {project.summary}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${badge.tone}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <p className="mt-4 font-mono text-sm font-semibold tabular-nums">
                        {project.progressPercent}% ({project.completedTasks}/{project.totalTasks})
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === "api" && (!token || switcher.status === "ready") && (
          <section className="space-y-5">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">ความพร้อมของ API (Readiness)</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                แยกตามสภาพแวดล้อม — การ merge อย่างเดียวไม่ทำให้ Ready จนกว่าจะมีหลักฐาน verified และ
                deployed
              </p>
            </header>
            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบเพื่อดูแผน API ของโครงการ</p>
            ) : !views || views.viewState.api === "empty" ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">
                ยังไม่มีรายการ API plan ในโครงการนี้ (Empty state)
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {views.apiPlans.map((plan) => {
                  const badge = READINESS_META[plan.readiness];
                  return (
                    <article
                      key={plan.id}
                      className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sm font-semibold">
                          {plan.method} {plan.path}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.tone}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <p className="mt-2 font-mono text-xs text-slate-500">
                        env={plan.environment} · v{plan.version}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === "github" && (!token || switcher.status === "ready") && (
          <section className="space-y-5">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">ความเคลื่อนไหวจาก GitHub</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                แสดง repository ที่ได้รับอนุมัติแบบอ่านอย่างเดียว พร้อม PR, Issue และ Commit ที่ซิงก์แบบแบ่งหน้า
              </p>
            </header>
            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบเพื่อดูความเคลื่อนไหว GitHub</p>
            ) : !views ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">
                กำลังโหลดข้อมูล GitHub...
              </div>
            ) : (
              <div className="space-y-5">
                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <h2 className="text-sm font-semibold">
                    Repository ที่ได้รับอนุมัติ (Read-only · {views.githubRepositories.length})
                  </h2>
                  {views.githubRepositories.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">ยังไม่มี repository ที่ผูกกับโครงการนี้</p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {views.githubRepositories.map((repo) => (
                        <li
                          key={repo.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2 text-xs dark:border-slate-800"
                        >
                          <span className="font-mono font-medium">
                            {repo.fullName} ({repo.accessMode})
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!token || !activeProject) return;
                              const res = await fetch(
                                new URL(
                                  `/api/v1/projects/${activeProject.id}/github/repositories/${repo.id}/revoke`,
                                  apiBaseUrl,
                                ),
                                {
                                  method: "POST",
                                  headers: { authorization: `Bearer ${token}` },
                                },
                              );
                              if (res.ok) {
                                await loadSingleProject(token, activeProject.id, scope, 1);
                              }
                            }}
                            className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                          >
                            เพิกถอนสิทธิ์
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {views.viewState.github === "empty" ? (
                  <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">
                    ยังไม่มีกิจกรรม GitHub ที่ซิงก์ในโครงการนี้ (Empty state)
                  </div>
                ) : (
                  <div className="space-y-3">
                    {views.githubActivity.items.map((item) => (
                      <article
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div>
                          <span className="mr-2 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs uppercase dark:bg-slate-800">
                            {item.kind}
                          </span>
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            {item.title}
                          </a>
                          <p className="mt-1 font-mono text-xs text-slate-500">
                            state={item.state} · by {item.author} · synced {item.syncedAt}
                          </p>
                        </div>
                      </article>
                    ))}
                    <div className="flex items-center justify-between pt-2 text-xs text-slate-600 dark:text-slate-400">
                      <span>
                        หน้า {githubPage} /{" "}
                        {Math.max(
                          1,
                          Math.ceil(views.githubActivity.total / views.githubActivity.pageSize),
                        )}{" "}
                        (ทั้งหมด {views.githubActivity.total} รายการ)
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={githubPage <= 1}
                          onClick={() => {
                            if (!token || !activeProject) return;
                            void loadSingleProject(token, activeProject.id, scope, githubPage - 1);
                          }}
                          className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40 dark:border-slate-700"
                        >
                          ก่อนหน้า
                        </button>
                        <button
                          type="button"
                          disabled={
                            githubPage * views.githubActivity.pageSize >= views.githubActivity.total
                          }
                          onClick={() => {
                            if (!token || !activeProject) return;
                            void loadSingleProject(token, activeProject.id, scope, githubPage + 1);
                          }}
                          className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40 dark:border-slate-700"
                        >
                          ถัดไป
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {tab === "knowledge" && (!token || switcher.status === "ready") && (
          <section className="space-y-6">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">
                คลังความรู้ ค้นข้ามฉบับ และกราฟหลักฐานมติ
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                ค้นข้อความจากเอกสารหลายรุ่นพร้อมระบุรุ่น embedding และตามรอยมติกลับไปยังหลักฐานต้นทาง
              </p>
            </header>

            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบเพื่อดูเอกสารและประวัติมติของโครงการ</p>
            ) : !views ? (
              <p className="text-sm text-slate-500">กำลังโหลดข้อมูลคลังความรู้...</p>
            ) : (
              <>
                <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <h2 className="text-base font-semibold">
                    ค้นหาเอกสารข้ามฉบับ (Hybrid Passage Search)
                  </h2>
                  <form onSubmit={handleSearchDocuments} className="mt-3 flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="ค้นหาคำสำคัญ เช่น signed webhook หรือ ลดความล่าช้า"
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <button
                      type="submit"
                      disabled={searchBusy || !searchQuery.trim()}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-slate-300 dark:disabled:bg-slate-800"
                    >
                      {searchBusy ? "กำลังค้นหา..." : "ค้นข้ามฉบับ"}
                    </button>
                  </form>

                  {searchResult && (
                    <div className="mt-4 space-y-2.5">
                      <p className="font-mono text-xs text-slate-500">
                        mode={searchResult.searchMode} · embedding={searchResult.embeddingVersion} ·
                        hits={searchResult.hits.length}
                      </p>
                      {searchResult.hits.length === 0 ? (
                        <p className="text-xs text-slate-500">ไม่พบข้อความที่ตรงคำค้นในโครงการนี้</p>
                      ) : (
                        searchResult.hits.map((hit) => (
                          <article
                            key={hit.passageId}
                            className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                {hit.title} · rev {hit.revisionNumber} (#p={hit.passageIndex})
                              </span>
                              <span className="font-mono text-[11px] text-indigo-700 dark:text-indigo-300">
                                hybrid={hit.hybridScore} · {hit.embeddingVersion}
                              </span>
                            </div>
                            <p className="mt-1.5 text-slate-700 dark:text-slate-300">
                              {hit.snippet}
                            </p>
                            <button
                              type="button"
                              onClick={() => handleInspectLocator(hit.sourceLocator)}
                              className="mt-2 font-mono text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
                            >
                              เปิดต้นทาง: {hit.passageLocator}
                            </button>
                          </article>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-4">
                  <h2 className="text-base font-semibold">
                    กราฟหลักฐานและประวัติมติ (Decision Memory & Evidence Trace Graph)
                  </h2>
                  {views.decisions.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700">
                      ยังไม่มีมติในโครงการนี้
                    </div>
                  ) : (
                    buildEvidenceTraceChains(
                      views.decisions,
                      views.documents,
                      views.githubActivity.items,
                    ).map((chain) => (
                      <article
                        key={chain.decisionKey}
                        className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-base font-semibold">{chain.title}</h3>
                            <p className="font-mono text-xs text-slate-500">
                              key={chain.decisionKey}
                            </p>
                          </div>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              DECISION_STATUS_META[chain.currentStatus]?.tone ?? ""
                            }`}
                          >
                            {DECISION_STATUS_META[chain.currentStatus]?.label ??
                              chain.currentStatus}
                          </span>
                        </div>

                        <ol className="mt-4 space-y-3 border-l-2 border-indigo-200 pl-4 dark:border-indigo-900">
                          {chain.steps.map(({ decision, evidenceNodes }) => (
                            <li
                              key={decision.id}
                              className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                                  Rev {decision.revisionNumber} · {decision.status}
                                </span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  reviewer={decision.reviewerId ?? "(none)"} · effective=
                                  {decision.effectiveAt ?? "(draft)"}
                                </span>
                              </div>
                              <p className="mt-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
                                {decision.decision}
                              </p>
                              <p className="mt-1 text-slate-600 dark:text-slate-400">
                                เหตุผล: {decision.rationale}
                              </p>
                              {decision.alternatives.length > 0 && (
                                <p className="mt-1 text-slate-500">
                                  ทางเลือกที่พิจารณา: {decision.alternatives.join(" · ")}
                                </p>
                              )}

                              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                <span className="font-mono text-[11px] text-slate-500">
                                  หลักฐาน (Graph edges):
                                </span>
                                {evidenceNodes.length === 0 ? (
                                  <span className="rounded bg-rose-100 px-2 py-0.5 text-[11px] text-rose-800 dark:bg-rose-950 dark:text-rose-200">
                                    ยังไม่มีหลักฐาน (ยืนยันไม่ได้)
                                  </span>
                                ) : (
                                  evidenceNodes.map((node) =>
                                    node.href ? (
                                      <a
                                        key={node.locator}
                                        href={node.href}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="rounded-md bg-indigo-100 px-2 py-0.5 font-mono text-[11px] text-indigo-900 hover:underline dark:bg-indigo-950 dark:text-indigo-200"
                                      >
                                        ↗ {node.label}
                                      </a>
                                    ) : node.unavailable ? (
                                      <span
                                        key={node.locator}
                                        title="เอกสารถูกเพิกถอนหรือไม่พร้อมใช้งาน"
                                        className="rounded-md bg-rose-100 px-2 py-0.5 font-mono text-[11px] text-rose-900 dark:bg-rose-950 dark:text-rose-200"
                                      >
                                        ⚠ {node.label}
                                      </span>
                                    ) : node.kind === "reference" ? (
                                      <span
                                        key={node.locator}
                                        className="rounded-md bg-slate-200 px-2 py-0.5 font-mono text-[11px] text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                                      >
                                        {node.label}
                                      </span>
                                    ) : (
                                      <button
                                        key={node.locator}
                                        type="button"
                                        onClick={() => handleInspectLocator(node.locator)}
                                        className="rounded-md bg-cyan-100 px-2 py-0.5 font-mono text-[11px] text-cyan-900 hover:underline dark:bg-cyan-950 dark:text-cyan-200"
                                      >
                                        📄 {node.label}
                                      </button>
                                    ),
                                  )
                                )}
                              </div>

                              {draftApproval(decision.status, activeProject?.role) ===
                                "waiting" && (
                                <p className="mt-3 text-[11px] text-slate-600 dark:text-slate-400">
                                  รอ owner หรือ maintainer ของโปรเจกต์ยืนยัน
                                </p>
                              )}
                              {draftApproval(decision.status, activeProject?.role) ===
                                "confirm" && (
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                  {decision.sourceLocators.length === 0 && (
                                    <button
                                      type="button"
                                      onClick={() => void handleConfirmDraft(decision.id)}
                                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                    >
                                      ทดลองยืนยันโดยไม่มีหลักฐาน (ต้องถูกบล็อก)
                                    </button>
                                  )}
                                  {views.documents.length > 0 && (
                                    <>
                                      <select
                                        aria-label={`เลือกเอกสารหลักฐานสำหรับ ${decision.title}`}
                                        value={selectedEvidenceByDecision[decision.id] ?? ""}
                                        onChange={(e) =>
                                          setSelectedEvidenceByDecision((prev) => ({
                                            ...prev,
                                            [decision.id]: e.target.value,
                                          }))
                                        }
                                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                      >
                                        <option value="">เลือกเอกสารหลักฐาน…</option>
                                        {views.documents.map((doc) => (
                                          <option key={doc.id} value={doc.sourceLocator}>
                                            {doc.title} (rev {doc.revisionNumber})
                                          </option>
                                        ))}
                                      </select>
                                      <button
                                        type="button"
                                        disabled={
                                          !selectedEvidenceByDecision[decision.id] &&
                                          decision.sourceLocators.length === 0
                                        }
                                        onClick={() =>
                                          void handleConfirmDraft(
                                            decision.id,
                                            selectedEvidenceByDecision[decision.id] || undefined,
                                          )
                                        }
                                        className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                                      >
                                        ยืนยันมติพร้อมแนบหลักฐาน
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </li>
                          ))}
                        </ol>
                      </article>
                    ))
                  )}
                </div>

                <div className="space-y-3">
                  <h2 className="text-base font-semibold">
                    เอกสารต้นทางหลายรุ่น (Versioned Source Documents)
                  </h2>
                  {views.documents.length === 0 ? (
                    <p className="text-sm text-slate-500">ยังไม่มีเอกสารในโครงการนี้</p>
                  ) : (
                    views.documents.map((doc) => {
                      const isHighlighted = highlightedLocator === doc.sourceLocator;
                      return (
                        <article
                          key={doc.id}
                          className={`rounded-xl border p-4 text-xs transition ${
                            isHighlighted
                              ? "border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-300 dark:bg-indigo-950/40 dark:ring-indigo-800"
                              : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-semibold">
                              {doc.title} · rev {doc.revisionNumber} ({doc.filename})
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              sha256={doc.sha256.slice(0, 12)}…
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-[11px] text-indigo-700 dark:text-indigo-300">
                            {doc.sourceLocator}
                          </p>
                          <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-100 p-2.5 font-sans text-xs text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                            {doc.content}
                          </pre>
                        </article>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {tab === "kyron" && (!token || switcher.status === "ready") && (
          <section className="max-w-2xl space-y-5">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">
                ถาม KYRON (ใช้หลักฐานเดียวกับ Discord)
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                ทุกคำตอบอ้างอิงหลักฐานที่มีสิทธิ์ในโครงการนี้เท่านั้น หากไม่ยืนยันจะตอบ UNKNOWN
              </p>
            </header>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setKyronQuestion("สถานะ PR 101 เป็นอย่างไร");
                  setKyronAsOf("");
                }}
                className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
              >
                ตัวอย่าง: สถานะ GitHub PR 101
              </button>
              <button
                type="button"
                onClick={() => {
                  setKyronQuestion("ทำไมทีมถึงเปลี่ยน sync-transport จาก polling เป็น webhook");
                  setKyronAsOf("2026-12-01T00:00:00.000Z");
                }}
                className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
              >
                ตัวอย่าง: เหตุผลเปลี่ยนมติ (ธ.ค. 2026)
              </button>
              <button
                type="button"
                onClick={() => {
                  setKyronQuestion("ในเดือนตุลาคม 2026 ทีมใช้ sync-transport แบบไหน");
                  setKyronAsOf("2026-10-15T00:00:00.000Z");
                }}
                className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
              >
                ตัวอย่าง: มติ ณ ต.ค. 2026 (Rev 1)
              </button>
              <button
                type="button"
                onClick={() => {
                  setKyronQuestion("นโยบาย draft-log-retention ยืนยันแล้วหรือยัง");
                  setKyronAsOf("");
                }}
                className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
              >
                ตัวอย่าง: ทดสอบงดตอบร่าง (UNKNOWN)
              </button>
            </div>

            <form onSubmit={handleAskKyron} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label
                  htmlFor="kyron-as-of"
                  className="font-medium text-slate-600 dark:text-slate-400"
                >
                  ช่วงเวลาที่อ้างอิงมติ (asOf):
                </label>
                <select
                  id="kyron-as-of"
                  value={kyronAsOf}
                  onChange={(event) => setKyronAsOf(event.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">ล่าสุด (Current)</option>
                  <option value="2026-10-15T00:00:00.000Z">ตุลาคม 2026 (2026-10-15)</option>
                  <option value="2026-12-01T00:00:00.000Z">ธันวาคม 2026 (2026-12-01)</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={kyronQuestion}
                onChange={(event) => setKyronQuestion(event.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
              <button
                type="submit"
                disabled={!token || !activeProject || kyronBusy}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-slate-300 dark:disabled:bg-slate-800"
              >
                {kyronBusy ? "กำลังค้นหาหลักฐาน..." : "ถาม KYRON"}
              </button>
            </form>
            {kyronReply && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-mono font-medium ${
                      kyronReply.status === "answered"
                        ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                        : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                    }`}
                  >
                    status={kyronReply.status}
                  </span>
                  {kyronReply.observedAt && (
                    <span className="font-mono text-slate-500">
                      Observed: {kyronReply.observedAt}
                    </span>
                  )}
                </div>
                <p className="whitespace-pre-wrap text-slate-900 dark:text-slate-100">
                  {kyronReply.answer ?? kyronReply.safeMessage ?? kyronReply.formattedReply}
                </p>
                {kyronReply.citations && kyronReply.citations.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
                    <p className="text-xs font-medium text-slate-500">
                      แหล่งหลักฐานอ้างอิง (คลิกตรวจย้อนได้):
                    </p>
                    <ul className="space-y-1 text-xs">
                      {kyronReply.citations.map((citation) => (
                        <li key={citation.id} className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-slate-800">
                            [{citation.id}]
                          </span>
                          {/^https?:\/\//i.test(citation.url) ? (
                            <a
                              href={citation.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-indigo-600 hover:underline dark:text-indigo-400"
                            >
                              {citation.label} ↗
                            </a>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleInspectLocator(citation.url)}
                              className="text-left text-indigo-600 hover:underline dark:text-indigo-400"
                            >
                              {citation.label} ({citation.url})
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {tab === "my-work" && (!token || switcher.status === "ready") && (
          <section className="space-y-5">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">งานที่ได้รับมอบหมาย (My Work)</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                แสดงเฉพาะขอบเขตงานและน้ำหนักของคุณในโครงการนี้ ไม่มีการจัดอันดับบุคคลและไม่นับงานย่อยซ้ำ
              </p>
            </header>
            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบเพื่อดูงานที่ได้รับมอบหมาย</p>
            ) : !views?.myWork ? (
              <p className="text-sm text-slate-500">ยังไม่มีข้อมูลงานของฉันในโครงการนี้</p>
            ) : (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs text-slate-500">ความคืบหน้าตามน้ำหนัก</p>
                    <p className="mt-1 font-mono text-2xl font-semibold">
                      {views.myWork.progressPercent === null
                        ? "N/A"
                        : `${views.myWork.progressPercent}%`}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs text-slate-500">น้ำหนักที่เสร็จ / ทั้งหมด</p>
                    <p className="mt-1 font-mono text-2xl font-semibold">
                      {views.myWork.completedWeight} / {views.myWork.totalWeight}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs text-slate-500">งานที่นับรวม (กันซ้ำงานแม่)</p>
                    <p className="mt-1 font-mono text-2xl font-semibold">
                      {views.myWork.countedTaskCount} (ข้ามแม่ {views.myWork.excludedParentCount})
                    </p>
                  </div>
                </div>
                {views.myWork.tasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700">
                    คุณยังไม่มีงานที่ได้รับมอบหมายในโครงการนี้
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {views.myWork.tasks.map((task) => (
                      <article
                        key={task.taskId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div>
                          <p className="font-medium">{task.title}</p>
                          <p className="mt-0.5 font-mono text-xs text-slate-500">
                            status={task.status} · weight={task.weight}
                            {!task.countedInTotal ? " · (ไม่บวกซ้ำเพราะนับงานย่อยแล้ว)" : ""}
                          </p>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {tab === "meetings" && (!token || switcher.status === "ready") && (
          <section className="space-y-6">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">
                ประวัติการประชุม บทถอดเสียง และรายงานที่มีหลักฐาน (Meetings)
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                แยกความยินยอมจากแทร็กเสียง ระบุป้าย manual_import ชัดเจน และตรวจทานก่อนเผยแพร่เข้าสู่ระบบค้นหา
              </p>
            </header>

            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบเพื่อดูประวัติการประชุมของโครงการ</p>
            ) : !views ? (
              <p className="text-sm text-slate-500">กำลังโหลดข้อมูลการประชุม...</p>
            ) : (
              <>
                <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <h2 className="text-base font-semibold">
                    ขอข้อเสนอระหว่างประชุม (เงียบหากไม่เรียก @KYRON)
                  </h2>
                  <form onSubmit={handleMeetingSuggest} className="mt-3 space-y-3">
                    <input
                      type="text"
                      value={meetingSuggestInput}
                      onChange={(event) => setMeetingSuggestInput(event.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={meetingMentionBot}
                          onChange={(event) => setMeetingMentionBot(event.target.checked)}
                        />
                        เรียกบอตชัดเจน (@KYRON) — หากเอาออก บอตต้องเงียบ (silent)
                      </label>
                      <button
                        type="submit"
                        className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                      >
                        ส่งข้อความทดสอบ
                      </button>
                    </div>
                  </form>
                  {meetingSuggestReply && (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
                      {meetingSuggestReply.silent ? (
                        <p className="font-mono text-slate-600 dark:text-slate-400">
                          silent=true (ไม่แทรกการสนทนาเพราะไม่ได้เรียก @KYRON)
                        </p>
                      ) : (
                        <div className="space-y-2">
                          <div>
                            <p className="font-semibold text-amber-800 dark:text-amber-300">
                              ข้อเสนอที่ยังไม่ยืนยัน (Suggestions):
                            </p>
                            {meetingSuggestReply.suggestions.map((s) => (
                              <p key={s.idea} className="mt-1">
                                <span className="mr-1.5 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                                  {s.label}
                                </span>
                                {s.idea}
                              </p>
                            ))}
                          </div>
                          <div>
                            <p className="font-semibold text-emerald-800 dark:text-emerald-300">
                              ข้อเท็จจริงจากมติที่ยืนยันแล้ว (Confirmed Facts):
                            </p>
                            {meetingSuggestReply.confirmedFacts.length === 0 ? (
                              <p className="text-slate-500">(ยังไม่มีมติที่ยืนยัน)</p>
                            ) : (
                              meetingSuggestReply.confirmedFacts.map((f) => (
                                <p key={f.citationId} className="mt-1 font-mono text-[11px]">
                                  [{f.citationId}] {f.summary}
                                </p>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {views.meetings.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700">
                    ยังไม่มีประวัติการประชุมในโครงการนี้
                  </div>
                ) : (
                  <div className="space-y-4">
                    {views.meetings.map((entry) => (
                      <article
                        key={entry.meeting.id}
                        className="rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h2 className="text-base font-semibold">{entry.meeting.title}</h2>
                          <div className="flex flex-wrap gap-1.5">
                            <span
                              className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                                entry.sourceLabel === "manual_import"
                                  ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                                  : "bg-cyan-100 text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200"
                              }`}
                            >
                              {entry.sourceLabel}
                            </span>
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-[11px] dark:bg-slate-800">
                              {entry.meeting.captureState} · round {entry.meeting.consentRound}
                            </span>
                          </div>
                        </div>
                        <p className="mt-1.5 text-slate-600 dark:text-slate-400">
                          วัตถุประสงค์: {entry.meeting.purpose} · ผู้เข้าถึง: {entry.meeting.audience} ·
                          เก็บ {entry.meeting.retentionDays} วัน
                        </p>
                        <p className="mt-1 font-mono text-[11px] text-slate-500">
                          stop: {entry.meeting.stopControl} · tracks={entry.tracks.length} ·
                          consented={entry.meeting.consentedUserIds.length}/
                          {entry.meeting.expectedParticipantIds.length}
                        </p>

                        {entry.transcriptSegments.length > 0 && (
                          <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
                            <p className="font-semibold text-slate-700 dark:text-slate-200">
                              บทถอดเสียงสองภาษา (Bilingual Transcript):
                            </p>
                            {entry.transcriptSegments.map((seg) => (
                              <div
                                key={seg.id}
                                className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950"
                              >
                                <span className="mr-2 rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200">
                                  {seg.language} · r{seg.revisionNumber}
                                </span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  {(seg.startOffsetMs / 1000).toFixed(1)}s–
                                  {(seg.endOffsetMs / 1000).toFixed(1)}s
                                </span>
                                {seg.speakerUncertain && (
                                  <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                                    speaker_uncertain
                                  </span>
                                )}
                                <p className="mt-1 text-slate-800 dark:text-slate-200">
                                  {seg.text}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}

                        {entry.minutes.length > 0 && (
                          <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                            <p className="font-semibold text-slate-700 dark:text-slate-200">
                              รายงานการประชุม (Sourced Minutes):
                            </p>
                            {entry.minutes.map((min) => (
                              <div
                                key={min.id}
                                className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-mono font-semibold">
                                    Minutes r{min.revisionNumber} · status={min.status}
                                  </span>
                                  <div className="flex gap-2">
                                    {min.status === "draft" && (
                                      <button
                                        type="button"
                                        onClick={() => void handleReviewMinutes(min.id, "publish")}
                                        className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                                      >
                                        เผยแพร่เข้าการค้นหา (Publish)
                                      </button>
                                    )}
                                    {min.status === "published" && (
                                      <button
                                        type="button"
                                        onClick={() => void handleReviewMinutes(min.id, "retract")}
                                        className="rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
                                      >
                                        ถอนรายงาน (Retract)
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <p className="mt-1.5 text-slate-800 dark:text-slate-200">
                                  {min.summary}
                                </p>
                                {min.proposals.length > 0 && (
                                  <ul className="mt-2 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                                    {min.proposals.map((prop) => (
                                      <li key={prop.decisionKey}>
                                        • <strong>{prop.title}</strong> ({prop.status})
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {tab === "scheduling" && (!token || switcher.status === "ready") && (
          <section className="space-y-5">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">
                นัดหมายและกล่องแจ้งเตือน (Scheduling & Inbox)
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                กล่องแจ้งเตือนและหน้าจัดนัดอ่านจากแหล่งความจริงเดียวกัน ตรวจเวลาว่างซ้ำก่อนจองจริง
              </p>
            </header>
            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบเพื่อดูคำขอนัดหมายและกล่องแจ้งเตือน</p>
            ) : !views || views.schedulingRequests.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700">
                ยังไม่มีคำขอนัดหมายในโครงการนี้
              </div>
            ) : (
              <div className="space-y-3">
                {views.schedulingRequests.map((req) => {
                  const inboxMatch = views.schedulingInbox.find((i) => i.requestId === req.id);
                  return (
                    <article
                      key={req.id}
                      className="rounded-xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold">{req.title}</h2>
                        <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200">
                          status={req.status} · v{req.version}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-slate-500">
                        slot={req.slotStart} → {req.slotEnd}
                        {req.externalEventId ? ` · event=${req.externalEventId}` : ""}
                      </p>
                      {inboxMatch && (
                        <p className="mt-1 font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
                          Inbox sync: status={inboxMatch.status} · needsAction=
                          {String(inboxMatch.needsAction)} · deliveries=
                          {inboxMatch.deliveries.length}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {req.status === "pending" && Boolean(inboxMatch?.needsAction) && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void handleRespondSchedulingCard(req.id, req.version, "accept")
                              }
                              className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                            >
                              ตอบรับ (Accept)
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleRespondSchedulingCard(
                                  req.id,
                                  req.version,
                                  "discuss",
                                  "ขอคุยเวลาเพิ่มเติม",
                                )
                              }
                              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                            >
                              ขอคุยเพิ่ม (Discuss)
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleRespondSchedulingCard(
                                  req.id,
                                  req.version,
                                  "decline",
                                  "ติดภารกิจช่วงเวลานี้",
                                )
                              }
                              className="rounded-md border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200"
                            >
                              ปฏิเสธพร้อมเหตุผล (Decline)
                            </button>
                          </>
                        )}
                        {req.status === "approved" &&
                          (isManager || req.organizerId === sessionUserId) && (
                            <button
                              type="button"
                              onClick={() => void handleBookSchedulingRequest(req.id)}
                              className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700"
                            >
                              ตรวจเวลาซ้ำและจองนัด (Book Approved)
                            </button>
                          )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === "team" && (!token || switcher.status === "ready") && (
          <section className="space-y-5">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">
                จัดการทีมและสุขภาพการเชื่อมต่อ (Team Admin)
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                สงวนสิทธิ์เฉพาะ Owner / Maintainer สำหรับตรวจสอบสุขภาพการเชื่อมต่อและสิทธิ์สมาชิก
              </p>
            </header>
            {!token ? (
              <p className="text-sm text-slate-500">เข้าสู่ระบบด้วยบัญชีหัวหน้าโครงการเพื่อจัดการทีม</p>
            ) : !views?.teamAdmin ? (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100"
              >
                บัญชีนี้ไม่มีสิทธิ์จัดการทีม (เฉพาะ Owner / Maintainer ของโครงการ)
              </div>
            ) : (
              <div className="space-y-5">
                <div className="space-y-2.5">
                  <h2 className="text-base font-semibold">สุขภาพการเชื่อมต่อ (Integration Health)</h2>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {views.teamAdmin.integrationHealth.map((item) => (
                      <article
                        key={item.provider}
                        className="rounded-xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-sm font-semibold">{item.provider}</span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                              item.status === "healthy"
                                ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                                : item.status === "degraded"
                                  ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                                  : "bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200"
                            }`}
                          >
                            {item.status}
                          </span>
                        </div>
                        <p className="mt-1.5 text-slate-600 dark:text-slate-400">{item.detail}</p>
                      </article>
                    ))}
                  </div>
                </div>
                <div className="space-y-2.5">
                  <h2 className="text-base font-semibold">
                    สมาชิกโครงการ ({views.teamAdmin.members.length})
                  </h2>
                  {views.teamAdmin.members.map((member) => (
                    <article
                      key={member.userId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div>
                        <p className="text-sm font-medium">{member.displayName}</p>
                        <p className="font-mono text-slate-500">
                          {member.email} · role={member.role} · status={member.status}
                        </p>
                      </div>
                      {isManager &&
                        member.userId !== sessionUserId &&
                        !(activeProject?.role !== "owner" && member.role === "owner") && (
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              aria-label={`เปลี่ยนบทบาทของ ${member.displayName}`}
                              value={member.role}
                              onChange={(e) =>
                                void handleUpdateMemberRole(
                                  member.userId,
                                  e.target.value as "owner" | "maintainer" | "member" | "viewer",
                                )
                              }
                              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                            >
                              {activeProject?.role === "owner" && (
                                <option value="owner">owner</option>
                              )}
                              <option value="maintainer">maintainer</option>
                              <option value="member">member</option>
                              <option value="viewer">viewer</option>
                            </select>
                            {member.status === "active" && (
                              <button
                                type="button"
                                onClick={() => void handleRevokeMember(member.userId)}
                                className="rounded-md border border-rose-300 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40"
                              >
                                เพิกถอนสิทธิ์
                              </button>
                            )}
                          </div>
                        )}
                    </article>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {tab === "integrations" && (!token || switcher.status === "ready") && (
          <section className="space-y-6">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">เชื่อมต่อแอปและฟังก์ชัน</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                เลือกผู้ให้บริการที่ทีมใช้เพื่อเปิดฟังก์ชันของ KYRON ในขอบเขตของโครงการที่เลือก
              </p>
            </header>
            <div className="grid gap-4 md:grid-cols-2">
              {providers.map((entry) => {
                const connected = activeProject?.integrations.find(
                  (item) => item.provider === entry.provider && item.status === "connected",
                );
                const isComingSoon = entry.adapterStatus === "coming_soon";
                return (
                  <article
                    key={entry.provider}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-base font-semibold">{entry.label}</h2>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            connected
                              ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                              : isComingSoon
                                ? "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                : "bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200"
                          }`}
                        >
                          {connected ? "เชื่อมต่อแล้ว" : isComingSoon ? "Coming soon" : "พร้อมเชื่อมต่อ"}
                        </span>
                      </div>
                      <ul className="mt-3 space-y-1 text-xs text-slate-600 dark:text-slate-400">
                        {entry.supportedCapabilities.map((cap) => (
                          <li key={cap}>• {CAPABILITY_LABELS[cap]}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="mt-5">
                      <button
                        type="button"
                        disabled={isComingSoon || !token || !isManager}
                        onClick={() => void handleConnectIntegration(entry)}
                        className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800"
                      >
                        {isComingSoon
                          ? "รองรับในระยะถัดไป"
                          : !token
                            ? "เข้าสู่ระบบเพื่อเชื่อมต่อ"
                            : !isManager
                              ? "เฉพาะ Owner / Maintainer"
                              : connected
                                ? "ตัดการเชื่อมต่อ"
                                : "เชื่อมต่อแอปนี้"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {tab === "onboarding" && (!token || switcher.status === "ready") && (
          <section className="max-w-xl space-y-6">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">เริ่มต้นใช้งานและเชื่อมบัญชีภายนอก</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                โครงการที่เลือกไว้ยังคงอยู่ตลอดขั้นตอน:{" "}
                <strong className="font-mono">{switcher.selectedProjectId ?? "ยังไม่ได้เลือก"}</strong>
              </p>
            </header>
            <form
              onSubmit={handleLinkIdentity}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
            >
              <div>
                <label
                  htmlFor="link-provider"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  ผู้ให้บริการบัญชี
                </label>
                <select
                  id="link-provider"
                  value={linkProvider}
                  onChange={(event) => setLinkProvider(event.target.value as ProviderId)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {providers.map((entry) => (
                    <option key={entry.provider} value={entry.provider}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="link-external-id"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  External Account ID (เช่น Discord User ID)
                </label>
                <input
                  id="link-external-id"
                  type="text"
                  value={linkExternalId}
                  onChange={(event) => setLinkExternalId(event.target.value)}
                  placeholder="discord-user-123"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                disabled={!token || !linkExternalId.trim()}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800"
              >
                เชื่อมบัญชี
              </button>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
