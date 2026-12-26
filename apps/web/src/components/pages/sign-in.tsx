import { type FormEvent, useState } from "react";
import { DownloadSimpleIcon } from "../icons";
import { Button, buttonClass, Field, fieldClass, Notice, Panel } from "../ui";
import type { PageProps } from "../use-workspace";

export function SignIn({
  workspace,
  hasSampleAccounts,
  installerUrl,
}: PageProps & { hasSampleAccounts: boolean; installerUrl: string | null }) {
  const { drafts, setDraft, signIn, needsPassword, isExpired } = workspace;
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setError(await signIn(password));
    setBusy(false);
  };

  if (!needsPassword && !hasSampleAccounts) {
    return (
      <Notice tone="warning" title="เว็บนี้ยังไม่ได้ตั้งค่าการเข้าสู่ระบบ">
        กรุณาแจ้งผู้ดูแลเซิร์ฟเวอร์ให้ตั้งค่า SUPABASE_URL และ SUPABASE_PUBLISHABLE_KEY
      </Notice>
    );
  }

  return (
    <Panel className={`grid gap-6 p-4 sm:p-6 ${installerUrl ? "md:grid-cols-2" : "max-w-xl"}`}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <h2 className="text-lg font-semibold">{needsPassword ? "เข้าสู่ระบบ" : "เข้าสู่ระบบตัวอย่าง"}</h2>
        {isExpired && !error && (
          <Notice tone="danger" title="เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่">
            ข้อความในฟอร์มที่กรอกค้างไว้จะกลับมาเมื่อเข้าสู่ระบบด้วยบัญชีเดิม
          </Notice>
        )}
        <Field id="login-email" label="อีเมล">
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={drafts.email}
            onChange={(event) => setDraft({ email: event.target.value })}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : needsPassword ? undefined : "login-hint"}
            className={fieldClass}
          />
          {!needsPassword && !error && (
            <p id="login-hint" className="text-sm text-muted">
              บัญชีตัวอย่างคือ lead@example.com และ dev@example.com
            </p>
          )}
        </Field>
        {needsPassword && (
          <Field id="login-password" label="รหัสผ่าน">
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "login-error" : undefined}
              className={fieldClass}
            />
          </Field>
        )}
        {error && (
          <p id="login-error" role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}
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
