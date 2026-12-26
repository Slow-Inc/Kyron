import type { Feature, Task } from "@kyron/contracts";
import type { ProjectDashboardViews } from "../lib/project-views";
import { DeleteButton } from "./delete-button";
import { WORK_STATUS } from "./statuses";
import { Panel, SectionTitle, StatusBadge } from "./ui";
import type { PageProps } from "./use-workspace";
import { FeatureForm, TaskForm } from "./work-forms";

type Props = PageProps & { views: ProjectDashboardViews };

/** Corrects or deletes one task. */
export function TaskActions({ workspace, views, task }: Props & { task: Task }) {
  const subtasks = views.tasks.filter((item) => item.parentTaskId === task.id).length;
  return (
    <>
      <TaskForm key={task.id} workspace={workspace} views={views} task={task} />
      <DeleteButton
        workspace={workspace}
        path={`tasks/${task.id}`}
        label="ลบงาน"
        title={task.title}
        consequence={subtasks > 0 ? `งานย่อย ${subtasks} งานจะถูกลบไปด้วย` : undefined}
      />
    </>
  );
}

/** One feature with all its tasks, also those of other people. */
export function FeatureDetail({ workspace, views, feature }: Props & { feature: Feature }) {
  const tasks = views.tasks.filter((task) => task.featureId === feature.id);
  // Each main task, with its subtasks right after it.
  const ordered = tasks
    .filter((task) => !task.parentTaskId)
    .flatMap((task) => [task, ...tasks.filter((item) => item.parentTaskId === task.id)]);
  const plans = views.apiPlans.filter((plan) => plan.featureId === feature.id).length;
  const consequence = [
    tasks.length > 0 && `งานทั้งหมด ${tasks.length} งานในฟีเจอร์นี้จะถูกลบไปด้วย`,
    plans > 0 && `แผน API ${plans} รายการจะยังอยู่ แต่ไม่ผูกกับฟีเจอร์ใด`,
  ];
  return (
    <Panel className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <SectionTitle>{feature.title}</SectionTitle>
        </div>
        <StatusBadge meta={WORK_STATUS[feature.status]} value={feature.status} />
      </div>
      <p className="max-w-[65ch] whitespace-pre-wrap text-sm text-muted [overflow-wrap:anywhere]">
        {feature.description || "ยังไม่มีรายละเอียด"}
      </p>
      <div className="flex flex-wrap gap-3">
        <FeatureForm key={feature.id} workspace={workspace} views={views} feature={feature} />
        <DeleteButton
          workspace={workspace}
          path={`features/${feature.id}`}
          label="ลบฟีเจอร์"
          title={feature.title}
          consequence={consequence.filter(Boolean).join(" ")}
        />
      </div>
      <div className="space-y-2 border-t border-line pt-4 text-sm">
        <h3 className="font-semibold">งานในฟีเจอร์นี้ ({tasks.length})</h3>
        {ordered.length === 0 ? (
          <p className="text-muted">ยังไม่มีงาน</p>
        ) : (
          <ul className="space-y-2">
            {ordered.map((task) => (
              <li
                key={task.id}
                className="flex flex-wrap items-center gap-3 rounded-control border border-line px-3 py-2"
              >
                <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                  <p className="font-medium">{task.title}</p>
                  <p className="text-xs text-muted">
                    {task.parentTaskId && "งานย่อย · "}น้ำหนัก {task.weight}
                  </p>
                </div>
                <StatusBadge meta={WORK_STATUS[task.status]} value={task.status} />
                <div className="flex flex-wrap gap-3 has-[form]:w-full">
                  <TaskActions workspace={workspace} views={views} task={task} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
