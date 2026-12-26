import type { Connections } from "@kyron/contracts";
import type { FormEvent } from "react";
import { ArrowSquareOutIcon } from "../icons";
import { KYRON_STATUS } from "../statuses";
import {
  Button,
  Field,
  fieldClass,
  Notice,
  Panel,
  StatusBadge,
  sourceClass,
  Tag,
  Time,
} from "../ui";
import { useAccountData } from "../use-account-data";
import type { KyronReply, PageProps } from "../use-workspace";

const EXAMPLES = [
  { label: "สถานะ GitHub PR 101", question: "สถานะ PR 101 เป็นอย่างไร", asOf: "" },
  {
    label: "เหตุผลที่เปลี่ยนมติ (ธ.ค. 2026)",
    question: "ทำไมทีมถึงเปลี่ยน sync-transport จาก polling เป็น webhook",
    asOf: "2026-12-01T00:00:00.000Z",
  },
  {
    label: "มติที่ใช้ในเดือน ต.ค. 2026",
    question: "ในเดือนตุลาคม 2026 ทีมใช้ sync-transport แบบไหน",
    asOf: "2026-10-15T00:00:00.000Z",
  },
  {
    label: "ร่างที่ยังไม่ยืนยัน (UNKNOWN)",
    question: "นโยบาย draft-log-retention ยืนยันแล้วหรือยัง",
    asOf: "",
  },
];

export function KyronPage({ workspace }: PageProps) {
  const { token, activeProject, request, inspectSource } = workspace;
  const { runQuestion, isAsking, replies, setReply, drafts, setDraft } = workspace;
  const answer = replies.kyron;
  const assistant = useAccountData<Connections>({ workspace }, "/api/v1/connections").data
    ?.assistant;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const question = drafts.kyronQuestion.trim();
    if (!token || !activeProject || !question) return;
    setReply({ kyron: undefined });
    void runQuestion("kyron", async (isOpen) => {
      let reply: KyronReply;
      try {
        const res = await request(`/api/v1/projects/${activeProject.id}/kyron/ask`, {
          method: "POST",
          body: { question, ...(drafts.kyronAsOf ? { asOf: drafts.kyronAsOf } : {}) },
        });
        const body = (await res.json()) as Partial<KyronReply> & { error?: string };
        reply = {
          ...body,
          status: body.status ?? "rejected",
          safeMessage: body.safeMessage ?? body.error ?? "KYRON ตอบคำถามนี้ไม่สำเร็จ กรุณาลองใหม่",
        };
      } catch {
        reply = { status: "rejected", safeMessage: "ไม่สามารถติดต่อ KYRON API ได้" };
      }
      if (isOpen()) setReply({ kyron: reply });
    });
  };

  return (
    <div className="max-w-3xl space-y-6">
      {assistant === "sample" && (
        <Notice tone="warning" title="คำตอบตัวอย่าง">
          เซิร์ฟเวอร์นี้ยังไม่ได้ต่อ AI จริง KYRON จึงตอบได้เฉพาะรูปแบบที่ตั้งไว้
        </Notice>
      )}
      {assistant === "off" && (
        <Notice tone="warning" title="เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า AI">
          KYRON ยังตอบคำถามไม่ได้ กรุณาติดต่อผู้ดูแลระบบ
        </Notice>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field id="kyron-question" label="คำถาม">
          <textarea
            id="kyron-question"
            rows={3}
            value={drafts.kyronQuestion}
            onChange={(event) => setDraft({ kyronQuestion: event.target.value })}
            className={fieldClass}
          />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm text-muted">ลองใช้คำถามตัวอย่าง</legend>
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((example) => (
              <Button
                key={example.label}
                onClick={() =>
                  setDraft({ kyronQuestion: example.question, kyronAsOf: example.asOf })
                }
              >
                {example.label}
              </Button>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Field id="kyron-as-of" label="อ้างอิงมติ ณ วันที่" className="w-full sm:w-64">
            <select
              id="kyron-as-of"
              value={drafts.kyronAsOf}
              onChange={(event) => setDraft({ kyronAsOf: event.target.value })}
              className={fieldClass}
            >
              <option value="">ล่าสุด</option>
              <option value="2026-10-15T00:00:00.000Z">15 ตุลาคม 2026</option>
              <option value="2026-12-01T00:00:00.000Z">1 ธันวาคม 2026</option>
            </select>
          </Field>
          <Button
            type="submit"
            variant="primary"
            busy={isAsking("kyron")}
            disabled={!activeProject || !drafts.kyronQuestion.trim()}
            className="w-full sm:w-auto"
          >
            {isAsking("kyron") ? "กำลังค้นหาหลักฐาน" : token ? "ถาม KYRON" : "เข้าสู่ระบบเพื่อถาม"}
          </Button>
        </div>
      </form>
      <div aria-live="polite">
        {answer && (
          <Panel className="enter-up space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <StatusBadge meta={KYRON_STATUS[answer.status]} value={answer.status} />
              {answer.observedAt && (
                <span>
                  ข้อมูล ณ <Time value={answer.observedAt} />
                </span>
              )}
            </div>
            <p className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">
              {answer.answer ?? answer.safeMessage ?? answer.formattedReply}
            </p>
            {answer.citations && answer.citations.length > 0 && (
              <div className="space-y-2 border-t border-line pt-4 text-sm">
                <h2 className="font-semibold">หลักฐานอ้างอิง</h2>
                <ul className="space-y-1">
                  {answer.citations.map((citation) => (
                    <li
                      key={citation.id}
                      className="flex items-center gap-2 [overflow-wrap:anywhere]"
                    >
                      <Tag tone="assistant">{citation.id}</Tag>
                      {/^https?:\/\//i.test(citation.url) ? (
                        <a
                          href={citation.url}
                          target="_blank"
                          rel="noreferrer"
                          className={sourceClass}
                        >
                          {citation.label}
                          <ArrowSquareOutIcon aria-hidden className="size-4 shrink-0" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => inspectSource(citation.url)}
                          className={sourceClass}
                        >
                          <span>
                            {citation.label}{" "}
                            <span className="font-mono text-xs">({citation.url})</span>
                          </span>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Panel>
        )}
      </div>
    </div>
  );
}
