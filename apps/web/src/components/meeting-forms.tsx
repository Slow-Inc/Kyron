import type { MeetingHistoryEntry, ProjectDashboardViews } from "../lib/project-views";
import { AddForm, lines } from "./add-form";
import type { PageProps } from "./use-workspace";
import { peopleOptions } from "./work-forms";

/** Records a meeting that is over. The web does not record sound. */
export function MeetingForm({
  workspace,
  views,
}: PageProps & {
  views: ProjectDashboardViews;
}) {
  return (
    <AddForm
      workspace={workspace}
      name="meeting"
      label="บันทึกประชุม"
      hint="สำหรับประชุมที่จบแล้ว หลังบันทึกให้กดเขียนรายงานในประชุมนั้น"
      saved="บันทึกประชุมแล้ว เขียนรายงานต่อได้เลย"
      start={{ title: "", purpose: "", participants: "", retentionDays: "90" }}
      fields={({ text, area, choose, tick }) => (
        <>
          {text("title", "ชื่อการประชุม", { required: true })}
          {area("purpose", "คุยเรื่องอะไร", { required: true, rows: 2 })}
          {tick(
            "participants",
            "ผู้เข้าร่วม",
            peopleOptions({ workspace, views }, { withViewers: false }),
            views.teamAdmin
              ? "ไม่มีชื่อผู้ชม เพราะระบบไม่ให้ผู้ชมเป็นผู้เข้าร่วม"
              : "บัญชีของคุณเลือกได้เฉพาะตัวเอง รายชื่อทีมเปิดให้ owner และ maintainer เท่านั้น",
          )}
          {choose(
            "retentionDays",
            "ทีมตั้งใจเก็บไว้นานเท่าไร",
            [30, 90, 180, 365].map((days) => ({ value: String(days), label: `${days} วัน` })),
            { required: true, hint: "เป็นข้อมูลประกอบ ระบบยังไม่ลบให้อัตโนมัติ" },
          )}
        </>
      )}
      toRequest={({ title = "", purpose = "", participants, retentionDays }) => {
        const expectedParticipantIds = lines(participants);
        if (expectedParticipantIds.length === 0) return "กรุณาเลือกผู้เข้าร่วมอย่างน้อย 1 คน";
        return {
          path: "meetings",
          body: {
            title: title.trim(),
            purpose: purpose.trim(),
            audience: "สมาชิกโครงการ",
            retentionDays: Number(retentionDays),
            stopControl: "ไม่มีการบันทึกเสียง",
            sourceKind: "manual_import",
            expectedParticipantIds,
          },
        };
      }}
    />
  );
}

export function MinutesForm({ workspace, entry }: PageProps & { entry: MeetingHistoryEntry }) {
  const isFirst = entry.minutes.length === 0;
  return (
    <AddForm
      workspace={workspace}
      name={`minutes-${entry.meeting.id}`}
      label={isFirst ? "เขียนรายงาน" : "เขียนรายงานรุ่นใหม่"}
      hint="บันทึกเป็นร่างก่อน เมื่อเผยแพร่แล้วจึงจะค้นหาเจอ"
      saved="บันทึกร่างรายงานแล้ว ตรวจแล้วกดเผยแพร่ได้เลย"
      start={{ summary: "" }}
      fields={({ area }) => area("summary", "สรุปการประชุม", { required: true, rows: 6 })}
      toRequest={({ summary = "" }) => ({
        path: `meetings/${entry.meeting.id}/minutes`,
        body: { summary: summary.trim() },
      })}
    />
  );
}
