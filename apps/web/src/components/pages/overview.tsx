import type { ProgressScope, SeededWorkspace } from "@kyron/contracts";
import { READINESS_STATUS, SCOPE_LABELS, UNCERTAINTY_LABELS, WORK_STATUS } from "../statuses";
import {
  Button,
  EmptyState,
  fieldClass,
  Notice,
  Panel,
  PanelList,
  ProgressBar,
  SectionTitle,
  StatusBadge,
} from "../ui";
import type { PageProps, ProjectPageProps } from "../use-workspace";

/** Sits beside the page title. */
export function OverviewScope({ workspace }: PageProps) {
  const { scope, changeScope } = workspace;
  return (
    <div className="w-full sm:w-60">
      <label htmlFor="progress-scope" className="mb-1.5 block text-xs text-muted">
        ขอบเขตการคำนวณความคืบหน้า
      </label>
      <select
        id="progress-scope"
        value={scope}
        onChange={(event) => changeScope(event.target.value as ProgressScope)}
        className={fieldClass}
      >
        {Object.entries(SCOPE_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

export type SeedResult =
  { ok: true; workspace: SeededWorkspace } | { ok: false; kind: string; message: string };

/** The sample projects that show before sign-in. */
export function OverviewPreview({ seed }: { seed: SeedResult }) {
  if (!seed.ok) {
    return (
      <Notice
        tone="danger"
        title={`โหลดข้อมูลตัวอย่างไม่สำเร็จ (${seed.kind})`}
        action={<Button onClick={() => window.location.reload()}>ลองใหม่</Button>}
      >
        {seed.message}
      </Notice>
    );
  }
  return (
    <section className="space-y-3">
      <SectionTitle>โครงการตัวอย่าง</SectionTitle>
      <PanelList>
        {seed.workspace.projects.map((project) => (
          <li key={project.id} className="flex flex-wrap items-center gap-x-8 gap-y-3 p-4 text-sm">
            <div className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
              <h3 className="text-base font-semibold">{project.name}</h3>
              <p className="max-w-[65ch] text-muted">{project.summary}</p>
            </div>
            <div className="w-full space-y-2 sm:w-56">
              <div className="flex items-center justify-between gap-3">
                <StatusBadge meta={READINESS_STATUS[project.readiness]} value={project.readiness} />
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
  );
}

export function OverviewPage({ views }: ProjectPageProps) {
  if (views.viewState.work === "empty") {
    return (
      <EmptyState title="ยังไม่มีฟีเจอร์หรืองานในโครงการนี้">เมื่อทีมเพิ่มฟีเจอร์ ความคืบหน้าจะแสดงที่นี่</EmptyState>
    );
  }
  return (
    <>
      <Panel className="space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="font-semibold">ความคืบหน้ารวม</h2>
          <p className="tabular-nums">
            {views.progress.progressPercent === null ? (
              UNCERTAINTY_LABELS.zero_denominator
            ) : (
              <>
                <strong className="font-semibold">{views.progress.progressPercent}%</strong>{" "}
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
                    <StatusBadge meta={WORK_STATUS[feature.status]} value={feature.status} />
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
                  <StatusBadge meta={WORK_STATUS[feature.status]} value={feature.status} />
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
  );
}
