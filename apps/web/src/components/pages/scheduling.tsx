import {
  currentSchedulingStatus,
  NEEDS_NEW_TIME,
  type SchedulingRequestRecord,
  type SchedulingResponseAction,
} from "@kyron/contracts";
import type { ReactNode } from "react";
import { readTime, suggestTime } from "../../lib/meeting-time";
import { AddForm, lines, type TextOptions } from "../add-form";
import { SCHEDULING_STATUS } from "../statuses";
import { Button, EmptyState, PanelList, SectionTitle, StatusBadge, Time } from "../ui";
import { type PageProps, type ProjectPageProps, readError } from "../use-workspace";
import { peopleOptions } from "../work-forms";

const DISCUSS_REASON = "ขอคุยเวลาเพิ่มเติม";
const DECLINE_REASON = "ติดภารกิจช่วงเวลานี้";

const timeFields = (text: (field: string, label: string, options?: TextOptions) => ReactNode) => (
  <div className="grid gap-4 sm:grid-cols-3">
    {text("start", "เวลาเริ่ม", { type: "datetime-local", required: true })}
    {text("end", "เวลาสิ้นสุด", { type: "datetime-local", required: true })}
    {text("expires", "ตอบได้ถึง", { type: "datetime-local", required: true })}
  </div>
);

/** Tells everyone who is invited, on the web and in Discord. Returns the problem, if any. */
function sendCardsFor({ workspace, project }: Pick<ProjectPageProps, "workspace" | "project">) {
  return async (requestId: string | undefined) => {
    const failed = "บันทึกแล้ว แต่ยังส่งการแจ้งเตือนไม่สำเร็จ กรุณาแจ้งผู้เข้าร่วมเอง";
    if (!requestId) return failed;
    try {
      const res = await workspace.request(
        `/api/v1/projects/${project.id}/scheduling/requests/${requestId}/deliver`,
        { method: "POST", body: { channels: ["web_inbox", "discord_card"] } },
      );
      return res.ok ? undefined : failed;
    } catch {
      return failed;
    }
  };
}

function NewTimeForm({
  workspace,
  project,
  request,
}: PageProps & Pick<ProjectPageProps, "project"> & { request: SchedulingRequestRecord }) {
  const sendCards = sendCardsFor({ workspace, project });
  return (
    <AddForm
      workspace={workspace}
      name={`new-time-${request.id}`}
      label="เสนอเวลาใหม่"
      hint="ทุกคนต้องตอบใหม่ คำตอบของเวลาเดิมจะไม่นับ"
      saved="เสนอเวลาใหม่และแจ้งผู้เข้าร่วมแล้ว"
      reasons={{
        409: "นัดนี้จองไว้แล้ว คำขอยังรอคำตอบหรือเปลี่ยนไปแล้ว หรือมีคนในคำขอออกจากโครงการแล้ว กรุณารีเฟรชข้อมูลเพื่อดูสถานะล่าสุด ถ้ามีคนออกแล้วให้สร้างคำขอใหม่ แต่ถ้าเคยกดจองไว้ ให้ถามผู้จัดก่อนว่ามีนัดในปฏิทินแล้วหรือไม่",
        502: "ยังตรวจไม่ได้ว่ามีนัดนี้ในปฏิทินแล้วหรือไม่ ให้ผู้จัดเชื่อม Google Calendar ด้วยบัญชีเดิม แล้วลองใหม่ ถ้าใช้บัญชีเดิมไม่ได้แล้ว ให้ผู้จัดเปิดปฏิทินดูว่ามีนัดนี้หรือไม่ ถ้าไม่มีค่อยสร้างคำขอใหม่",
      }}
      start={suggestTime()}
      fields={({ text }) => timeFields(text)}
      toRequest={(values) => {
        const time = readTime(values);
        if (typeof time === "string") return time;
        return {
          path: `scheduling/requests/${request.id}/reschedule`,
          body: { ...time, expectedVersion: request.version },
        };
      }}
      afterSave={() => sendCards(request.id)}
    />
  );
}

export function SchedulingPage({ workspace, project, views }: ProjectPageProps) {
  const { sessionUserId, isManager, request, refresh, actionProps, succeed, fail } = workspace;
  const sendCards = sendCardsFor({ workspace, project });

  const respondToRequest = async (
    requestId: string,
    expectedVersion: number,
    action: SchedulingResponseAction,
    reason?: string,
  ) => {
    try {
      const res = await request(
        `/api/v1/projects/${project.id}/scheduling/requests/${requestId}/respond`,
        { method: "POST", body: { action, expectedVersion, ...(reason ? { reason } : {}) } },
      );
      if (!res.ok) {
        const error = await readError(res);
        fail(`ตอบบัตรนัดหมายไม่สำเร็จ (${res.status}): ${error ?? "ไม่สำเร็จ"}`);
        return;
      }
      succeed("บันทึกคำตอบแล้ว");
      await refresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับนัดหมายไม่สำเร็จ");
    }
  };

  const namesOf = (userIds: readonly string[]) =>
    userIds
      .map((userId) =>
        userId === sessionUserId
          ? "คุณ"
          : (views.teamAdmin?.members.find((member) => member.userId === userId)?.displayName ??
            "ผู้เข้าร่วมคนอื่น"),
      )
      .join(", ");

  const bookRequest = async (requestId: string) => {
    try {
      const res = await request(
        `/api/v1/projects/${project.id}/scheduling/requests/${requestId}/book`,
        { method: "POST" },
      );
      const body = (await res.json().catch(() => ({}))) as {
        outcome?: string;
        externalEventId?: string;
        conflictingParticipants?: string[];
        unreadableParticipants?: string[];
        error?: string;
      };
      if (!res.ok) {
        if (body.outcome === "calendar_unavailable") {
          fail(
            `ยังจองไม่ได้ เพราะอ่านปฏิทินไม่ได้: ${namesOf(body.unreadableParticipants ?? [])} ตรวจว่าเชื่อม Google Calendar ในหน้าเชื่อมต่อแอปแล้ว แล้วกดปุ่มเดิมอีกครั้ง ทุกคนไม่ต้องตอบใหม่`,
          );
        } else if (body.outcome === "conflict") {
          const busy = namesOf(body.conflictingParticipants ?? []);
          fail(
            `จองนัดไม่สำเร็จ: ${busy ? `${busy} ไม่ว่างในเวลานี้` : "นัดนี้ถูกลบในปฏิทินแล้ว"} กรุณาเสนอเวลาใหม่`,
          );
        } else if (res.status === 502) {
          fail(
            "ยังไม่รู้ว่ามีนัดนี้ในปฏิทินแล้วหรือไม่ ให้ผู้จัดเชื่อมต่อด้วยบัญชี Google เดิม แล้วกดปุ่มเดิมอีกครั้ง ระบบจะตรวจก่อนเพื่อไม่ให้เกิดนัดซ้ำ ถ้าใช้บัญชีเดิมไม่ได้แล้ว ให้ผู้จัดเปิดปฏิทินดูว่ามีนัดนี้หรือไม่ ถ้าไม่มีค่อยสร้างคำขอใหม่",
          );
        } else if (res.status === 409) {
          fail(
            "ไม่ได้จองนัดใหม่ เพราะคำขอหมดเวลา เปลี่ยนไปแล้ว หรือมีคนในคำขอออกจากโครงการแล้ว ถ้ารายการยังไม่ขึ้นว่าจองแล้ว ให้เสนอเวลาใหม่ หรือสร้างคำขอใหม่ถ้ามีคนออกแล้ว แต่ถ้าผู้จัดเป็นคนที่ออก ให้ถามผู้จัดก่อนว่ามีนัดในปฏิทินแล้วหรือไม่",
          );
        } else {
          fail(`จองนัดไม่สำเร็จ (${res.status}): ${body.error ?? "กรุณาลองใหม่"}`);
        }
        await refresh();
        return;
      }
      succeed(`จองนัดสำเร็จ${body.externalEventId ? ` (${body.externalEventId})` : ""}`);
      await refresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับจองนัดไม่สำเร็จ");
    }
  };

  return (
    <div className="space-y-6">
      <SectionTitle>รายการคำขอนัดหมาย ({views.schedulingRequests.length})</SectionTitle>
      <AddForm
        workspace={workspace}
        name="schedule"
        label="สร้างคำขอนัดหมาย"
        hint="ผู้เข้าร่วมจะได้รับแจ้งบนเว็บ และใน Discord ถ้าเชื่อมบัญชีไว้"
        saved="สร้างคำขอนัดหมายและแจ้งผู้เข้าร่วมแล้ว"
        start={{ title: "", people: "", ...suggestTime() }}
        fields={({ text, tick }) => (
          <>
            {text("title", "หัวข้อ", { required: true, placeholder: "เช่น Sprint review" })}
            {timeFields(text)}
            {tick(
              "people",
              "ผู้เข้าร่วม",
              peopleOptions({ workspace, views }),
              views.teamAdmin
                ? undefined
                : "บัญชีของคุณเลือกได้เฉพาะตัวเอง รายชื่อทีมเปิดให้ owner และ maintainer เท่านั้น",
            )}
          </>
        )}
        toRequest={({ title = "", people, ...times }) => {
          const time = readTime(times);
          if (typeof time === "string") return time;
          const participantIds = lines(people);
          if (participantIds.length === 0) return "กรุณาเลือกผู้เข้าร่วมอย่างน้อย 1 คน";
          return {
            path: "scheduling/requests",
            body: { title: title.trim(), participantIds, ...time },
          };
        }}
        afterSave={(saved) => sendCards((saved as { request?: { id: string } }).request?.id)}
      />

      {views.schedulingRequests.length === 0 ? (
        <EmptyState title="ยังไม่มีคำขอนัดหมายในโครงการนี้" />
      ) : (
        <PanelList>
          {views.schedulingRequests.map((req) => {
            const inbox = views.schedulingInbox.find((item) => item.requestId === req.id);
            const status = currentSchedulingStatus(req);
            // Booking also finds the event of an earlier try, whose reply may have been lost.
            const mayBeBooked = req.status === "approved" && status === "expired";
            const isOrganizer = isManager || req.organizerId === sessionUserId;
            const respond = (action: SchedulingResponseAction, reason?: string) =>
              actionProps(`${action}:${req.id}`, () =>
                respondToRequest(req.id, req.version, action, reason),
              );
            return (
              <li key={req.id} className="space-y-2 p-4 text-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-base font-semibold">{req.title}</h2>
                  <StatusBadge meta={SCHEDULING_STATUS[status]} value={status} />
                </div>
                <p>
                  <Time value={req.slotStart} /> ถึง <Time value={req.slotEnd} />
                </p>
                <p className="text-xs text-muted">
                  คำขอรุ่น {req.version}
                  {inbox &&
                    `, กล่องแจ้งเตือน: ${
                      inbox.needsAction && status === "pending" ? "รอคำตอบจากคุณ" : "ไม่มีสิ่งที่คุณต้องตอบ"
                    }, การแจ้งเตือน ${inbox.deliveries.length} รายการ`}
                  {req.externalEventId && (
                    <>
                      , ปฏิทิน <span className="font-mono">{req.externalEventId}</span>
                    </>
                  )}
                </p>
                {status === "pending" && inbox?.needsAction && (
                  <>
                    <div className="flex flex-wrap gap-3 pt-1">
                      <Button variant="primary" {...respond("accept")}>
                        ตอบรับ
                      </Button>
                      <Button {...respond("discuss", DISCUSS_REASON)}>ขอคุยเพิ่ม</Button>
                      <Button variant="dangerQuiet" {...respond("decline", DECLINE_REASON)}>
                        ปฏิเสธ
                      </Button>
                    </div>
                    <p className="text-xs text-muted">
                      ขอคุยเพิ่มจะส่งเหตุผล “{DISCUSS_REASON}” ส่วนปฏิเสธจะส่ง “{DECLINE_REASON}”
                    </p>
                  </>
                )}
                {status === "approved" && isOrganizer && (
                  <Button
                    variant="primary"
                    {...actionProps(`book:${req.id}`, () => bookRequest(req.id))}
                  >
                    ตรวจเวลาซ้ำและจองนัด
                  </Button>
                )}
                {mayBeBooked && isOrganizer && (
                  <>
                    <Button {...actionProps(`book:${req.id}`, () => bookRequest(req.id))}>
                      ตรวจว่ามีนัดในปฏิทินแล้วหรือไม่
                    </Button>
                    <p className="text-xs text-muted">
                      ถ้าเคยกดจองแล้วไม่รู้ผล ให้ตรวจก่อนเสนอเวลาใหม่ ถ้าเวลาตอบยังไม่หมดตามเวลาของเซิร์ฟเวอร์
                      ปุ่มนี้จะจองนัดให้เลย
                    </p>
                  </>
                )}
                {NEEDS_NEW_TIME.includes(status) &&
                  (isOrganizer ? (
                    <NewTimeForm workspace={workspace} project={project} request={req} />
                  ) : (
                    <p className="text-muted">รอผู้นัดหรือผู้ดูแลโครงการเสนอเวลาใหม่</p>
                  ))}
              </li>
            );
          })}
        </PanelList>
      )}
    </div>
  );
}
