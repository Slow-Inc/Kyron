"use client";

import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";
import {
  CheckCircleIcon,
  CircleNotchIcon,
  type Icon,
  InfoIcon,
  WarningCircleIcon,
  WarningIcon,
  XIcon,
} from "./icons";

export type Tone = "neutral" | "action" | "assistant" | "success" | "warning" | "danger";

/** A status always has a word and an icon, so it does not depend on colour. */
export interface StatusMeta {
  label: string;
  tone: Tone;
  icon?: Icon;
}

const SOFT: Record<Tone, string> = {
  neutral: "bg-sunken text-text",
  action: "bg-action-soft text-action-text",
  assistant: "bg-assistant-soft text-assistant-text",
  success: "bg-success-soft text-success-text",
  warning: "bg-warning-soft text-warning-text",
  danger: "bg-danger-soft text-danger-text",
};

const TONE_ICON: Record<Tone, Icon> = {
  neutral: InfoIcon,
  action: InfoIcon,
  assistant: InfoIcon,
  success: CheckCircleIcon,
  warning: WarningIcon,
  danger: WarningCircleIcon,
};

/** Falls back to the raw value, so a status the web does not know yet still shows. */
export function StatusBadge({ meta, value = "" }: { meta?: StatusMeta; value?: string }) {
  const { label, tone, icon }: StatusMeta = meta ?? { label: value, tone: "neutral" };
  const BadgeIcon = icon ?? TONE_ICON[tone];
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${SOFT[tone]}`}
    >
      <BadgeIcon aria-hidden className="size-4 shrink-0" />
      {label}
    </span>
  );
}

/** For codes such as a PR kind or a revision, which are not a status. */
export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 font-mono text-xs ${SOFT[tone]}`}>
      {children}
    </span>
  );
}

export const fieldClass =
  "min-h-11 w-full min-w-0 rounded-control border border-control bg-surface px-3 py-2 text-base text-text transition-colors placeholder:text-muted hover:border-text pointer-fine:min-h-10 pointer-fine:text-sm";
export const linkClass =
  "rounded text-action-text underline decoration-control underline-offset-4 hover:decoration-current";
/** A link or button that opens a source. Tall enough to tap when several are in a list. */
export const sourceClass = `inline-flex min-h-11 items-center gap-1.5 text-left pointer-fine:min-h-7 ${linkClass}`;

const VARIANT = {
  primary: "bg-action text-on-fill hover:bg-action-hover active:bg-action",
  secondary: "border border-control bg-surface text-text hover:bg-sunken active:bg-line",
  danger: "bg-danger text-on-fill hover:bg-danger-hover active:bg-danger",
  dangerQuiet:
    "border border-control bg-surface text-danger-text hover:border-danger hover:bg-danger-soft active:bg-danger-soft",
  quiet: "text-action-text hover:bg-action-soft active:bg-action-soft",
} as const;

export const buttonClass = (variant: keyof typeof VARIANT) =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 py-1.5 text-sm font-medium transition-colors pointer-fine:min-h-10 disabled:border disabled:border-line disabled:bg-sunken disabled:text-muted ${VARIANT[variant]}`;

/** Turns itself off while busy, so it cannot be pressed twice. */
export function Button({
  variant = "secondary",
  busy = false,
  disabled = false,
  className = "",
  children,
  ...props
}: ComponentProps<"button"> & { variant?: keyof typeof VARIANT; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || busy}
      className={`${buttonClass(variant)} ${className}`}
    >
      {busy && <CircleNotchIcon aria-hidden className="size-4 shrink-0 animate-spin" />}
      {children}
    </button>
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-card border border-line bg-surface ${className}`}>{children}</div>
  );
}

export function PanelList({ children }: { children: ReactNode }) {
  return (
    <Panel>
      <ul className="divide-y divide-line">{children}</ul>
    </Panel>
  );
}

/** A visible label above its control. The control needs the same id. */
export function Field({
  id,
  label,
  className = "",
  children,
}: {
  id: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <label htmlFor={id} className="block text-sm font-medium text-text">
        {label}
      </label>
      {children}
    </div>
  );
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="space-y-1">
      <h2 className="text-lg font-semibold lg:text-xl">{children}</h2>
      {hint && <p className="max-w-[65ch] text-sm text-muted">{hint}</p>}
    </div>
  );
}

export function Notice({
  tone,
  title,
  children,
  action,
}: {
  tone: Tone;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const NoticeIcon = TONE_ICON[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card p-4 text-sm ${SOFT[tone]}`}
    >
      <div className="flex min-w-0 flex-1 basis-60 gap-3">
        <NoticeIcon aria-hidden className="mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 [overflow-wrap:anywhere]">
          {title && <p className="font-semibold">{title}</p>}
          {children}
        </div>
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-control px-4 py-8 text-center text-sm">
      <p className="font-medium">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-[50ch] text-muted">{children}</p>}
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div aria-busy="true" className="space-y-4">
      <p role="status" className="text-sm text-muted">
        {label}
      </p>
      <Panel className="divide-y divide-line">
        {["w-2/5", "w-3/5", "w-1/2"].map((width) => (
          <div key={width} className="animate-pulse space-y-3 p-4">
            <div className={`h-4 rounded bg-line ${width}`} />
            <div className="h-3 w-4/5 rounded bg-sunken" />
          </div>
        ))}
      </Panel>
    </div>
  );
}

/** The number is always written next to the bar, so the bar itself is decoration. */
export function ProgressBar({ percent }: { percent: number | null }) {
  return (
    <div aria-hidden className="h-2 overflow-hidden rounded-full bg-line">
      <div className="h-full rounded-full bg-action" style={{ width: `${percent ?? 0}%` }} />
    </div>
  );
}

// The rest of the product writes Christian Era years, so the default Thai calendar would clash.
const DATE_TIME = new Intl.DateTimeFormat("th-TH-u-ca-gregory", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

/** Uses the reader's time zone, so render it only after sign-in and never on the server. */
export function Time({ value }: { value: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return (
    <time dateTime={value} className="tabular-nums">
      {DATE_TIME.format(date)}
    </time>
  );
}

export interface ToastMessage {
  tone: "success" | "danger";
  text: string;
}

const TOAST_MS = 5000;

/** Success leaves on its own. A failure stays until the reader closes it. */
export function Toast({ message, onClose }: { message: ToastMessage | null; onClose: () => void }) {
  useEffect(() => {
    if (message?.tone !== "success") return;
    const timer = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(timer);
  }, [message, onClose]);

  const ToastIcon = TONE_ICON[message?.tone ?? "success"];
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--bottom-bar)+2rem)] z-30 flex justify-center lg:right-8 lg:left-auto"
    >
      {message && (
        <div
          role={message.tone === "danger" ? "alert" : undefined}
          className={`enter-up pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-card py-1 pr-1 pl-4 text-sm shadow-float ${SOFT[message.tone]}`}
        >
          <ToastIcon aria-hidden className="mt-3 size-5 shrink-0" />
          <p className="min-w-0 flex-1 py-2.5 [overflow-wrap:anywhere]">{message.text}</p>
          <button
            type="button"
            aria-label="ปิดข้อความ"
            onClick={onClose}
            className="grid size-11 shrink-0 place-items-center rounded-control"
          >
            <XIcon aria-hidden className="size-5" />
          </button>
        </div>
      )}
    </div>
  );
}

export interface ConfirmRequest {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
}

export function ConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmRequest | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (request) ref.current?.showModal();
    else ref.current?.close();
  }, [request]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="confirm-title"
      aria-describedby="confirm-body"
      className="enter-up m-auto w-[min(28rem,calc(100vw-2rem))] rounded-dialog bg-surface p-6 text-text shadow-float"
    >
      {request && (
        <>
          <h2 id="confirm-title" className="text-lg font-semibold">
            {request.title}
          </h2>
          <p id="confirm-body" className="mt-2 text-sm text-muted">
            {request.body}
          </p>
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <Button onClick={() => ref.current?.close()}>ยกเลิก</Button>
            <Button
              variant="danger"
              onClick={() => {
                ref.current?.close();
                request.onConfirm();
              }}
            >
              {request.confirmLabel}
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
