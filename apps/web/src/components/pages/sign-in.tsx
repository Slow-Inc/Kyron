import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  loadSignInOptions,
  type SignInOptions,
  type SignInProvider,
  takeSignInProblem,
} from "../../lib/sign-in";
import {
  DownloadSimpleIcon,
  GithubLogoIcon,
  GoogleLogoIcon,
  type Icon,
  WindowsLogoIcon,
} from "../icons";
import { Button, buttonClass, Field, fieldClass, Notice, Panel } from "../ui";
import type { PageProps } from "../use-workspace";

const PROVIDER_ICONS: Record<SignInProvider["id"], Icon> = {
  google: GoogleLogoIcon,
  azure: WindowsLogoIcon,
  github: GithubLogoIcon,
};
const ONLY_PASSWORD: SignInOptions = { providers: [], hasPassword: true, canRegister: false };
const MIN_PASSWORD_LENGTH = 8;

/** Signing in, and registering where Supabase allows it. */
export function SignIn({
  workspace,
  hasSampleAccounts,
  installerUrl,
}: PageProps & { hasSampleAccounts: boolean; installerUrl: string | null }) {
  const { supabase, drafts, setDraft, signIn, signInWith, signUp, isExpired } = workspace;
  const [options, setOptions] = useState(ONLY_PASSWORD);
  const [isRegistering, setIsRegistering] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!supabase) return;
    let isCurrent = true;
    const problem = takeSignInProblem();
    if (problem) setError(problem);
    void loadSignInOptions(supabase).then((loaded) => {
      if (isCurrent && loaded) setOptions(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, [supabase]);

  if (!supabase && !hasSampleAccounts) {
    return (
      <Notice tone="warning" title="เว็บนี้ยังไม่ได้ตั้งค่าการเข้าสู่ระบบ">
        กรุณาแจ้งผู้ดูแลเซิร์ฟเวอร์ให้ตั้งค่า SUPABASE_URL และ SUPABASE_PUBLISHABLE_KEY
      </Notice>
    );
  }

  const showForm = (registering: boolean) => {
    setIsRegistering(registering);
    setError(null);
    setNotice(null);
    setPassword("");
    emailRef.current?.focus();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const problem = await (isRegistering ? signUp(name, password) : signIn(password));
    setBusy(false);
    setError(problem);
    if (!isRegistering || problem) return;
    showForm(false);
    setNotice({
      title: "ตรวจอีเมลเพื่อยืนยันบัญชี",
      text: `ถ้า ${drafts.email.trim()} ยังไม่มีบัญชี ลิงก์ยืนยันกำลังไปถึง เปิดลิงก์แล้วกลับมาเข้าสู่ระบบที่นี่ ถ้าไม่เห็นให้ดูในจดหมายขยะ`,
    });
  };

  const handleProvider = async (provider: SignInProvider) => {
    setError(null);
    setNotice(null);
    const problem = await signInWith(provider);
    setError(problem);
    // In the Windows app this page stays, and the page of the provider opens in the browser.
    if (!problem) {
      setNotice({
        title: `กำลังเปิดหน้าของ ${provider.label}`,
        text: "ถ้าใช้แอป Windows ให้ทำต่อในเบราว์เซอร์ที่เปิดขึ้น เสร็จแล้วแอปจะเข้าสู่ระบบให้เอง ถ้าไม่มีหน้าใดเปิดให้กดอีกครั้ง",
      });
    }
  };

  const submitLabel = isRegistering ? "สมัครบัญชี" : "เข้าสู่ระบบ";
  const hasForm = options.hasPassword || !supabase;
  const errorText = error && (
    <p id="login-error" role="alert" className="text-sm text-danger-text">
      {error}
    </p>
  );
  const describedBy = error ? "login-error" : undefined;

  return (
    <Panel className={`grid gap-6 p-4 sm:p-6 ${installerUrl ? "md:grid-cols-2" : "max-w-xl"}`}>
      <section aria-labelledby="login-title" className="min-w-0 space-y-4">
        <h2 id="login-title" className="text-lg font-semibold">
          {supabase ? submitLabel : "เข้าสู่ระบบตัวอย่าง"}
        </h2>
        {isExpired && !error && !notice && (
          <Notice tone="danger" title="เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่">
            ข้อความในฟอร์มที่กรอกค้างไว้จะกลับมาเมื่อเข้าสู่ระบบด้วยบัญชีเดิม
          </Notice>
        )}
        {notice && (
          <Notice tone="action" title={notice.title}>
            {notice.text}
          </Notice>
        )}
        {hasForm && (
          <form onSubmit={handleSubmit} className="space-y-4">
            {isRegistering && (
              <Field id="login-name" label="ชื่อที่ใช้แสดง">
                <input
                  id="login-name"
                  autoComplete="name"
                  required
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className={fieldClass}
                />
              </Field>
            )}
            <Field id="login-email" label="อีเมล">
              <input
                id="login-email"
                ref={emailRef}
                type="email"
                autoComplete="email"
                required
                value={drafts.email}
                onChange={(event) => setDraft({ email: event.target.value })}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy ?? (supabase ? undefined : "login-hint")}
                className={fieldClass}
              />
              {!supabase && !error && (
                <p id="login-hint" className="text-sm text-muted">
                  บัญชีตัวอย่างคือ lead@example.com และ dev@example.com
                </p>
              )}
            </Field>
            {supabase && (
              <Field id="login-password" label="รหัสผ่าน">
                <input
                  id="login-password"
                  type="password"
                  autoComplete={isRegistering ? "new-password" : "current-password"}
                  required
                  minLength={isRegistering ? MIN_PASSWORD_LENGTH : undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy ?? (isRegistering ? "password-hint" : undefined)}
                  className={fieldClass}
                />
                {isRegistering && (
                  <p id="password-hint" className="text-sm text-muted">
                    อย่างน้อย {MIN_PASSWORD_LENGTH} ตัวอักษร และไม่ซ้ำกับที่ใช้ในเว็บอื่น
                  </p>
                )}
              </Field>
            )}
            {errorText}
            <Button type="submit" variant="primary" busy={busy} className="w-full sm:w-auto">
              {busy ? `กำลัง${submitLabel}` : submitLabel}
            </Button>
          </form>
        )}
        {!hasForm && errorText}
        {options.providers.length > 0 && (
          <div className="space-y-3 border-t border-line pt-4">
            <p className="text-sm text-muted">
              {options.hasPassword ? "หรือใช้บัญชีจากบริการอื่น" : "ใช้บัญชีจากบริการอื่น"}
            </p>
            <div className="flex flex-wrap gap-3">
              {options.providers.map((provider) => {
                const ProviderIcon = PROVIDER_ICONS[provider.id];
                return (
                  <Button
                    key={provider.id}
                    disabled={busy}
                    className="flex-1 basis-32"
                    onClick={() => void handleProvider(provider)}
                  >
                    <ProviderIcon aria-hidden className="size-5 shrink-0" />
                    {provider.label}
                  </Button>
                );
              })}
            </div>
          </div>
        )}
        {options.canRegister && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
            {isRegistering ? "มีบัญชีแล้ว?" : "ยังไม่มีบัญชี?"}
            <Button variant="quiet" disabled={busy} onClick={() => showForm(!isRegistering)}>
              {isRegistering ? "เข้าสู่ระบบ" : "สมัครบัญชี"}
            </Button>
          </p>
        )}
      </section>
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
