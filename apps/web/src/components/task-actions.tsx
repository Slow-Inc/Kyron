import type { Task } from "@kyron/contracts";
import type { ProjectDashboardViews } from "../lib/project-views";
import { DeleteButton } from "./delete-button";
import type { PageProps } from "./use-workspace";
import { TaskForm } from "./work-forms";

/** Corrects or deletes one task. */
export function TaskActions({
  workspace,
  views,
  task,
}: PageProps & { views: ProjectDashboardViews; task: Task }) {
  const subtasks = views.tasks.filter((item) => item.parentTaskId === task.id).length;
  return (
    <>
      <TaskForm key={task.id} workspace={workspace} views={views} task={task} />
      <DeleteButton
        workspace={workspace}
        path={`tasks/${task.id}`}
        label="ลบงาน"
        title={task.title}
        seen={{ version: task.version, tasks: subtasks }}
        consequence={subtasks > 0 ? `งานย่อย ${subtasks} งานจะถูกลบไปด้วย` : undefined}
      />
    </>
  );
}
