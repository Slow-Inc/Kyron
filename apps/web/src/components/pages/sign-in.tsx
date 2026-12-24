import { type FormEvent, useState } from "react";
import { DownloadSimpleIcon } from "../icons";
import { Button, buttonClass, Field, fieldClass, Panel } from "../ui";
import type { PageProps } from "../use-workspace";

export function SignIn({ workspace, installerUrl }: PageProps & { installerUrl: string | null }) {
  const { drafts, setDraft, signIn } = workspace;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setError(await signIn());
    setBusy(false);
  };

  return (
    <Panel className={`grid gap-6 p-4 sm:p-6 ${installerUrl ? "md:grid-cols-2" : "max-w-xl"}`}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <h2 className="text-lg font-semibold">เข้าสู่ระบบตัวอย่าง</h2>
        <Field id="login-email" label="อีเมล">
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={drafts.email}
            onChange={(event) => setDraft({ email: event.target.value })}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : "login-hint"}
            className={fieldClass}
          />
          {error ? (
            <p id="login-error" role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          ) : (
            <p id="login-hint" className="text-sm text-muted">
              บัญชีตัวอย่างคือ lead@example.com และ dev@example.com
            </p>
          )}
        </Field>
        <Button type="submit" variant="primary" busy={busy} className="w-full sm:w-auto">
          {busy ? "กำลังเข้าสู่ระบบ" : "เข้าสู่ระบบ"}
        </Button>
      </form>
      {installerUrl && (
        <section
          aria-label="แอปสำหรับ Windows"
          className="space-y-4 border-t border-line pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-6"
        >
          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold">แอปสำหรับ Windows</h2>
            <p className="text-sm text-muted">
              ใช้บนเว็บนี้ได้เลย หรือติดตั้งแอปซึ่งใช้ข้อมูลชุดเดียวกัน เปิดแอปครั้งแรกให้ใส่ที่อยู่เว็บนี้
            </p>
          </div>
          <a
            href={installerUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonClass("secondary")}
          >
            <DownloadSimpleIcon aria-hidden className="size-5 shrink-0" />
            ดาวน์โหลดสำหรับ Windows
          </a>
        </section>
      )}
    </Panel>
  );
}
