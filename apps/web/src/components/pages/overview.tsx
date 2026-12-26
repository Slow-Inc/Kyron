import type { DecisionRecord, ProgressScope, ReadinessState } from "@kyron/contracts";
import { currentSchedulingStatus } from "@kyron/contracts";
import { useState } from "react";
import type { SeededWorkspaceResult } from "../../lib/workspace-client";
import { FeatureDetail } from "../feature-detail";
import { ArrowSquareOutIcon } from "../icons";
import {
  DECISION_STATUS,
  ENVIRONMENT_LABELS,
  READINESS_STATUS,
  SCOPE_LABELS,
  UNCERTAINTY_LABELS,
  WORK_STATUS,
} from "../statuses";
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
  sourceClass,
  Tag,
  Time,
} from "../ui";
import type { PageProps, ProjectPageProps } from "../use-workspace";
import { FeatureForm, TaskForm } from "../work-forms";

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

/** The sample projects that show before sign-in. */
export function OverviewPreview({ seed }: { seed: SeededWorkspaceResult }) {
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

export function OverviewPage({ workspace, project, views }: ProjectPageProps) {
  const { openTab, providerLabel } = workspace;
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const selectedFeature = views.features.find((item) => item.id === selectedFeatureId);

  const countApis = (state: ReadinessState) =>
    views.apiPlans.filter((plan) => plan.readiness === state).length;
  const readyApis = countApis("ready");
  const openApis = views.apiPlans.length - readyApis;
  // A new plan is not confirmed until somebody checks it.
  const openApiText = `รอตรวจรับ ${countApis("pending_checks")} · ติดขัด ${countApis("blocked")} · ยังไม่ยืนยัน ${countApis("unknown")}`;

  // A decision that was replaced comes last, however new it is.
  const isReplaced = (item: DecisionRecord) => Number(item.status === "superseded");
  const newestDecisions = [...views.decisions]
    .sort((a, b) => isReplaced(a) - isReplaced(b) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  const confirmedDecisions = views.decisions.filter((item) => item.status === "confirmed").length;
  const draftDecisions = views.decisions.filter((item) => item.status === "draft").length;
  // The list has each revision of a document.
  const documentCount = new Set(views.documents.map((item) => item.documentId)).size;
  const pendingScheduling = views.schedulingInbox.filter(
    (item) => item.needsAction && currentSchedulingStatus(item) === "pending",
  ).length;
  const connectedIntegrations = project.integrations.filter((item) => item.status === "connected");
  const myActiveTasks = views.myWork?.tasks.filter((task) => task.status !== "done").length ?? 0;

  const attentionItems: {
    id: string;
    label: string;
    detail: string;
    actionLabel: string;
    tab: Parameters<typeof openTab>[0];
  }[] = [];

  if (pendingScheduling > 0) {
    attentionItems.push({
      id: "sched",
      label: `มีคำขอนัดหมายรอคุณตอบ ${pendingScheduling} รายการ`,
      detail: "ตรวจสอบเวลาและกดตอบรับหรือขอคุยเพิ่มได้ทันที",
      actionLabel: "ไปหน้าการนัดหมาย",
      tab: "scheduling",
    });
  }
  if (draftDecisions > 0) {
    attentionItems.push({
      id: "drafts",
      label: `มีร่างมติรอยืนยัน ${draftDecisions} รายการ`,
      detail: "ร่างมติจะยังไม่ถูก KYRON ใช้อ้างอิงจนกว่าจะยืนยันพร้อมหลักฐาน",
      actionLabel: "ตรวจร่างมติ",
      tab: "knowledge",
    });
  }
  if (openApis > 0) {
    attentionItems.push({
      id: "api",
      label: `มีเส้นทาง API ที่ยังไม่พร้อมส่งมอบ ${openApis} เส้นทาง`,
      detail: openApiText,
      actionLabel: "ดูความพร้อม API",
      tab: "api",
    });
  }
  if (myActiveTasks > 0) {
    attentionItems.push({
      id: "my-work",
      label: `คุณมีงานที่ยังไม่เสร็จ ${myActiveTasks} งาน`,
      detail: "เปิดดูรายละเอียดงานย่อยและอัปเดตสถานะล่าสุด",
      actionLabel: "ไปหน้างานของฉัน",
      tab: "my-work",
    });
  }

  return (
    <div className="space-y-6">
      <section aria-label="สรุปตัวชี้วัดโครงการ" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Panel className="flex flex-col justify-between gap-3 p-4">
          <div className="space-y-1">
            <p className="text-xs text-muted">ความคืบหน้ารวม</p>
            <p className="text-2xl font-semibold tabular-nums">
              {views.progress.progressPercent === null ? "—" : `${views.progress.progressPercent}%`}
            </p>
            <p className="text-xs text-muted">
              {views.progress.progressPercent === null
                ? UNCERTAINTY_LABELS.zero_denominator
                : `เสร็จ ${views.progress.completedTasks} จาก ${views.progress.totalTasks} งาน · ${views.progress.features.length} ฟีเจอร์`}
            </p>
          </div>
          <ProgressBar percent={views.progress.progressPercent} />
        </Panel>

        <Panel className="flex flex-col justify-between gap-3 p-4">
          <div className="space-y-1">
            <p className="text-xs text-muted">ความพร้อม API</p>
            <p className="text-2xl font-semibold tabular-nums">
              {readyApis}
              <span className="text-base font-normal text-muted">/{views.apiPlans.length}</span>
            </p>
            <p className="text-xs text-muted">
              พร้อม {readyApis} · {openApiText}
            </p>
          </div>
          <Button variant="quiet" className="self-start px-2" onClick={() => openTab("api")}>
            ดูแผน API และ Preview
          </Button>
        </Panel>

        <Panel className="flex flex-col justify-between gap-3 p-4">
          <div className="space-y-1">
            <p className="text-xs text-muted">กิจกรรม GitHub</p>
            <p className="text-2xl font-semibold tabular-nums">{views.githubActivity.total}</p>
            <p className="text-xs text-muted">
              {views.githubRepositories.length} repository ·{" "}
              {!views.githubActivity.freshness.lastSyncedAt
                ? "ยังไม่เคยซิงก์"
                : views.githubActivity.freshness.isStale
                  ? "ข้อมูลซิงก์เก่า"
                  : "ซิงก์ล่าสุด"}
            </p>
          </div>
          <Button variant="quiet" className="self-start px-2" onClick={() => openTab("github")}>
            ดูกิจกรรม GitHub
          </Button>
        </Panel>

        <Panel className="flex flex-col justify-between gap-3 p-4">
          <div className="space-y-1">
            <p className="text-xs text-muted">ความรู้ ประชุม & นัดหมาย</p>
            <p className="text-2xl font-semibold tabular-nums">{documentCount} เอกสาร</p>
            <p className="text-xs text-muted">
              มติยืนยัน {confirmedDecisions} (ร่าง {draftDecisions}) · ประชุม {views.meetings.length} ·
              นัดหมาย {views.schedulingRequests.length}
            </p>
          </div>
          <div className="flex flex-wrap gap-1">
            <Button variant="quiet" className="px-2" onClick={() => openTab("knowledge")}>
              คลังความรู้
            </Button>
            <Button variant="quiet" className="px-2" onClick={() => openTab("kyron")}>
              ถาม KYRON
            </Button>
          </div>
        </Panel>
      </section>

      {attentionItems.length > 0 && (
        <section className="space-y-3">
          <SectionTitle>รายการที่ควรติดตามตอนนี้</SectionTitle>
          <PanelList>
            {attentionItems.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
              >
                <div className="min-w-0 flex-1 basis-60">
                  <p className="font-medium">{item.label}</p>
                  <p className="text-xs text-muted">{item.detail}</p>
                </div>
                <Button variant="secondary" onClick={() => openTab(item.tab)}>
                  {item.actionLabel}
                </Button>
              </li>
            ))}
          </PanelList>
        </section>
      )}

      <section className="space-y-3">
        <SectionTitle>ความคืบหน้าแต่ละฟีเจอร์</SectionTitle>
        {views.viewState.work !== "empty" && (
          <p className="text-sm text-muted">กดชื่อฟีเจอร์เพื่อดูงานข้างใน</p>
        )}
        <div className="flex flex-wrap gap-3">
          <FeatureForm workspace={workspace} views={views} />
          <TaskForm workspace={workspace} views={views} />
        </div>
        {views.viewState.work === "empty" ? (
          <EmptyState title="ยังไม่มีฟีเจอร์หรืองานในโครงการนี้">
            เมื่อทีมเพิ่มฟีเจอร์ ความคืบหน้าจะแสดงที่นี่
          </EmptyState>
        ) : (
          <Panel className="overflow-x-auto">
            <table className="data-table">
              <caption className="sr-only">ความคืบหน้าของแต่ละฟีเจอร์ (กดเพื่อดูงานข้างใน)</caption>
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
                  <tr
                    key={feature.featureId}
                    className={
                      feature.featureId === selectedFeature?.id ? "bg-action-soft/40" : undefined
                    }
                  >
                    <th scope="row">
                      <button
                        type="button"
                        aria-pressed={feature.featureId === selectedFeature?.id}
                        onClick={() =>
                          setSelectedFeatureId((id) =>
                            id === feature.featureId ? null : feature.featureId,
                          )
                        }
                        className="min-h-11 w-full text-left font-medium text-text pointer-fine:min-h-10 hover:text-action-text focus-visible:underline"
                      >
                        {feature.title}
                      </button>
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
        )}
        {selectedFeature && (
          <FeatureDetail workspace={workspace} views={views} feature={selectedFeature} />
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <SectionTitle>
              {views.githubActivity.page === 1
                ? "กิจกรรม GitHub ล่าสุด"
                : `กิจกรรม GitHub หน้า ${views.githubActivity.page}`}
            </SectionTitle>
            <Button variant="quiet" onClick={() => openTab("github")}>
              ดูทั้งหมด
            </Button>
          </div>
          {views.githubActivity.items.length === 0 ? (
            <EmptyState title="ยังไม่มีกิจกรรม GitHub ที่ซิงก์" />
          ) : (
            <PanelList>
              {views.githubActivity.items.slice(0, 4).map((item) => (
                <li key={item.id} className="space-y-1 p-4 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag>{item.kind.toUpperCase()}</Tag>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className={`font-medium ${sourceClass}`}
                    >
                      {item.title}
                      <ArrowSquareOutIcon aria-hidden className="size-4 shrink-0" />
                    </a>
                  </div>
                  <p className="text-xs text-muted">
                    {item.state} โดย {item.author} · ซิงก์เมื่อ <Time value={item.syncedAt} />
                  </p>
                </li>
              ))}
            </PanelList>
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <SectionTitle>มติล่าสุด & เส้นทาง API</SectionTitle>
            <Button variant="quiet" onClick={() => openTab("knowledge")}>
              ดูคลังความรู้
            </Button>
          </div>
          <Panel className="space-y-4 p-4 text-sm">
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted">มติของโครงการ</p>
              {views.decisions.length === 0 ? (
                <p className="text-xs text-muted">ยังไม่มีมติที่บันทึกไว้</p>
              ) : (
                <ul className="space-y-2">
                  {newestDecisions.map((decision) => (
                    <li
                      key={decision.id}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                        {decision.title}
                      </span>
                      <StatusBadge
                        meta={DECISION_STATUS[decision.status]}
                        value={decision.status}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <p className="text-xs font-medium text-muted">เส้นทาง API</p>
              {views.apiPlans.length === 0 ? (
                <p className="text-xs text-muted">ยังไม่มีแผน API</p>
              ) : (
                <ul className="space-y-2">
                  {views.apiPlans.slice(0, 3).map((plan) => (
                    <li key={plan.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs">
                        {plan.method} {plan.path}{" "}
                        <span className="font-sans text-muted">
                          ({ENVIRONMENT_LABELS[plan.environment] ?? plan.environment})
                        </span>
                      </span>
                      <StatusBadge meta={READINESS_STATUS[plan.readiness]} value={plan.readiness} />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted">แอปที่เชื่อมต่อในโครงการ</p>
                <Button variant="quiet" className="px-2" onClick={() => openTab("integrations")}>
                  จัดการการเชื่อมต่อ
                </Button>
              </div>
              {connectedIntegrations.length === 0 ? (
                <p className="text-xs text-muted">ยังไม่ได้เชื่อมต่อแอปภายนอก</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {connectedIntegrations.map((integration) => (
                    <Tag key={integration.provider} tone="success">
                      {providerLabel(integration.provider)}
                    </Tag>
                  ))}
                </div>
              )}
            </div>
          </Panel>
        </section>
      </div>
    </div>
  );
}
