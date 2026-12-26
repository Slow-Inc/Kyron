import type { DocumentSearchResponse } from "@kyron/contracts";
import type { FormEvent } from "react";
import { draftApproval } from "../../lib/decision-approval";
import { buildConfirmDecisionPayload, buildEvidenceTraceChains } from "../../lib/evidence-graph";
import { ArrowSquareOutIcon, FileTextIcon, WarningCircleIcon } from "../icons";
import { DecisionForm, DocumentForm } from "../knowledge-forms";
import { DECISION_STATUS } from "../statuses";
import {
  Button,
  EmptyState,
  Field,
  fieldClass,
  Panel,
  PanelList,
  SectionTitle,
  StatusBadge,
  sourceClass,
  Time,
} from "../ui";
import { type ProjectPageProps, readError } from "../use-workspace";

export function KnowledgePage(props: ProjectPageProps) {
  return (
    <>
      <DocumentSearch {...props} />
      <Decisions {...props} />
      <Documents {...props} />
    </>
  );
}

function DocumentSearch({ workspace, project }: ProjectPageProps) {
  const { request, fail, closeToast, inspectSource } = workspace;
  const { runQuestion, isAsking, replies, setReply, drafts, setDraft } = workspace;
  const result = replies.search;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!drafts.searchQuery.trim()) return;
    closeToast();
    void runQuestion("search", async (isOpen) => {
      try {
        const query = new URLSearchParams({ q: drafts.searchQuery.trim() });
        const res = await request(`/api/v1/projects/${project.id}/documents/search?${query}`);
        if (!res.ok) {
          const error = await readError(res);
          if (isOpen()) fail(error ?? "ค้นหาเอกสารไม่สำเร็จ");
          return;
        }
        const data = (await res.json()) as DocumentSearchResponse;
        if (isOpen()) setReply({ search: data });
      } catch {
        if (isOpen()) fail("เชื่อมต่อ API สำหรับค้นหาเอกสารไม่สำเร็จ");
      }
    });
  };

  return (
    <section className="space-y-3">
      <SectionTitle>ค้นหาในเอกสาร</SectionTitle>
      <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-3">
        <Field id="document-search" label="คำค้น" className="min-w-0 flex-1 basis-60">
          <input
            id="document-search"
            type="search"
            value={drafts.searchQuery}
            onChange={(event) => setDraft({ searchQuery: event.target.value })}
            placeholder="เช่น signed webhook หรือ ลดความล่าช้า"
            className={fieldClass}
          />
        </Field>
        <Button
          type="submit"
          variant="primary"
          busy={isAsking("search")}
          disabled={!drafts.searchQuery.trim()}
        >
          {isAsking("search") ? "กำลังค้นหา" : "ค้นหาเอกสาร"}
        </Button>
      </form>
      <div aria-live="polite">
        {result && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              พบ {result.hits.length} ข้อความ{" "}
              <span className="font-mono text-xs [overflow-wrap:anywhere]">
                ({result.searchMode}, {result.embeddingVersion})
              </span>
            </p>
            {result.hits.length === 0 ? (
              <EmptyState title="ไม่พบข้อความที่ตรงกับคำค้น">
                ลองใช้คำที่สั้นลง หรือคำที่ปรากฏในเอกสารโดยตรง
              </EmptyState>
            ) : (
              <PanelList>
                {result.hits.map((hit) => (
                  <li
                    key={hit.passageId}
                    className="space-y-1.5 p-4 text-sm [overflow-wrap:anywhere]"
                  >
                    <h3 className="font-semibold">
                      {hit.title}{" "}
                      <span className="font-normal text-muted">
                        รุ่น {hit.revisionNumber} ส่วนที่ {hit.passageIndex}
                      </span>
                    </h3>
                    <p className="max-w-[75ch]">{hit.snippet}</p>
                    <p className="font-mono text-xs text-muted">
                      คะแนน {hit.hybridScore}, {hit.embeddingVersion}
                    </p>
                    <button
                      type="button"
                      onClick={() => inspectSource(hit.sourceLocator)}
                      className={sourceClass}
                    >
                      <FileTextIcon aria-hidden className="size-4 shrink-0" />
                      <span>
                        เปิดต้นทาง <span className="font-mono text-xs">{hit.passageLocator}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </PanelList>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Decisions({ workspace, project, views }: ProjectPageProps) {
  const { sessionUserId, request, reloadAfterChange } = workspace;
  const { actionProps, busy, succeed, fail, drafts, setDraft, inspectSource } = workspace;

  const confirmDraft = async (decisionId: string, current: string[], added?: string) => {
    if (!sessionUserId) return;
    try {
      const res = await request(`/api/v1/projects/${project.id}/decisions/${decisionId}/confirm`, {
        method: "POST",
        body: buildConfirmDecisionPayload(sessionUserId, current, added),
      });
      if (!res.ok) {
        const error = await readError(res);
        fail(`ยืนยันร่างไม่สำเร็จ (${res.status}): ${error ?? "ขาดหลักฐานหรือผู้ตรวจ"}`);
        return;
      }
      succeed("ยืนยันมติเรียบร้อยแล้ว");
      await reloadAfterChange();
    } catch {
      fail("ไม่สามารถเชื่อมต่อ API เพื่อยืนยันมติได้");
    }
  };

  return (
    <section className="space-y-3">
      <SectionTitle hint="แต่ละมติเรียงจากรุ่นแรกไปรุ่นล่าสุด พร้อมหลักฐานที่ใช้ตัดสินใจ">มติและหลักฐาน</SectionTitle>
      <DecisionForm workspace={workspace} views={views} />
      {views.decisions.length === 0 ? (
        <EmptyState title="ยังไม่มีมติในโครงการนี้" />
      ) : (
        buildEvidenceTraceChains(views.decisions, views.documents, views.githubActivity.items).map(
          (chain) => (
            <Panel key={chain.decisionKey}>
              <div className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <h3 className="font-semibold">{chain.title}</h3>
                  <p className="font-mono text-xs text-muted">{chain.decisionKey}</p>
                </div>
                <StatusBadge
                  meta={DECISION_STATUS[chain.currentStatus]}
                  value={chain.currentStatus}
                />
              </div>
              <ol className="divide-y divide-line border-t border-line">
                {chain.steps.map(({ decision, evidenceNodes }) => {
                  const approval = draftApproval(decision.status, project.role);
                  const evidence = drafts.evidence[decision.id] ?? "";
                  // The API refuses a decision that cites a document it cannot open.
                  const usable = evidenceNodes
                    .filter((node) => !node.unavailable)
                    .map((node) => node.locator);
                  return (
                    <li
                      key={decision.id}
                      className="space-y-2 p-4 text-sm [overflow-wrap:anywhere]"
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                        <span className="text-sm font-semibold text-text">
                          รุ่น {decision.revisionNumber}
                        </span>
                        <StatusBadge
                          meta={DECISION_STATUS[decision.status]}
                          value={decision.status}
                        />
                        <span>
                          ผู้ตรวจ{" "}
                          {decision.reviewerId ? (
                            <span className="font-mono">{decision.reviewerId}</span>
                          ) : (
                            "ยังไม่มี"
                          )}
                        </span>
                        <span>
                          {decision.effectiveAt ? (
                            <>
                              มีผล <Time value={decision.effectiveAt} />
                            </>
                          ) : (
                            "ยังไม่มีผล"
                          )}
                        </span>
                      </div>
                      <p className="max-w-[75ch] font-medium">{decision.decision}</p>
                      <p className="max-w-[75ch] text-muted">เหตุผล: {decision.rationale}</p>
                      {decision.alternatives.length > 0 && (
                        <p className="max-w-[75ch] text-muted">
                          ทางเลือกที่พิจารณา: {decision.alternatives.join(", ")}
                        </p>
                      )}
                      {evidenceNodes.length === 0 ? (
                        <StatusBadge meta={{ label: "ยังไม่มีหลักฐาน จึงยืนยันไม่ได้", tone: "danger" }} />
                      ) : (
                        <ul
                          aria-label="หลักฐาน"
                          className="flex flex-wrap items-center gap-x-5 gap-y-1"
                        >
                          {evidenceNodes.map((node) => (
                            <li key={node.locator}>
                              {node.href ? (
                                <a
                                  href={node.href}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={sourceClass}
                                >
                                  <ArrowSquareOutIcon aria-hidden className="size-4 shrink-0" />
                                  {node.label}
                                </a>
                              ) : node.unavailable ? (
                                <span className="inline-flex items-center gap-1.5 text-danger-text">
                                  <WarningCircleIcon aria-hidden className="size-4 shrink-0" />
                                  เอกสารถูกเพิกถอนหรือเปิดไม่ได้: {node.locator}
                                </span>
                              ) : node.kind === "reference" ? (
                                <span className="font-mono text-xs text-muted">{node.label}</span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => inspectSource(node.locator)}
                                  className={sourceClass}
                                >
                                  <FileTextIcon aria-hidden className="size-4 shrink-0" />
                                  {node.label}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}

                      {approval === "waiting" && (
                        <p className="text-muted">รอ owner หรือ maintainer ของโปรเจกต์ยืนยัน</p>
                      )}
                      {approval === "confirm" && (
                        <div className="flex flex-wrap items-end gap-3 pt-1">
                          {views.documents.length > 0 && (
                            <>
                              <Field
                                id={`evidence-${decision.id}`}
                                label="เอกสารหลักฐาน"
                                className="min-w-0 flex-1 basis-60 sm:max-w-sm"
                              >
                                <select
                                  id={`evidence-${decision.id}`}
                                  value={evidence}
                                  onChange={(event) =>
                                    setDraft({
                                      evidence: {
                                        ...drafts.evidence,
                                        [decision.id]: event.target.value,
                                      },
                                    })
                                  }
                                  className={fieldClass}
                                >
                                  <option value="">เลือกเอกสารหลักฐาน</option>
                                  {views.documents.map((doc) => (
                                    <option key={doc.id} value={doc.sourceLocator}>
                                      {doc.title} (รุ่น {doc.revisionNumber})
                                    </option>
                                  ))}
                                </select>
                              </Field>
                              <Button
                                variant="primary"
                                {...actionProps(`confirm:${decision.id}`, () =>
                                  confirmDraft(decision.id, usable, evidence),
                                )}
                                disabled={
                                  busy || (!evidence && decision.sourceLocators.length === 0)
                                }
                              >
                                ยืนยันมติพร้อมแนบหลักฐาน
                              </Button>
                            </>
                          )}
                          {decision.sourceLocators.length === 0 && (
                            <Button
                              {...actionProps(`confirm:${decision.id}`, () =>
                                confirmDraft(decision.id, []),
                              )}
                            >
                              ทดลองยืนยันโดยไม่มีหลักฐาน (ระบบต้องบล็อก)
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </Panel>
          ),
        )
      )}
    </section>
  );
}

function Documents({ workspace, views }: ProjectPageProps) {
  const { liveState, highlightRef } = workspace;
  return (
    <section className="space-y-3">
      <SectionTitle>เอกสารต้นทาง ({views.documents.length})</SectionTitle>
      <DocumentForm workspace={workspace} views={views} />
      {views.documents.length === 0 ? (
        <EmptyState title="ยังไม่มีเอกสารในโครงการนี้" />
      ) : (
        <Panel className="divide-y divide-line overflow-hidden">
          {views.documents.map((doc) => {
            const highlighted = liveState.selectedSourceLocator === doc.sourceLocator;
            return (
              <article
                key={doc.id}
                ref={highlighted ? highlightRef : undefined}
                tabIndex={highlighted ? -1 : undefined}
                className={`space-y-2 p-4 text-sm -outline-offset-2 transition-colors [overflow-wrap:anywhere] ${
                  highlighted ? "bg-action-soft" : ""
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3 className="font-semibold">
                    {doc.title}{" "}
                    <span className="font-normal text-muted">รุ่น {doc.revisionNumber}</span>
                  </h3>
                  {highlighted && <StatusBadge meta={{ label: "หลักฐานที่เปิดอยู่", tone: "action" }} />}
                </div>
                <p className="font-mono text-xs text-muted">
                  {doc.filename}, sha256 {doc.sha256.slice(0, 12)}…
                  <span className="block">{doc.sourceLocator}</span>
                </p>
                <p className="max-w-[75ch] whitespace-pre-wrap">{doc.content}</p>
              </article>
            );
          })}
        </Panel>
      )}
    </section>
  );
}
