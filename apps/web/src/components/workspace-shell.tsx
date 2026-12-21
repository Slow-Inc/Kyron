"use client";

import type {
  AccessibleProject,
  IntegrationCapability,
  ProgressScope,
  ProviderCatalogEntry,
  ProviderId,
  ReadinessState,
  SeededWorkspace,
} from "@kyron/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildProjectTabHref,
  createInitialSwitcherState,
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
  providers: readonly ProviderCatalogEntry[];
  initialSeed:
    | { ok: true; workspace: SeededWorkspace }
    | { ok: false; kind: string; message: string };
  initialTab?: WorkspaceTab;
  initialProjectId?: string | null;
}

interface KyronWebReply {
  status: string;
  answer?: string;
  formattedReply?: string;
  safeMessage?: string;
  observedAt?: string;
}

export function WorkspaceShell({
  apiBaseUrl,
  providers,
  initialSeed,
  initialTab = "overview",
  initialProjectId = null,
}: WorkspaceShellProps) {
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [email, setEmail] = useState("lead@example.com");
  const [token, setToken] = useState<string | null>(null);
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
  const [kyronQuestion, setKyronQuestion] = useState("สถานะ PR 101 เป็นอย่างไร");
  const [kyronReply, setKyronReply] = useState<KyronWebReply | null>(null);
  const [kyronBusy, setKyronBusy] = useState(false);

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
      } else {
        setViewsError(viewsResult.message);
      }
    },
    [apiBaseUrl, scope, syncUrl, tab],
  );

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
        user: { displayName: string; email: string };
      };
      setToken(session.token);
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
      const res = await fetch(
        new URL(`/api/v1/projects/${switcher.activeProject.id}/kyron/ask`, apiBaseUrl),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ question: kyronQuestion.trim() }),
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

  useEffect(() => {
    syncUrl(tab, switcher.selectedProjectId);
  }, [syncUrl, tab, switcher.selectedProjectId]);

  const activeProject = switcher.activeProject;
  const isManager = activeProject?.role === "owner" || activeProject?.role === "maintainer";

  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col md:flex-row">
      <aside className="w-full shrink-0 border-b border-slate-200 bg-white p-5 md:w-64 md:border-r md:border-b-0 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center rounded-md bg-cyan-100 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200">
            KYRON
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400">Standalone App</span>
        </div>

        <div className="mt-6">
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
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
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

        <nav aria-label="Workspace navigation" className="mt-6 space-y-1">
          {(
            [
              ["overview", "ภาพรวมและงาน (Overview)"],
              ["api", "ความพร้อม API (Readiness)"],
              ["github", "ความเคลื่อนไหว GitHub"],
              ["kyron", "ถาม KYRON (Web Q&A)"],
              ["integrations", "เชื่อมต่อแอป (Integrations)"],
              ["onboarding", "เริ่มต้นใช้งาน (Onboarding)"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => handleTabChange(key)}
              className={`flex w-full items-center rounded-lg px-3 py-2 text-left text-sm font-medium transition ${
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
      </aside>

      <main className="flex-1 px-5 py-8 sm:px-8">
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
            <form onSubmit={handleAskKyron} className="space-y-3">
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
              <pre className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-white p-4 font-sans text-sm dark:border-slate-800 dark:bg-slate-900">
                {kyronReply.formattedReply ?? kyronReply.safeMessage ?? kyronReply.answer}
              </pre>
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
