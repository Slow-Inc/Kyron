import { type ProjectRole, ProjectRoleSchema } from "@kyron/contracts";
import { AddForm } from "../add-form";
import { HEALTH_STATUS, REVOKED } from "../statuses";
import {
  Button,
  EmptyState,
  fieldClass,
  Notice,
  PanelList,
  SectionTitle,
  StatusBadge,
  Tag,
} from "../ui";
import type { ProjectPageProps } from "../use-workspace";

const PROJECT_ROLES = ProjectRoleSchema.options;

export function TeamPage({ workspace, project, views }: ProjectPageProps) {
  const { sessionUserId, isManager, providerLabel, saveChange } = workspace;
  const { runAction, confirmProps, busy } = workspace;
  const { teamAdmin } = views;
  // Only an owner can make another owner.
  const roleChoices = PROJECT_ROLES.filter(
    (role) => role !== "owner" || project.role === "owner",
  ).map((role) => ({ value: role, label: role }));

  const updateRole = (userId: string, role: ProjectRole) =>
    saveChange(
      "team/members",
      { method: "POST", body: { userId, role } },
      { saved: `อัปเดตบทบาทเป็น ${role} เรียบร้อยแล้ว`, failed: "อัปเดตบทบาทสมาชิกไม่สำเร็จ" },
    );

  const revokeMember = (userId: string) =>
    saveChange(
      `team/members/${userId}/revoke`,
      { method: "POST" },
      { saved: "เพิกถอนสิทธิ์สมาชิกเรียบร้อยแล้ว", failed: "เพิกถอนสิทธิ์สมาชิกไม่สำเร็จ" },
    );

  if (!teamAdmin) {
    return (
      <Notice tone="warning" title="บัญชีนี้ไม่มีสิทธิ์จัดการทีม">
        เฉพาะ Owner และ Maintainer ของโครงการเท่านั้นที่ดูและแก้ไขหน้านี้ได้
      </Notice>
    );
  }
  return (
    <>
      <section className="space-y-3">
        <SectionTitle>สมาชิกโครงการ ({teamAdmin.members.length})</SectionTitle>
        {isManager && (
          <AddForm
            workspace={workspace}
            name="member"
            label="เพิ่มสมาชิก"
            hint="ระบบไม่ส่งอีเมลเชิญ กรุณาแจ้งให้เข้าสู่ระบบด้วยอีเมลนี้ เพิ่มไว้ก่อนได้ แต่คนที่ยังไม่มีบัญชีเข้าสู่ระบบต้องให้ผู้ดูแลระบบสร้างให้"
            start={{ role: "member" }}
            fields={({ text, choose }) => (
              <>
                {text("email", "อีเมล", { type: "email", required: true })}
                {choose("role", "บทบาท", roleChoices, { required: true })}
              </>
            )}
            toRequest={({ email = "", role }) => ({ path: "team/members", body: { email, role } })}
            saved="เพิ่มสมาชิกแล้ว"
            reasons={{
              400: "อีเมลนี้ไม่ถูกต้อง กรุณาตรวจแล้วลองใหม่",
              403: "บัญชีนี้ไม่มีสิทธิ์เพิ่มสมาชิกด้วยบทบาทนี้",
              409: "อีเมลนี้อยู่ในโครงการแล้ว เปลี่ยนบทบาทได้ในรายชื่อ เฉพาะคนที่คุณมีสิทธิ์เปลี่ยน",
            }}
          />
        )}
        <PanelList>
          {teamAdmin.members.map((member) => (
            <li
              key={member.userId}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 text-sm"
            >
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium">{member.displayName}</p>
                <p className="text-muted">{member.email}</p>
                <p className="mt-1 flex flex-wrap items-center gap-2">
                  <Tag>{member.role}</Tag>
                  {member.status === "revoked" && <StatusBadge meta={REVOKED} />}
                </p>
              </div>
              {isManager &&
                member.userId !== sessionUserId &&
                !(project.role !== "owner" && member.role === "owner") && (
                  <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <div className="w-36 max-w-full">
                      <select
                        aria-label={`เปลี่ยนบทบาทของ ${member.displayName}`}
                        value={member.role}
                        disabled={busy}
                        onChange={(event) => {
                          const role = event.target.value as ProjectRole;
                          void runAction(`role:${member.userId}`, () =>
                            updateRole(member.userId, role),
                          );
                        }}
                        className={fieldClass}
                      >
                        {roleChoices.map(({ value, label }) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {member.status === "active" && (
                      <Button
                        variant="dangerQuiet"
                        aria-label={`เพิกถอนสิทธิ์ ${member.displayName}`}
                        {...confirmProps(
                          `member:${member.userId}`,
                          () => revokeMember(member.userId),
                          {
                            title: "เพิกถอนสิทธิ์สมาชิก",
                            body: `${member.displayName} (${member.email}) จะเข้าถึงโครงการ ${project.name} ไม่ได้ จนกว่าจะได้รับบทบาทใหม่`,
                            confirmLabel: "เพิกถอนสิทธิ์",
                          },
                        )}
                      >
                        เพิกถอนสิทธิ์
                      </Button>
                    )}
                  </div>
                )}
            </li>
          ))}
        </PanelList>
      </section>

      <section className="space-y-3">
        <SectionTitle>สุขภาพการเชื่อมต่อ</SectionTitle>
        {teamAdmin.integrationHealth.length === 0 ? (
          <EmptyState title="ยังไม่มีการเชื่อมต่อในโครงการนี้" />
        ) : (
          <PanelList>
            {teamAdmin.integrationHealth.map((item) => (
              <li
                key={item.provider}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 text-sm"
              >
                <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
                  <p className="font-medium">{providerLabel(item.provider)}</p>
                  <p className="text-muted">{item.detail}</p>
                </div>
                <StatusBadge meta={HEALTH_STATUS[item.status]} value={item.status} />
              </li>
            ))}
          </PanelList>
        )}
      </section>
    </>
  );
}
