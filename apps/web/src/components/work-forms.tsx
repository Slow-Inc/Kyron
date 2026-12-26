import { ApiEnvironmentSchema, HttpMethodSchema } from "@kyron/contracts";
import type { ProjectDashboardViews } from "../lib/project-views";
import { AddForm, type Option } from "./add-form";
import { ENVIRONMENT_LABELS } from "./statuses";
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

const featureOptions = (views: ProjectDashboardViews): Option[] =>
  views.progress.features.map(({ featureId, title }) => ({ value: featureId, label: title }));

export function FeatureForm({ workspace, views }: FormProps) {
  return (
    <AddForm
      workspace={workspace}
      name="feature"
      label="เพิ่มฟีเจอร์"
      hint="ฟีเจอร์คือกลุ่มของงาน ความคืบหน้าคิดจากงานข้างใน"
      saved="เพิ่มฟีเจอร์แล้ว"
      start={{ title: "", description: "", ownerId: "" }}
      fields={({ text, area, choose }) => (
        <>
          {text("title", "ชื่อฟีเจอร์", { required: true })}
          {area("description", "รายละเอียด")}
          {choose("ownerId", "ผู้รับผิดชอบ", [NO_OWNER, ...peopleOptions({ workspace, views })])}
        </>
      )}
      toRequest={({ title = "", description = "", ownerId }) => ({
        path: "features",
        body: { title: title.trim(), description: description.trim(), ownerId: ownerId || null },
      })}
    />
  );
}

/** With `forMe` the task belongs to the reader, so it shows on their own page. */
export function TaskForm({ workspace, views, forMe = false }: FormProps & { forMe?: boolean }) {
  const features = featureOptions(views);
  if (features.length === 0) return null;
  return (
    <AddForm
      workspace={workspace}
      // Two forms, because an owner chosen in one does not count in the other.
      name={forMe ? "my-task" : "task"}
      label="เพิ่มงาน"
      hint={forMe ? "งานนี้จะเป็นของคุณ" : undefined}
      saved="เพิ่มงานแล้ว"
      start={{
        title: "",
        featureId: features.length === 1 ? (features[0]?.value ?? "") : "",
        parentTaskId: "",
        ownerId: "",
        weight: "1",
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
            {choose("parentTaskId", "เป็นงานย่อยของ", [
              { value: "", label: "ไม่มี เป็นงานหลัก" },
              ...views.tasks
                .filter((task) => task.featureId === values.featureId && !task.parentTaskId)
                .map((task) => ({ value: task.id, label: task.title })),
            ])}
            {!forMe &&
              choose("ownerId", "ผู้รับผิดชอบ", [NO_OWNER, ...peopleOptions({ workspace, views })])}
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
        path: "tasks",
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

export function ApiPlanForm({ workspace, views }: FormProps) {
  return (
    <AddForm
      workspace={workspace}
      name="api-plan"
      label="เพิ่มแผน API"
      hint="แผนใหม่เริ่มที่สถานะยังไม่ยืนยัน จนกว่าจะมีหลักฐานการตรวจ"
      saved="เพิ่มแผน API แล้ว"
      reasons={{ 409: "มีแผน API ของเส้นทางและสภาพแวดล้อมนี้อยู่แล้ว" }}
      start={{ method: "GET", path: "", environment: "development", featureId: "", ownerId: "" }}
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
            {choose("ownerId", "ผู้รับผิดชอบ", [NO_OWNER, ...peopleOptions({ workspace, views })])}
          </div>
        </>
      )}
      toRequest={({ method, path = "", environment, featureId, ownerId }) =>
        path.trim().startsWith("/")
          ? {
              path: "api-plans",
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
