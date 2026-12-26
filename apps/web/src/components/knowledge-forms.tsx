import type { DocumentRevision } from "@kyron/contracts";
import { useRef } from "react";
import type { ProjectDashboardViews } from "../lib/project-views";
import { AddForm, lines } from "./add-form";
import { Field, fieldClass } from "./ui";
import type { PageProps } from "./use-workspace";

type FormProps = PageProps & { views: ProjectDashboardViews };

/** The text files that the API stores. */
const MIME_TYPES: Record<string, DocumentRevision["mimeType"]> = {
  md: "text/markdown",
  txt: "text/plain",
  json: "application/json",
};
const mimeTypeOf = (filename: string) =>
  MIME_TYPES[filename.split(".").at(-1)?.toLowerCase() ?? ""];
const MAX_BYTES = 512 * 1024;
const TOO_LARGE = "เอกสารใหญ่เกิน 512 KB กรุณาแบ่งเป็นหลายเอกสาร";

/** The newest revision of each document. */
function newestRevisions(revisions: readonly DocumentRevision[]): DocumentRevision[] {
  const newest = new Map<string, DocumentRevision>();
  for (const revision of revisions) {
    const known = newest.get(revision.documentId);
    if (!known || known.revisionNumber < revision.revisionNumber) {
      newest.set(revision.documentId, revision);
    }
  }
  return [...newest.values()];
}

export function DocumentForm({ workspace, views }: FormProps) {
  const documents = newestRevisions(views.documents);
  const chosenFile = useRef<File>(null);

  /** Returns the text, or null for a file that cannot be used or is no longer the chosen one. */
  const readFile = async (file: File): Promise<string | null> => {
    chosenFile.current = file;
    workspace.closeToast();
    if (!mimeTypeOf(file.name)) {
      workspace.fail("เลือกได้เฉพาะไฟล์ .md .txt และ .json ถ้าเป็นไฟล์ชนิดอื่นให้คัดลอกข้อความมาวาง");
      return null;
    }
    if (file.size > MAX_BYTES) {
      workspace.fail(TOO_LARGE);
      return null;
    }
    const text = await file.text();
    if (chosenFile.current !== file) return null;
    // Another encoding, such as an old Thai one, would be stored as unreadable text.
    if (/[\uFFFD\0]/.test(text)) {
      workspace.fail("อ่านไฟล์นี้ไม่ได้ กรุณาบันทึกเป็น UTF-8 แล้วเลือกใหม่");
      return null;
    }
    return text;
  };

  return (
    <AddForm
      workspace={workspace}
      name="document"
      label="เพิ่มเอกสาร"
      hint="เมื่อบันทึกแล้ว สมาชิกในโครงการจะค้นหาเอกสารนี้ได้ และใช้เป็นหลักฐานของมติได้"
      saved="เพิ่มเอกสารแล้ว"
      start={{ documentId: "", title: "", filename: "", content: "" }}
      fields={({ values, edit, id, text, area, choose }) => (
        <>
          {documents.length > 0 &&
            choose("documentId", "เป็นรุ่นใหม่ของ", [
              { value: "", label: "ไม่มี เป็นเอกสารใหม่" },
              ...documents.map((doc) => ({
                value: doc.documentId,
                label: `${doc.title} (ตอนนี้รุ่น ${doc.revisionNumber})`,
              })),
            ])}
          {!values.documentId && text("title", "ชื่อเอกสาร", { required: true })}
          <Field id={id("file")} label="เลือกไฟล์ (ไม่บังคับ)">
            <input
              id={id("file")}
              type="file"
              accept=".md,.txt,.json"
              aria-describedby={id("file-hint")}
              // Without this the browser ignores a file that is chosen again after a correction.
              onClick={(event) => {
                event.currentTarget.value = "";
              }}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                const content = file && (await readFile(file));
                if (!file || content === null || content === undefined) return;
                edit(({ title }) => ({
                  content,
                  title: title?.trim() || file.name.replace(/\.[^.]+$/, ""),
                  filename: file.name,
                }));
              }}
              className={fieldClass}
            />
            <p id={id("file-hint")} className="text-xs text-muted">
              {values.filename
                ? `ใช้ข้อความจาก ${values.filename} แก้ในช่องด้านล่างได้`
                : "ไฟล์ .md .txt หรือ .json ไม่เกิน 512 KB หรือพิมพ์ในช่องด้านล่าง"}
            </p>
          </Field>
          {area("content", "เนื้อหา", { required: true, rows: 8 })}
        </>
      )}
      toRequest={({ documentId, title = "", filename, content = "" }) => {
        if (new TextEncoder().encode(content).length > MAX_BYTES) return TOO_LARGE;
        const previous = documents.find((doc) => doc.documentId === documentId);
        const kept = previous?.filename ?? "document.md";
        // The form sends text, so a new revision of a PDF becomes a text file.
        const name = filename || (mimeTypeOf(kept) ? kept : kept.replace(/\.[^.]*$/, ".txt"));
        return {
          path: "documents/revisions",
          body: {
            ...(previous ? { documentId } : {}),
            title: previous?.title ?? title.trim(),
            filename: name,
            mimeType: mimeTypeOf(name) ?? "text/plain",
            content,
          },
        };
      }}
    />
  );
}

/**
 * A key that no other decision has, so a new decision never becomes a revision of an old one.
 * crypto.randomUUID is missing on a plain http address, such as one on a local network, but
 * getRandomValues is not.
 */
const newDecisionKey = (title: string) =>
  [
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "decision",
    ...crypto.getRandomValues(new Uint32Array(2)),
  ].join("-");

export function DecisionForm({ workspace, views }: FormProps) {
  return (
    <AddForm
      workspace={workspace}
      name="decision"
      label="เสนอมติ"
      hint="มติเริ่มเป็นร่าง owner หรือ maintainer ต้องยืนยันพร้อมหลักฐานก่อน KYRON จึงจะใช้ตอบ"
      saved="บันทึกร่างมติแล้ว รอยืนยัน"
      start={{ title: "", decision: "", rationale: "", alternatives: "", evidence: "" }}
      fields={({ text, area, tick }) => (
        <>
          {text("title", "หัวข้อมติ", { required: true })}
          {area("decision", "ตัดสินใจว่าอะไร", { required: true })}
          {area("rationale", "เหตุผล", { required: true })}
          {area("alternatives", "ทางเลือกอื่นที่พิจารณา", { hint: "ใส่บรรทัดละหนึ่งทางเลือก" })}
          {views.documents.length > 0 &&
            tick(
              "evidence",
              "เอกสารหลักฐาน (ไม่บังคับ)",
              views.documents.map((doc) => ({
                value: doc.sourceLocator,
                label: `${doc.title} (รุ่น ${doc.revisionNumber})`,
              })),
              "ถ้ายังไม่เลือก ผู้ยืนยันจะแนบให้ภายหลังได้",
            )}
        </>
      )}
      toRequest={({ title = "", decision = "", rationale = "", alternatives, evidence }) => ({
        path: "decisions",
        body: {
          decisionKey: newDecisionKey(title),
          title: title.trim(),
          decision: decision.trim(),
          rationale: rationale.trim(),
          alternatives: lines(alternatives),
          sourceLocators: lines(evidence),
        },
      })}
    />
  );
}
