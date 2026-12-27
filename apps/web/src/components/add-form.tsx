import { STALE_ITEM } from "@kyron/contracts";
import { type FormEvent, type ReactNode, useEffect, useId, useRef } from "react";
import { isProjectEditor } from "../lib/decision-approval";
import { Button, Field, fieldClass, Panel } from "./ui";
import { type PageProps, readError } from "./use-workspace";

/** Every value is text. A list is one item per line. */
export type FormValues = Record<string, string>;

export interface Option {
  value: string;
  label: string;
}

export const lines = (value = "") =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

interface FieldOptions {
  /** A blank required field stops the form. */
  required?: boolean;
  hint?: string;
}

export interface TextOptions extends FieldOptions {
  type?: "text" | "number" | "datetime-local";
  /**
   * Text with the keyboard for an email. The type email would stop the form with a message in the
   * browser's language, before the API can say what is wrong.
   */
  isEmail?: boolean;
  min?: number;
  max?: number;
  placeholder?: string;
}

export interface FormFields {
  values: FormValues;
  /** Receives the newest values, which matters after something slow such as reading a file. */
  edit: (change: (values: FormValues) => FormValues) => void;
  /** For a field that the helpers below do not cover. */
  id: (field: string) => string;
  text: (field: string, label: string, options?: TextOptions) => ReactNode;
  area: (field: string, label: string, options?: FieldOptions & { rows?: number }) => ReactNode;
  choose: (
    field: string,
    label: string,
    choices: readonly Option[],
    options?: FieldOptions & { onChoose?: (value: string) => FormValues },
  ) => ReactNode;
  tick: (field: string, label: string, choices: readonly Option[], hint?: string) => ReactNode;
}

const ADD_REFUSED: Record<number, string> = {
  403: "บัญชีนี้ไม่มีสิทธิ์เพิ่มข้อมูลในโครงการนี้",
};
const EDIT_REFUSED: Record<number, string> = {
  403: "แก้ไม่ได้ รายการนี้อาจถูกลบไปแล้ว หรือบัญชีนี้ไม่มีสิทธิ์แก้ข้อมูลในโครงการนี้",
};
const CHANGED_MEANWHILE =
  "รายการนี้ถูกแก้หลังจากที่เปิดฟอร์มนี้ ช่องที่คุณไม่ได้แก้แสดงค่าล่าสุดแล้ว ส่วนช่องที่คุณแก้จะแทนค่าล่าสุด ตรวจดูแล้วกดบันทึกอีกครั้ง";
const CHANGED_RELOAD_FAILED =
  "รายการนี้ถูกแก้หลังจากที่เปิดฟอร์มนี้ แต่โหลดค่าล่าสุดไม่สำเร็จ กดปุ่มรีเฟรชข้อมูลแล้วลองบันทึกอีกครั้ง";
/** In the draft of a saved item: the version that the reader started from. */
const OPENED = "openedVersion";

/** The parts of a request that differ from what is saved, or null when nothing does. */
function changedParts(saved: object, next: object): Record<string, unknown> | null {
  const before = new Map(Object.entries(saved));
  const changed = Object.entries(next).filter(([key, value]) => before.get(key) !== value);
  return changed.length > 0 ? Object.fromEntries(changed) : null;
}

/**
 * A button that opens a form, which adds one item to the open project or corrects a saved one. The
 * draft is kept in the workspace, so it survives another page or a failed save. A viewer gets
 * neither. The draft of a saved item has only what the reader changed, so the other fields always
 * show the newest values, and only the changes are sent.
 */
export function AddForm({
  workspace,
  name,
  label,
  itemTitle,
  savedVersion,
  hint,
  start,
  fields,
  toRequest,
  saved,
  reasons,
  afterSave,
  changesProject = false,
}: PageProps & {
  /** Names the draft and the fields, so it is unique on the page. */
  name: string;
  label: string;
  /** Names the saved item for people who only hear the button. */
  itemTitle?: string;
  /** With the version of a saved item, the form corrects that item. */
  savedVersion?: number;
  hint?: string;
  /** For a saved item these are its values. */
  start: FormValues;
  fields: (form: FormFields) => ReactNode;
  /** Text is a problem to show instead of sending. */
  toRequest: (values: FormValues) => { path: string; body: object } | string;
  saved: string;
  /** What a refusal means here, by HTTP status. */
  reasons?: Record<number, string>;
  /** Runs with the API's reply once the item is saved. Text is a problem to show. */
  afterSave?: (reply: unknown) => Promise<string | undefined>;
  /** For an item that changes the project itself and not only its data. */
  changesProject?: boolean;
}) {
  const { activeProject, request, actionProps, succeed, fail, closeToast } = workspace;
  const draft = workspace.formDrafts[name];
  const setDraft = (values: FormValues | undefined) => workspace.setFormDraft(name, values);
  const isOpen = draft !== undefined;
  const isEdit = savedVersion !== undefined;
  const titleId = useId();
  const openerRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Not on the first render: a draft that is still open must not take the focus from the page.
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    if (wasOpen.current === isOpen) return;
    wasOpen.current = isOpen;
    if (isOpen) formRef.current?.querySelector<HTMLElement>("input, select, textarea")?.focus();
    // The closed form took the focus with it, unless the reader has gone on with something else.
    else if (document.activeElement === document.body) openerRef.current?.focus();
  }, [isOpen]);

  if (!isProjectEditor(activeProject?.role)) return null;
  if (!draft) {
    return (
      <Button
        ref={openerRef}
        data-add-button={isEdit ? undefined : true}
        aria-label={itemTitle && `${label} ${itemTitle}`}
        onClick={() => setDraft(isEdit ? { [OPENED]: String(savedVersion) } : start)}
      >
        {label}
      </Button>
    );
  }

  const values = isEdit ? { ...start, ...draft } : draft;

  const save = async (path: string, body: object) => {
    try {
      const res = await request(`/api/v1/projects/${activeProject?.id}/${path}`, {
        method: isEdit ? "PATCH" : "POST",
        body,
      });
      if (!res.ok) {
        const error = await readError(res);
        if (isEdit && res.status === 409 && error?.startsWith(STALE_ITEM)) {
          const refreshed = await workspace.refresh();
          if (refreshed) {
            // The next save starts from the values that this loaded.
            edit(() => ({ [OPENED]: "" }));
            fail(CHANGED_MEANWHILE);
          } else {
            fail(CHANGED_RELOAD_FAILED);
          }
          return;
        }
        const reason = reasons?.[res.status] ?? (isEdit ? EDIT_REFUSED : ADD_REFUSED)[res.status];
        fail(reason ?? `${label}ไม่สำเร็จ: ${error ?? "กรุณาลองใหม่"}`);
        return;
      }
      const problem = await afterSave?.(await res.json().catch(() => ({})));
      workspace.clearFormDraft(name, draft);
      if (problem) fail(problem);
      else succeed(saved);
      await (changesProject ? workspace.reloadAfterChange() : workspace.refresh());
    } catch {
      // The reply was lost, so the item may exist already.
      fail("เชื่อมต่อ API ไม่สำเร็จ กดปุ่มรีเฟรชข้อมูลในหน้านี้เพื่อดูว่าบันทึกแล้วหรือยัง ข้อความที่กรอกยังอยู่");
    }
  };

  const { onClick: _, ...submitState } = actionProps(`add:${name}`, async () => {});
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    closeToast();
    const controls = event.currentTarget.querySelectorAll<HTMLInputElement>("[required]");
    const blank = [...controls].find((control) => !control.value.trim());
    if (blank) {
      fail(`กรุณากรอก${blank.labels?.[0]?.textContent ?? "ข้อมูลให้ครบ"}`);
      blank.focus();
      return;
    }
    const next = toRequest(values);
    if (typeof next === "string") {
      fail(next);
      return;
    }
    let { body } = next;
    if (isEdit) {
      if (draft[OPENED] && draft[OPENED] !== String(savedVersion)) {
        edit(() => ({ [OPENED]: String(savedVersion) }));
        fail(CHANGED_MEANWHILE);
        return;
      }
      const before = toRequest(start);
      if (typeof before === "string") {
        fail(before);
        return;
      }
      const changes = changedParts(before.body, body);
      if (!changes) {
        setDraft(undefined);
        return;
      }
      body = { version: savedVersion, ...changes };
    }
    actionProps(`add:${name}`, () => save(next.path, body)).onClick();
  };

  const id = (field: string) => `${name}-${field}`;
  const edit = (change: (values: FormValues) => FormValues) =>
    workspace.editFormDraft(name, change);
  const set = (values: FormValues) => edit(() => values);
  const control = (field: string, { required, hint }: FieldOptions) => ({
    id: id(field),
    required,
    value: values[field] ?? "",
    "aria-describedby": hint ? `${id(field)}-hint` : undefined,
    onChange: (event: { target: { value: string } }) => set({ [field]: event.target.value }),
    className: fieldClass,
  });
  const labelled = (
    field: string,
    text: string,
    { required, hint }: FieldOptions,
    children: ReactNode,
  ) => (
    <Field id={id(field)} label={required ? text : `${text} (ไม่บังคับ)`}>
      {children}
      {hint && (
        <p id={`${id(field)}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      )}
    </Field>
  );
  const form: FormFields = {
    values,
    edit,
    id,
    text: (field, text, { type = "text", isEmail, min, max, placeholder, ...options } = {}) =>
      labelled(
        field,
        text,
        options,
        <input
          {...control(field, options)}
          {...{ type, min, max, placeholder }}
          {...(isEmail && { inputMode: "email", autoCapitalize: "none", spellCheck: false })}
        />,
      ),
    area: (field, text, { rows = 3, ...options } = {}) =>
      labelled(field, text, options, <textarea {...control(field, options)} rows={rows} />),
    choose: (field, text, choices, { onChoose, ...options } = {}) =>
      labelled(
        field,
        text,
        options,
        <select
          {...control(field, options)}
          onChange={(event) =>
            set({ [field]: event.target.value, ...onChoose?.(event.target.value) })
          }
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>,
      ),
    tick: (field, text, choices, tickHint) => {
      const chosen = lines(values[field]);
      return (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-text">{text}</legend>
          {tickHint && <p className="text-xs text-muted">{tickHint}</p>}
          <div className="flex flex-wrap gap-3">
            {choices.map(({ value, label: choice }) => (
              <label
                key={value}
                className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-control border border-control px-3 py-2 text-sm [overflow-wrap:anywhere] pointer-fine:min-h-10"
              >
                <input
                  type="checkbox"
                  value={value}
                  checked={chosen.includes(value)}
                  onChange={() =>
                    set({
                      [field]: (chosen.includes(value)
                        ? chosen.filter((item) => item !== value)
                        : [...chosen, value]
                      ).join("\n"),
                    })
                  }
                />
                {choice}
              </label>
            ))}
          </div>
        </fieldset>
      );
    },
  };

  return (
    <Panel className="w-full p-4 sm:p-5">
      <form
        ref={formRef}
        data-add-form
        aria-labelledby={titleId}
        onSubmit={handleSubmit}
        className="space-y-4"
      >
        <div className="space-y-1">
          <h3 id={titleId} className="text-base font-semibold">
            {label}
          </h3>
          {hint && <p className="max-w-[65ch] text-sm text-muted">{hint}</p>}
        </div>
        {fields(form)}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant="primary" {...submitState}>
            บันทึก
          </Button>
          <Button onClick={() => setDraft(undefined)}>ยกเลิก</Button>
        </div>
      </form>
    </Panel>
  );
}
