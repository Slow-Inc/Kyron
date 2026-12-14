import type { ReadinessState } from "@kyron/contracts";
import { loadSeededWorkspace } from "../lib/workspace-client";

export const dynamic = "force-dynamic";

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

export default async function HomePage() {
  const result = await loadSeededWorkspace();

  return (
    <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-cyan-100 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200">
              KYRON
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Phase 1 · Seeded Workspace
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            Team Knowledge · พื้นที่ทำงานตัวอย่าง
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            รู้ว่าเกิดอะไรขึ้น เข้าใจว่าทำไม — แยกความคืบหน้าของงานออกจากความพร้อมส่งมอบเสมอ
          </p>
        </div>
      </header>

      {!result.ok ? (
        <section
          role="alert"
          className="rounded-lg border border-rose-300 bg-rose-50 p-5 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100"
        >
          <p className="font-semibold">ไม่สามารถโหลดข้อมูลพื้นที่ทำงานได้ ({result.kind})</p>
          <p className="mt-1">{result.message}</p>
        </section>
      ) : (
        <section aria-label="Seeded projects" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>
              Workspace:{" "}
              <strong className="text-slate-800 dark:text-slate-200">
                {result.workspace.workspaceName}
              </strong>
            </span>
            <span className="font-mono">mode={result.workspace.mode}</span>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {result.workspace.projects.map((project) => {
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
                        {project.progressPercent}% ({project.completedTasks}/{project.totalTasks})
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

                  <p className="mt-4 font-mono text-[11px] text-slate-400 dark:text-slate-500">
                    observed: {project.observedAt}
                  </p>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
