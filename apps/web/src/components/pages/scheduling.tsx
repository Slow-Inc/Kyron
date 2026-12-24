import type { SchedulingResponseAction } from "@kyron/contracts";
import { SCHEDULING_STATUS } from "../statuses";
import { Button, EmptyState, PanelList, StatusBadge, Time } from "../ui";
import { type ProjectPageProps, readError } from "../use-workspace";

const DISCUSS_REASON = "ขอคุยเวลาเพิ่มเติม";
const DECLINE_REASON = "ติดภารกิจช่วงเวลานี้";

export function SchedulingPage({ workspace, views }: ProjectPageProps) {
  const { token, activeProject, sessionUserId, isManager, request, refresh } = workspace;
  const { actionProps, succeed, fail } = workspace;

  const respondToRequest = async (
    requestId: string,
    expectedVersion: number,
    action: SchedulingResponseAction,
    reason?: string,
  ) => {
    if (!token || !activeProject) return;
    try {
      const res = await request(
        `/api/v1/projects/${activeProject.id}/scheduling/requests/${requestId}/respond`,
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

  const bookRequest = async (requestId: string) => {
    if (!token || !activeProject) return;
    try {
      const res = await request(
        `/api/v1/projects/${activeProject.id}/scheduling/requests/${requestId}/book`,
        { method: "POST" },
      );
      const body = (await res.json().catch(() => ({}))) as {
        outcome?: string;
        externalEventId?: string;
        error?: string;
      };
      if (!res.ok) {
        fail(`จองนัดไม่สำเร็จ (${res.status}): ${body.error ?? body.outcome ?? "ชนเวลา"}`);
        await refresh();
        return;
      }
      succeed(`จองนัดสำเร็จ${body.externalEventId ? ` (${body.externalEventId})` : ""}`);
      await refresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับจองนัดไม่สำเร็จ");
    }
  };

  if (views.schedulingRequests.length === 0) {
    return <EmptyState title="ยังไม่มีคำขอนัดหมายในโครงการนี้" />;
  }
  return (
    <PanelList>
      {views.schedulingRequests.map((request) => {
        const inbox = views.schedulingInbox.find((item) => item.requestId === request.id);
        const respond = (action: SchedulingResponseAction, reason?: string) =>
          actionProps(`${action}:${request.id}`, () =>
            respondToRequest(request.id, request.version, action, reason),
          );
        return (
          <li key={request.id} className="space-y-2 p-4 text-sm [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-base font-semibold">{request.title}</h2>
              <StatusBadge meta={SCHEDULING_STATUS[request.status]} value={request.status} />
            </div>
            <p>
              <Time value={request.slotStart} /> ถึง <Time value={request.slotEnd} />
            </p>
            <p className="text-xs text-muted">
              คำขอรุ่น {request.version}
              {inbox &&
                `, กล่องแจ้งเตือน: ${
                  inbox.needsAction ? "รอคำตอบจากคุณ" : "ไม่มีสิ่งที่คุณต้องตอบ"
                }, การแจ้งเตือน ${inbox.deliveries.length} รายการ`}
              {request.externalEventId && (
                <>
                  , ปฏิทิน <span className="font-mono">{request.externalEventId}</span>
                </>
              )}
            </p>
            {request.status === "pending" && inbox?.needsAction && (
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
            {request.status === "approved" &&
              (isManager || request.organizerId === sessionUserId) && (
                <Button
                  variant="primary"
                  {...actionProps(`book:${request.id}`, () => bookRequest(request.id))}
                >
                  ตรวจเวลาซ้ำและจองนัด
                </Button>
              )}
          </li>
        );
      })}
    </PanelList>
  );
}
