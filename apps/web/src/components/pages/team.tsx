import type { ProjectRole } from "@kyron/contracts";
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

export function TeamPage({ workspace, project, views }: ProjectPageProps) {
  const { sessionUserId, isManager, providerLabel, saveChange } = workspace;
  const { runAction, actionProps, busy, askToConfirm } = workspace;
  const { teamAdmin } = views;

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
        <PanelList>
          {teamAdmin.members.map((member) => {
            const revoke = actionProps(`member:${member.userId}`, () =>
              revokeMember(member.userId),
            );
            return (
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
                          {project.role === "owner" && <option value="owner">owner</option>}
                          <option value="maintainer">maintainer</option>
                          <option value="member">member</option>
                          <option value="viewer">viewer</option>
                        </select>
                      </div>
                      {member.status === "active" && (
                        <Button
                          variant="dangerQuiet"
                          aria-label={`เพิกถอนสิทธิ์ ${member.displayName}`}
                          {...revoke}
                          onClick={() =>
                            askToConfirm({
                              title: "เพิกถอนสิทธิ์สมาชิก",
                              body: `${member.displayName} (${member.email}) จะเข้าถึงโครงการ ${project.name} ไม่ได้ จนกว่าจะได้รับบทบาทใหม่`,
                              confirmLabel: "เพิกถอนสิทธิ์",
                              onConfirm: revoke.onClick,
                            })
                          }
                        >
                          เพิกถอนสิทธิ์
                        </Button>
                      )}
                    </div>
                  )}
              </li>
            );
          })}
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
