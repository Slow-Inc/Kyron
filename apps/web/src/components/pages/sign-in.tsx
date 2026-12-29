import { MAX_DISPLAY_NAME_LENGTH } from "@kyron/contracts";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  loadSignInOptions,
  registerWithEmailLink,
  resendConfirmationEmail,
  type SignInOptions,
  type SignInProvider,
  takeSignInProblem,
} from "../../lib/sign-in";
import {
  DiscordLogoIcon,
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
  discord: DiscordLogoIcon,
};
const ONLY_PASSWORD: SignInOptions = { providers: [], hasPassword: true, canRegister: false };
const MIN_PASSWORD_LENGTH = 8;

/** Registering submits name, email, and password, then waits for the email confirmation link. */
type Step = "signIn" | "register" | "confirmSent";
const STEPS: Record<Step, { title: string; submit: string; busy: string }> = {
  signIn: { title: "เข้าสู่ระบบ", submit: "เข้าสู่ระบบ", busy: "กำลังเข้าสู่ระบบ" },
  register: { title: "สมัครบัญชี", submit: "สมัครบัญชี", busy: "กำลังสมัครบัญชี" },
  confirmSent: { title: "ยืนยันอีเมลของคุณ", submit: "ไปหน้าเข้าสู่ระบบ", busy: "กำลังส่งอีเมล" },
};

/** Signing in, and registering where Supabase allows it. */
export function SignIn({
  workspace,
  hasSampleAccounts,
  installerUrl,
}: PageProps & { hasSampleAccounts: boolean; installerUrl: string | null }) {
  const { supabase, drafts, setDraft, signIn, signInWith, isExpired } = workspace;
  // Undefined while Supabase is asked, and null when it did not answer.
  const [loaded, setLoaded] = useState<SignInOptions | null>();
  const options = loaded ?? ONLY_PASSWORD;
  const [step, setStep] = useState<Step>("signIn");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const shownStepRef = useRef(step);

  useEffect(() => {
    if (!supabase) return;
    let isCurrent = true;
    const problem = takeSignInProblem();
    if (problem) setError(problem);
    void loadSignInOptions(supabase).then((answer) => {
      if (isCurrent) setLoaded(answer);
    });
    return () => {
      isCurrent = false;
    };
  }, [supabase]);

  // The next step replaces the fields, so the keyboard has to follow. Not when the page opens.
  useEffect(() => {
    if (shownStepRef.current === step) return;
    shownStepRef.current = step;
    formRef.current?.querySelector<HTMLInputElement>("input:not([hidden])")?.focus();
  }, [step]);

  if (!supabase && !hasSampleAccounts) {
    return (
      <Notice tone="warning" title="เว็บนี้ยังไม่ได้ตั้งค่าการเข้าสู่ระบบ">
        กรุณาแจ้งผู้ดูแลเซิร์ฟเวอร์ให้ตั้งค่า SUPABASE_URL และ SUPABASE_PUBLISHABLE_KEY
      </Notice>
    );
  }

  const email = drafts.email.trim();
  const isRegistering = step !== "signIn";

  const showStep = (next: Step) => {
    setStep(next);
    setError(null);
    setNotice(null);
    setPassword("");
  };

  /** Does what the button of this step says. Returns the problem, or null. */
  const takeStep = async (): Promise<string | null> => {
    if (step === "signIn") return signIn(password);
    if (step === "confirmSent") {
      showStep("signIn");
      return null;
    }
    if (!supabase) return null;
    const problem = await registerWithEmailLink(supabase, {
      email,
      name: name.trim(),
      password,
    });
    if (!problem) showStep("confirmSent");
    return problem;
  };

  const run = async (action: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let problem: string | null = null;
    try {
      problem = await action();
    } catch {
      problem = "เกิดข้อผิดพลาดที่ไม่คาดคิด กรุณาลองใหม่";
    } finally {
      setBusy(false);
    }
    setError(problem);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void run(takeStep);
  };

  const handleSendAgain = async () => {
    await run(async () => {
      const problem = supabase && (await resendConfirmationEmail(supabase, email));
      if (problem) return problem;
      setNotice({
        title: "ส่งอีเมลยืนยันใหม่แล้ว",
        text: "กรุณาตรวจสอบกล่องจดหมายและจดหมายขยะแล้วกดลิงก์ยืนยันล่าสุด",
      });
      return null;
    });
  };

  const handleProvider = (provider: SignInProvider) =>
    run(async () => {
      const problem = await signInWith(provider);
      if (problem) return problem;
      // In the Windows app this page stays, and the page of the provider opens in the browser.
      setNotice({
        title: `กำลังเปิดหน้าของ ${provider.label}`,
        text: "ถ้าใช้แอป Windows ให้ทำต่อในเบราว์เซอร์ที่เปิดขึ้นภายใน 5 นาที เสร็จแล้วแอปจะเข้าสู่ระบบให้เอง ถ้าไม่มีหน้าใดเปิดให้กดอีกครั้ง",
      });
      return null;
    });

  const labels = STEPS[step];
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
          {supabase ? labels.title : "เข้าสู่ระบบตัวอย่าง"}
        </h2>
        {isExpired && !error && !notice && !isRegistering && (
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
          <form ref={formRef} onSubmit={handleSubmit} className="space-y-4">
            {step === "register" && (
              <Field id="login-name" label="ชื่อที่ใช้แสดง">
                <input
                  id="login-name"
                  autoComplete="name"
                  required
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className={fieldClass}
                />
              </Field>
            )}
            {(step === "signIn" || step === "register") && (
              <Field id="login-email" label="อีเมล">
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={drafts.email}
                  onChange={(event) => setDraft({ email: event.target.value })}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={
                    describedBy ?? (!supabase || step === "register" ? "login-hint" : undefined)
                  }
                  className={fieldClass}
                />
                {!supabase && !error && (
                  <p id="login-hint" className="text-sm text-muted">
                    บัญชีตัวอย่างคือ lead@example.com และ dev@example.com
                  </p>
                )}
                {step === "register" && (
                  <p id="login-hint" className="text-sm text-muted">
                    หลังสมัคร ระบบจะส่งลิงก์ยืนยันไปที่อีเมลนี้ กรุณากดลิงก์ในอีเมลก่อนเข้าสู่ระบบ
                  </p>
                )}
              </Field>
            )}
            {supabase && (step === "signIn" || step === "register") && (
              <Field id="login-password" label="รหัสผ่าน">
                <input
                  id="login-password"
                  type="password"
                  autoComplete={step === "register" ? "new-password" : "current-password"}
                  required
                  minLength={step === "register" ? MIN_PASSWORD_LENGTH : undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={
                    describedBy ?? (step === "register" ? "password-hint" : undefined)
                  }
                  className={fieldClass}
                />
                {step === "register" && (
                  <p id="password-hint" className="text-sm text-muted">
                    อย่างน้อย {MIN_PASSWORD_LENGTH} ตัวอักษร และไม่ซ้ำกับที่ใช้ในเว็บอื่น
                  </p>
                )}
              </Field>
            )}
            {step === "confirmSent" && (
              <p id="confirm-hint" className="text-sm text-muted [overflow-wrap:anywhere]">
                ส่งลิงก์ยืนยันไปที่ {email} แล้ว กรุณาเปิดอีเมลและกดลิงก์ยืนยัน (ตรวจในจดหมายขยะด้วยถ้าไม่เห็น)
                เมื่อยืนยันแล้วสามารถเข้าสู่ระบบด้วยอีเมลและรหัสผ่านได้ทันที
              </p>
            )}
            {errorText}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" variant="primary" busy={busy} className="w-full sm:w-auto">
                {busy ? labels.busy : labels.submit}
              </Button>
              {step === "confirmSent" && (
                <>
                  <Button disabled={busy} onClick={() => void handleSendAgain()}>
                    ส่งอีเมลยืนยันอีกครั้ง
                  </Button>
                  <Button variant="quiet" disabled={busy} onClick={() => showStep("register")}>
                    เปลี่ยนอีเมล
                  </Button>
                </>
              )}
            </div>
          </form>
        )}
        {!hasForm && errorText}
        {supabase && loaded === undefined && (
          <p role="status" className="text-sm text-muted">
            กำลังตรวจสอบวิธีเข้าสู่ระบบ...
          </p>
        )}
        {loaded === null && (
          <Notice
            tone="warning"
            title="ตรวจวิธีเข้าสู่ระบบอื่นไม่สำเร็จ"
            action={
              <Button
                onClick={() => {
                  if (!supabase) return;
                  setLoaded(undefined);
                  void loadSignInOptions(supabase).then(setLoaded);
                }}
              >
                ลองใหม่
              </Button>
            }
          >
            ตอนนี้เข้าได้ด้วยอีเมลและรหัสผ่านเท่านั้น
          </Notice>
        )}
        {options.providers.length > 0 && (step === "signIn" || step === "register") && (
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
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => showStep(isRegistering ? "signIn" : "register")}
            >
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
