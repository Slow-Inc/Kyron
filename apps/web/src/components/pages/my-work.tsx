import type { TaskStatus } from "@kyron/contracts";
import { useRef, useState } from "react";
import { isProjectEditor } from "../../lib/decision-approval";
import { subtasksOf } from "../../lib/project-views";
import { UNCERTAINTY_LABELS, WORK_STATUS } from "../statuses";
import { TaskActions } from "../task-actions";
import { Button, EmptyState, Panel, SectionTitle, StatusBadge, Tag } from "../ui";
import { type ProjectPageProps, readError } from "../use-workspace";
import { TaskForm } from "../work-forms";

const TASK_STATUS_OPTIONS: readonly TaskStatus[] = ["todo", "in_progress", "done", "blocked"];

export function MyWorkPage({ workspace, project, views }: ProjectPageProps) {
  const { myWork } = views;
  const { request, refresh, actionProps, succeed, fail } = workspace;
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  if (!myWork) return <EmptyState title="ยังไม่มีข้อมูลงานของฉันในโครงการนี้" />;

  // A chosen task may leave the list. Then no other one takes its place under the reader's hand.
  const selectedMyTask =
    (selectedTaskId
      ? myWork.tasks.find((item) => item.taskId === selectedTaskId)
      : myWork.tasks[0]) ?? null;
  const taskDetail = views.tasks.find((item) => item.id === selectedMyTask?.taskId) ?? null;
  const parentTask = taskDetail?.parentTaskId
    ? (views.tasks.find((item) => item.id === taskDetail.parentTaskId) ?? null)
    : null;
  const subtasks = taskDetail ? subtasksOf(views.tasks, taskDetail.id) : [];
  const feature = taskDetail
    ? (views.progress.features.find((item) => item.featureId === taskDetail.featureId) ?? null)
    : null;

  const updateTaskStatus = async (taskId: string, version: number, status: TaskStatus) => {
    setSelectedTaskId(taskId);
    try {
      const res = await request(`/api/v1/projects/${project.id}/tasks/${taskId}`, {
        method: "PATCH",
        body: { version, status },
      });
      if (res.status === 409) {
        fail("มีคนแก้งานนี้ไปก่อนแล้ว หน้านี้แสดงข้อมูลล่าสุดให้ ตรวจแล้วลองอีกครั้ง");
        await refresh();
        return;
      }
      if (!res.ok) {
        const error = await readError(res);
        fail(`อัปเดตสถานะงานไม่สำเร็จ (${res.status}): ${error ?? "ไม่สำเร็จ"}`);
        return;
      }
      succeed(`อัปเดตสถานะเป็น "${WORK_STATUS[status].label}" แล้ว`);
      await refresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับอัปเดตงานไม่สำเร็จ");
    } finally {
      // The buttons were off meanwhile, so the browser took the focus from the one that was used.
      if (document.activeElement === document.body) statusRef.current?.focus();
    }
  };

  return (
    <div className="space-y-6">
      <Panel className="p-4 sm:p-5">
        <dl className="flex flex-wrap gap-x-10 gap-y-4 text-sm">
          <div>
            <dt className="text-muted">ความคืบหน้าตามน้ำหนัก</dt>
            <dd className="font-semibold tabular-nums">
              {myWork.progressPercent === null
                ? UNCERTAINTY_LABELS.zero_denominator
                : `${myWork.progressPercent}%`}
            </dd>
          </div>
          <div>
            <dt className="text-muted">น้ำหนักที่เสร็จ</dt>
            <dd className="font-semibold tabular-nums">
              {myWork.completedWeight} จาก {myWork.totalWeight}
            </dd>
          </div>
          <div>
            <dt className="text-muted">งานที่นับ</dt>
            <dd className="font-semibold tabular-nums">
              {myWork.countedTaskCount} งาน{" "}
              <span className="font-normal text-muted">
                ไม่นับงานแม่ {myWork.excludedParentCount} งาน
              </span>
            </dd>
          </div>
        </dl>
      </Panel>

      <TaskForm forMe workspace={workspace} views={views} />

      {myWork.tasks.length === 0 ? (
        <EmptyState title="คุณยังไม่มีงานที่ได้รับมอบหมายในโครงการนี้">
          {views.progress.features.length === 0 &&
            "ต้องมีฟีเจอร์ก่อนจึงเพิ่มงานได้ เพิ่มฟีเจอร์ได้ที่หน้าภาพรวมและงาน"}
        </EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
          <Panel className="overflow-x-auto">
            <table className="data-table">
              <caption className="sr-only">งานที่ได้รับมอบหมาย (กดเพื่อดูรายละเอียด)</caption>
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
                {myWork.tasks.map((task) => {
                  const isSelected = task.taskId === selectedMyTask?.taskId;
                  return (
                    <tr key={task.taskId} className={isSelected ? "bg-action-soft/40" : undefined}>
                      <th scope="row">
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedTaskId(task.taskId)}
                          className="min-h-11 w-full text-left font-medium text-text pointer-fine:min-h-10 hover:text-action-text focus-visible:underline"
                        >
                          {task.title}
                        </button>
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
                  );
                })}
              </tbody>
            </table>
          </Panel>

          {selectedMyTask && (
            <Panel className="space-y-4 p-4 sm:p-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Tag>{selectedMyTask.taskId}</Tag>
                  <StatusBadge
                    meta={WORK_STATUS[selectedMyTask.status]}
                    value={selectedMyTask.status}
                  />
                </div>
                <SectionTitle>{selectedMyTask.title}</SectionTitle>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm">
                <div>
                  <dt className="text-xs text-muted">ฟีเจอร์ที่สังกัด</dt>
                  <dd className="mt-0.5 font-medium">
                    {feature ? feature.title : (taskDetail?.featureId ?? "—")}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">น้ำหนักงาน</dt>
                  <dd className="mt-0.5 font-medium tabular-nums">{selectedMyTask.weight}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">การนับความคืบหน้า</dt>
                  <dd className="mt-0.5 text-xs">
                    {selectedMyTask.countedInTotal
                      ? "นับเข้าคะแนนความคืบหน้า"
                      : "งานแม่ (นับจากงานย่อยแทน)"}
                  </dd>
                </div>
                {taskDetail && (
                  <div>
                    <dt className="text-xs text-muted">รุ่นข้อมูล</dt>
                    <dd className="mt-0.5 font-mono text-xs">v{taskDetail.version}</dd>
                  </div>
                )}
              </dl>

              {parentTask && (
                <div className="space-y-1 border-t border-line pt-4 text-sm">
                  <p className="text-xs text-muted">งานแม่</p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{parentTask.title}</span>
                    {myWork.tasks.some((item) => item.taskId === parentTask.id) && (
                      <Button variant="quiet" onClick={() => setSelectedTaskId(parentTask.id)}>
                        เปิดดู
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {subtasks.length > 0 && (
                <div className="space-y-2 border-t border-line pt-4 text-sm">
                  <p className="text-xs text-muted">งานย่อย ({subtasks.length})</p>
                  <ul className="space-y-2">
                    {subtasks.map((child) => (
                      <li
                        key={child.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="font-medium">{child.title}</p>
                          <p className="text-xs text-muted">น้ำหนัก {child.weight}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <StatusBadge meta={WORK_STATUS[child.status]} value={child.status} />
                          {myWork.tasks.some((item) => item.taskId === child.id) && (
                            <Button variant="quiet" onClick={() => setSelectedTaskId(child.id)}>
                              ดูรายละเอียด
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {taskDetail && isProjectEditor(project.role) && (
                // biome-ignore lint/a11y/useSemanticElements: a fieldset would need its own reset.
                <div
                  ref={statusRef}
                  role="group"
                  aria-labelledby="task-status-label"
                  tabIndex={-1}
                  className="space-y-2 border-t border-line pt-4"
                >
                  <p id="task-status-label" className="text-xs font-medium text-muted">
                    อัปเดตสถานะงาน
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {TASK_STATUS_OPTIONS.map((status) => (
                      <Button
                        key={status}
                        variant={taskDetail.status === status ? "primary" : "secondary"}
                        {...actionProps(`task-status:${taskDetail.id}:${status}`, () =>
                          updateTaskStatus(taskDetail.id, taskDetail.version, status),
                        )}
                        disabled={workspace.busy || taskDetail.status === status}
                      >
                        {WORK_STATUS[status].label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {taskDetail && isProjectEditor(project.role) && (
                <div className="flex flex-wrap gap-3 border-t border-line pt-4">
                  <TaskActions workspace={workspace} views={views} task={taskDetail} />
                </div>
              )}
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}
