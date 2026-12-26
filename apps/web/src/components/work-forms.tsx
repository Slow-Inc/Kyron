import {
  type ApiEndpointPlan,
  ApiEnvironmentSchema,
  type Feature,
  FeatureStatusSchema,
  HttpMethodSchema,
  type Task,
} from "@kyron/contracts";
import type { ProjectDashboardViews } from "../lib/project-views";
import { AddForm, type Option } from "./add-form";
import { ENVIRONMENT_LABELS, WORK_STATUS } from "./statuses";
import type { PageProps } from "./use-workspace";

type FormProps = PageProps & { views: ProjectDashboardViews };

const NO_OWNER: Option = { value: "", label: "ยังไม่กำหนด" };

/** The people that this account may choose. Only owners and maintainers receive the team's list. */
export function peopleOptions(
  { workspace, views }: FormProps,
  { withViewers = true } = {},
): Option[] {
  const members = views.teamAdmin?.members.filter(
    (member) => member.status === "active" && (withViewers || member.role !== "viewer"),
  );
  if (members) {
    return members.map((member) => ({
      value: member.userId,
      label: `${member.displayName} (${member.email})`,
    }));
  }
  const { sessionUserId, userLabel } = workspace;
  return sessionUserId ? [{ value: sessionUserId, label: userLabel ?? sessionUserId }] : [];
}

/** The same people, and the present owner of an item also when this account cannot see their name. */
function ownerOptions(props: FormProps, ownerId: string | null | undefined): Option[] {
  const people = [NO_OWNER, ...peopleOptions(props)];
  if (ownerId && !people.some(({ value }) => value === ownerId)) {
    people.push({ value: ownerId, label: "ผู้รับผิดชอบคนเดิม" });
  }
  return people;
}

const featureOptions = (views: ProjectDashboardViews): Option[] =>
  views.progress.features.map(({ featureId, title }) => ({ value: featureId, label: title }));

/** Each form below adds an item. With a saved item it corrects that one. */
export function FeatureForm({ workspace, views, feature }: FormProps & { feature?: Feature }) {
  return (
    <AddForm
      workspace={workspace}
      name={feature ? `edit-${feature.id}` : "feature"}
      label={feature ? "แก้ไขฟีเจอร์" : "เพิ่มฟีเจอร์"}
      itemTitle={feature?.title}
      savedVersion={feature?.version}
      hint={feature ? undefined : "ฟีเจอร์คือกลุ่มของงาน ความคืบหน้าคิดจากงานข้างใน"}
      saved={feature ? "แก้ไขฟีเจอร์แล้ว" : "เพิ่มฟีเจอร์แล้ว"}
      start={{
        title: feature?.title ?? "",
        description: feature?.description ?? "",
        ownerId: feature?.ownerId ?? "",
        ...(feature && { status: feature.status }),
      }}
      fields={({ text, area, choose }) => (
        <>
          {text("title", "ชื่อฟีเจอร์", { required: true })}
          {area("description", "รายละเอียด")}
          {choose("ownerId", "ผู้รับผิดชอบ", ownerOptions({ workspace, views }, feature?.ownerId))}
          {feature &&
            choose(
              "status",
              "สถานะ",
              FeatureStatusSchema.options.map((value) => ({
                value,
                label: WORK_STATUS[value].label,
              })),
              { required: true },
            )}
        </>
      )}
      toRequest={({ title = "", description = "", ownerId, status }) => ({
        path: feature ? `features/${feature.id}` : "features",
        body: {
          title: title.trim(),
          description: description.trim(),
          ownerId: ownerId || null,
          ...(feature && { status }),
        },
      })}
    />
  );
}

/** With `forMe` the task belongs to the reader, so it shows on their own page. */
export function TaskForm({
  workspace,
  views,
  forMe = false,
  task,
}: FormProps & { forMe?: boolean; task?: Task }) {
  const features = featureOptions(views);
  if (features.length === 0) return null;
  const hasSubtasks = task && views.tasks.some((item) => item.parentTaskId === task.id);
  return (
    <AddForm
      workspace={workspace}
      // Two forms, because an owner chosen in one does not count in the other.
      name={task ? `edit-${task.id}` : forMe ? "my-task" : "task"}
      label={task ? "แก้ไขงาน" : "เพิ่มงาน"}
      itemTitle={task?.title}
      savedVersion={task?.version}
      hint={forMe ? "งานนี้จะเป็นของคุณ" : undefined}
      saved={task ? "แก้ไขงานแล้ว" : "เพิ่มงานแล้ว"}
      start={{
        title: task?.title ?? "",
        featureId: task?.featureId ?? (features.length === 1 ? (features[0]?.value ?? "") : ""),
        parentTaskId: task?.parentTaskId ?? "",
        ownerId: task?.ownerId ?? "",
        weight: String(task?.weight ?? 1),
      }}
      fields={({ values, text, choose }) => (
        <>
          {text("title", "ชื่องาน", { required: true })}
          <div className="grid gap-4 sm:grid-cols-2">
            {choose(
              "featureId",
              "ฟีเจอร์",
              [{ value: "", label: "เลือกฟีเจอร์" }, ...features],
              // A subtask belongs to the same feature as its main task.
              { required: true, onChoose: () => ({ parentTaskId: "" }) },
            )}
            {choose(
              "parentTaskId",
              "เป็นงานย่อยของ",
              [
                { value: "", label: "ไม่มี เป็นงานหลัก" },
                ...views.tasks
                  .filter(
                    (item) =>
                      item.featureId === values.featureId &&
                      !item.parentTaskId &&
                      item.id !== task?.id &&
                      !hasSubtasks,
                  )
                  .map((item) => ({ value: item.id, label: item.title })),
              ],
              hasSubtasks
                ? { hint: "งานนี้มีงานย่อย จึงเป็นงานหลักเท่านั้น งานย่อยจะย้ายฟีเจอร์ตามไปด้วย" }
                : undefined,
            )}
            {!forMe &&
              choose("ownerId", "ผู้รับผิดชอบ", ownerOptions({ workspace, views }, task?.ownerId))}
            {text("weight", "น้ำหนัก", {
              required: true,
              type: "number",
              min: 1,
              max: 100,
              hint: "1 ถึง 100 งานที่ใหญ่กว่าใช้เลขมากกว่า",
            })}
          </div>
        </>
      )}
      toRequest={({ title = "", featureId, parentTaskId, ownerId, weight }) => ({
        path: task ? `tasks/${task.id}` : "tasks",
        body: {
          title: title.trim(),
          featureId,
          parentTaskId: parentTaskId || null,
          ownerId: forMe ? workspace.sessionUserId : ownerId || null,
          weight: Number(weight),
        },
      })}
    />
  );
}

export function ApiPlanForm({ workspace, views, plan }: FormProps & { plan?: ApiEndpointPlan }) {
  return (
    <AddForm
      workspace={workspace}
      name={plan ? `edit-${plan.id}` : "api-plan"}
      label={plan ? "แก้ไขแผน API" : "เพิ่มแผน API"}
      itemTitle={plan && `${plan.method} ${plan.path}`}
      savedVersion={plan?.version}
      hint={
        plan
          ? "หลักฐานเดิมยังผูกกับแผนนี้ ถ้าเป็นคนละเส้นทางให้เพิ่มแผนใหม่ ถ้าเปลี่ยนสภาพแวดล้อม ความพร้อมจะคิดใหม่จากหลักฐานของสภาพแวดล้อมนั้น"
          : "แผนใหม่เริ่มที่สถานะยังไม่ยืนยัน จนกว่าจะมีหลักฐานการตรวจ"
      }
      saved={plan ? "แก้ไขแผน API แล้ว" : "เพิ่มแผน API แล้ว"}
      reasons={{ 409: "มีแผน API ของเส้นทางและสภาพแวดล้อมนี้อยู่แล้ว" }}
      start={{
        method: plan?.method ?? "GET",
        path: plan?.path ?? "",
        environment: plan?.environment ?? "development",
        featureId: plan?.featureId ?? "",
        ownerId: plan?.ownerId ?? "",
      }}
      fields={({ text, choose }) => (
        <>
          <div className="grid gap-4 sm:grid-cols-[8rem_minmax(0,1fr)_12rem]">
            {choose(
              "method",
              "Method",
              HttpMethodSchema.options.map((value) => ({ value, label: value })),
              { required: true },
            )}
            {text("path", "เส้นทาง", { required: true, placeholder: "/v1/payments" })}
            {choose(
              "environment",
              "สภาพแวดล้อม",
              ApiEnvironmentSchema.options.map((value) => ({
                value,
                label: ENVIRONMENT_LABELS[value],
              })),
              { required: true },
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {choose("featureId", "ฟีเจอร์", [
              { value: "", label: "ไม่ผูกกับฟีเจอร์" },
              ...featureOptions(views),
            ])}
            {choose("ownerId", "ผู้รับผิดชอบ", ownerOptions({ workspace, views }, plan?.ownerId))}
          </div>
        </>
      )}
      toRequest={({ method, path = "", environment, featureId, ownerId }) =>
        path.trim().startsWith("/")
          ? {
              path: plan ? `api-plans/${plan.id}` : "api-plans",
              body: {
                method,
                path: path.trim(),
                environment,
                featureId: featureId || null,
                ownerId: ownerId || null,
              },
            }
          : "เส้นทางต้องขึ้นต้นด้วย / เช่น /v1/payments"
      }
    />
  );
}
