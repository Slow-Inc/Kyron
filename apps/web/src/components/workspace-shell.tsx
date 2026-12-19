"use client";

import type {
  AccessibleProject,
  IntegrationCapability,
  ProviderCatalogEntry,
  ProviderId,
  ReadinessState,
  SeededWorkspace,
} from "@kyron/contracts";
import { useCallback, useEffect, useState } from "react";
import {
  beginProjectSwitch,
  buildProjectTabHref,
  completeProjectSwitch,
  createInitialSwitcherState,
  denyProjectSwitch,
  failProjectSwitch,
  type ProjectSwitcherState,
  resolveRetainedProjectId,
} from "../lib/project-switcher";

type ActiveTab = "overview" | "integrations" | "onboarding";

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
  initialTab?: ActiveTab;
  initialProjectId?: string | null;
}

export function WorkspaceShell({
  apiBaseUrl,
  providers,
  initialSeed,
  initialTab = "overview",
  initialProjectId = null,
}: WorkspaceShellProps) {
  const [tab, setTab] = useState<ActiveTab>(initialTab);
  const [email, setEmail] = useState("lead@example.com");
  const [token, setToken] = useState<string | null>(null);
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [projects, setProjects] = useState<AccessibleProject[]>([]);
  const [switcher, setSwitcher] = useState<ProjectSwitcherState>(() =>
    createInitialSwitcherState(initialProjectId),
  );
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [linkProvider, setLinkProvider] = useState<ProviderId>("discord");
  const [linkExternalId, setLinkExternalId] = useState("");

  const syncUrl = useCallback((nextTab: ActiveTab, projectId: string | null) => {
    if (typeof window === "undefined") return;
    window.history.replaceState(null, "", buildProjectTabHref(nextTab, projectId));
  }, []);

  const loadSingleProject = useCallback(
    async (authToken: string, projectId: string) => {
      let currentRequestId = 0;
      setSwitcher((prev) => {
        const next = beginProjectSwitch(prev, projectId);
        currentRequestId = next.requestId;
        return next;
      });
      syncUrl(tab, projectId);

      try {
        const res = await fetch(new URL(`/api/v1/projects/${projectId}`, apiBaseUrl), {
          headers: { authorization: `Bearer ${authToken}` },
          cache: "no-store",
        });
        if (res.status === 401 || res.status === 403) {
          setSwitcher((prev) => denyProjectSwitch(prev, currentRequestId));
          return;
        }
        if (!res.ok) {
          setSwitcher((prev) => failProjectSwitch(prev, currentRequestId));
          return;
        }
        const data = (await res.json()) as { project: AccessibleProject };
        setSwitcher((prev) => completeProjectSwitch(prev, currentRequestId, data.project));
      } catch {
        setSwitcher((prev) => failProjectSwitch(prev, currentRequestId));
      }
    },
    [apiBaseUrl, syncUrl, tab],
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

  const handleTabChange = (nextTab: ActiveTab) => {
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
              ["overview", "ภาพรวมโครงการ (Overview)"],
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

        {tab === "overview" && (!token || switcher.status === "ready") && (
          <section className="space-y-6">
            <header>
              <h1 className="text-2xl font-semibold tracking-tight">
                {activeProject ? activeProject.name : "Team Knowledge · พื้นที่ทำงานตัวอย่าง"}
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                {activeProject
                  ? activeProject.summary
                  : "รู้ว่าเกิดอะไรขึ้น เข้าใจว่าทำไม — แยกความคืบหน้าของงานออกจากความพร้อมส่งมอบเสมอ"}
              </p>
            </header>

            {activeProject && (
              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    บทบาทของคุณในโครงการนี้:{" "}
                    <strong className="font-mono text-slate-800 dark:text-slate-200">
                      {activeProject.role}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleTabChange("integrations")}
                    className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    จัดการแอปที่เชื่อมต่อ ({activeProject.integrations.length}) →
                  </button>
                </div>
              </div>
            )}

            {!initialSeed.ok ? (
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

                      <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
                        <div>
                          <dt className="text-slate-500 dark:text-slate-400">ความคืบหน้างาน</dt>
                          <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                            {project.progressPercent}% ({project.completedTasks}/
                            {project.totalTasks})
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500 dark:text-slate-400">ผู้รับผิดชอบ</dt>
                          <dd className="mt-0.5 text-sm font-medium">{project.owner}</dd>
                        </div>
                      </dl>

                      {project.pendingChecks.length > 0 && (
                        <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            รายการรอตรวจก่อนปล่อยระบบ
                          </p>
                          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-700 dark:text-slate-300">
                            {project.pendingChecks.map((check) => (
                              <li key={check}>{check}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </article>
                  );
                })}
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
                        className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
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
