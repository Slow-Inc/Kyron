import type { FormEvent } from "react";
import { isProjectEditor } from "../../lib/decision-approval";
import { MeetingForm, MinutesForm } from "../meeting-forms";
import { CAPTURE_STATUS, MINUTES_STATUS, PROPOSAL_LABELS } from "../statuses";
import {
  Button,
  EmptyState,
  Field,
  fieldClass,
  Panel,
  SectionTitle,
  StatusBadge,
  Tag,
} from "../ui";
import { type ProjectPageProps, readError } from "../use-workspace";

export function MeetingsPage(props: ProjectPageProps) {
  return (
    <>
      <MeetingSuggestion {...props} />
      <MeetingHistory {...props} />
    </>
  );
}

function MeetingSuggestion({ workspace, project }: ProjectPageProps) {
  const { request, fail, closeToast } = workspace;
  const { runQuestion, isAsking, replies, setReply, drafts, setDraft } = workspace;
  const reply = replies.suggest;

  const askForSuggestion = async (isOpen: () => boolean) => {
    if (!drafts.meetingMessage.trim()) return;
    setReply({ suggest: undefined });
    try {
      const res = await request(`/api/v1/projects/${project.id}/meetings/suggest`, {
        method: "POST",
        body: { message: drafts.meetingMessage.trim(), botMentioned: drafts.meetingMention },
      });
      if (!res.ok) {
        if (isOpen()) fail("ขอข้อเสนอจาก KYRON ไม่สำเร็จ กรุณาลองใหม่");
        return;
      }
      const suggest = await res.json();
      if (isOpen()) setReply({ suggest });
    } catch {
      if (isOpen()) fail("เชื่อมต่อ API สำหรับข้อเสนอระหว่างประชุมไม่สำเร็จ");
    }
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    closeToast();
    void runQuestion("suggest", askForSuggestion);
  };

  return (
    <section className="space-y-3">
      <SectionTitle hint="KYRON ตอบเฉพาะเมื่อถูกเรียกด้วย @KYRON">ขอข้อเสนอระหว่างประชุม</SectionTitle>
      <form onSubmit={handleSubmit} className="space-y-3">
        <Field id="meeting-message" label="ข้อความในประชุม">
          <input
            id="meeting-message"
            type="text"
            value={drafts.meetingMessage}
            onChange={(event) => setDraft({ meetingMessage: event.target.value })}
            className={fieldClass}
          />
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex min-h-11 items-center gap-3 text-sm pointer-fine:min-h-8">
            <input
              type="checkbox"
              checked={drafts.meetingMention}
              onChange={(event) => setDraft({ meetingMention: event.target.checked })}
              className="size-5 shrink-0 accent-action"
            />
            เรียก @KYRON ในข้อความนี้
          </label>
          <Button
            type="submit"
            variant="primary"
            busy={isAsking("suggest")}
            disabled={!drafts.meetingMessage.trim()}
          >
            ส่งข้อความทดสอบ
          </Button>
        </div>
      </form>
      <div aria-live="polite">
        {reply?.silent && (
          <p className="text-sm text-muted">
            KYRON ไม่ตอบ เพราะข้อความนี้ไม่ได้เรียก @KYRON (silent=true)
          </p>
        )}
        {reply && !reply.silent && (
          <Panel className="divide-y divide-line text-sm [overflow-wrap:anywhere]">
            <div className="space-y-2 p-4">
              <h3 className="font-semibold">ข้อเสนอที่ยังไม่ยืนยัน</h3>
              {reply.suggestions.map((suggestion) => (
                <p key={suggestion.idea}>
                  <Tag tone="warning">{suggestion.label}</Tag> {suggestion.idea}
                </p>
              ))}
            </div>
            <div className="space-y-2 p-4">
              <h3 className="font-semibold">ข้อเท็จจริงจากมติที่ยืนยันแล้ว</h3>
              {reply.confirmedFacts.length === 0 ? (
                <p className="text-muted">ยังไม่มีมติที่ยืนยัน</p>
              ) : (
                reply.confirmedFacts.map((fact) => (
                  <p key={fact.citationId}>
                    <Tag tone="assistant">{fact.citationId}</Tag> {fact.summary}
                  </p>
                ))
              )}
            </div>
          </Panel>
        )}
      </div>
    </section>
  );
}

function MeetingHistory({ workspace, project, views }: ProjectPageProps) {
  const { sessionUserId, request, refresh, actionProps, succeed, fail } = workspace;

  const canEdit = isProjectEditor(project.role);

  const reviewMinutes = async (minutesId: string, action: "publish" | "retract") => {
    if (!sessionUserId) return;
    try {
      const res = await request(
        `/api/v1/projects/${project.id}/meetings/minutes/${minutesId}/review`,
        { method: "POST", body: { action, reviewerId: sessionUserId } },
      );
      if (!res.ok) {
        const error = await readError(res);
        fail(`อัปเดตรายงานประชุมไม่สำเร็จ (${res.status}): ${error ?? "ไม่สำเร็จ"}`);
        return;
      }
      succeed(
        action === "publish"
          ? "เผยแพร่รายงานประชุมเข้าสู่ระบบค้นหาของโครงการแล้ว"
          : "ถอนรายงานประชุมและนำออกจากผลค้นหาแล้ว",
      );
      await refresh();
    } catch {
      fail("เชื่อมต่อ API สำหรับรายงานประชุมไม่สำเร็จ");
    }
  };

  return (
    <section className="space-y-3">
      <SectionTitle>ประวัติการประชุม</SectionTitle>
      <MeetingForm workspace={workspace} views={views} />
      {views.meetings.length === 0 ? (
        <EmptyState title="ยังไม่มีประวัติการประชุมในโครงการนี้" />
      ) : (
        views.meetings.map(({ meeting, sourceLabel, tracks, ...entry }) => (
          <Panel key={meeting.id} className="divide-y divide-line text-sm [overflow-wrap:anywhere]">
            <div className="space-y-2 p-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h3 className="mr-auto text-base font-semibold">{meeting.title}</h3>
                <Tag tone={sourceLabel === "manual_import" ? "warning" : "neutral"}>
                  {sourceLabel}
                </Tag>
                <StatusBadge
                  meta={CAPTURE_STATUS[meeting.captureState]}
                  value={meeting.captureState}
                />
              </div>
              <p className="max-w-[75ch]">{meeting.purpose}</p>
              <p className="max-w-[75ch] text-xs text-muted">
                ผู้เข้าถึง {meeting.audience}, เก็บ {meeting.retentionDays} วัน,{" "}
                {sourceLabel === "manual_import" ? (
                  // Nothing was recorded, so there is no consent to count.
                  <>ผู้เข้าร่วม {meeting.expectedParticipantIds.length} คน, ไม่ได้บันทึกเสียง</>
                ) : (
                  <>
                    ยินยอมแล้ว {meeting.consentedUserIds.length} จาก{" "}
                    {meeting.expectedParticipantIds.length} คน (รอบ {meeting.consentRound}),{" "}
                    {tracks.length} แทร็กเสียง, วิธีหยุดบันทึก: {meeting.stopControl}
                  </>
                )}
              </p>
            </div>

            {entry.transcriptSegments.length > 0 && (
              <div className="space-y-3 p-4">
                <h4 className="font-semibold">บทถอดเสียง</h4>
                <ul className="space-y-3">
                  {entry.transcriptSegments.map((segment) => (
                    <li key={segment.id} className="space-y-0.5">
                      <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <Tag>{segment.language.toUpperCase()}</Tag>
                        <span className="tabular-nums">
                          {(segment.startOffsetMs / 1000).toFixed(1)} ถึง{" "}
                          {(segment.endOffsetMs / 1000).toFixed(1)} วินาที
                        </span>
                        <span>รุ่น {segment.revisionNumber}</span>
                        {segment.speakerUncertain && (
                          <StatusBadge meta={{ label: "ไม่แน่ใจผู้พูด", tone: "warning" }} />
                        )}
                      </p>
                      <p className="max-w-[75ch]">{segment.text}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {entry.minutes.map((minutes) => (
              <div key={minutes.id} className="space-y-2 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <h4 className="font-semibold">รายงานการประชุม รุ่น {minutes.revisionNumber}</h4>
                  <StatusBadge meta={MINUTES_STATUS[minutes.status]} value={minutes.status} />
                  {canEdit && minutes.status === "draft" && (
                    <Button
                      variant="primary"
                      className="sm:ml-auto"
                      {...actionProps(`minutes:${minutes.id}`, () =>
                        reviewMinutes(minutes.id, "publish"),
                      )}
                    >
                      เผยแพร่เข้าการค้นหา
                    </Button>
                  )}
                  {canEdit && minutes.status === "published" && (
                    <Button
                      variant="dangerQuiet"
                      className="sm:ml-auto"
                      {...actionProps(`minutes:${minutes.id}`, () =>
                        reviewMinutes(minutes.id, "retract"),
                      )}
                    >
                      ถอนรายงาน
                    </Button>
                  )}
                </div>
                <p className="max-w-[75ch]">{minutes.summary}</p>
                {minutes.proposals.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-muted">
                    {minutes.proposals.map((proposal) => (
                      <li key={proposal.decisionKey}>
                        <span className="font-medium text-text">{proposal.title}</span>{" "}
                        {PROPOSAL_LABELS[proposal.status] ?? proposal.status}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}

            {canEdit && (
              <div className="p-4">
                <MinutesForm
                  workspace={workspace}
                  entry={{ meeting, sourceLabel, tracks, ...entry }}
                />
              </div>
            )}
          </Panel>
        ))
      )}
    </section>
  );
}
