import { SUPABASE_CALLBACK_PATH } from "@kyron/config/secure-url";
import { SIGN_IN_PROVIDER_IDS, type SignInProviderId } from "@kyron/contracts";
import { readSession, type Session, takeSignInAttempt, tryKeepSignInAttempt } from "./session";

export interface SupabaseSettings {
  url: string;
  publishableKey: string;
}

export interface SignInProvider {
  id: SignInProviderId;
  label: string;
}

const LABELS: Record<SignInProviderId, string> = {
  google: "Google",
  azure: "Microsoft",
  github: "GitHub",
  discord: "Discord",
};
export const SIGN_IN_PROVIDERS: SignInProvider[] = SIGN_IN_PROVIDER_IDS.map((id) => ({
  id,
  label: LABELS[id],
}));

/** What is turned on in the settings of Supabase Authentication. */
export interface SignInOptions {
  providers: SignInProvider[];
  hasPassword: boolean;
  canRegister: boolean;
}

const SIGN_IN_OPTIONS_TIMEOUT_MS = 5_000;

const SAMPLE_ACCOUNT_FAILED = "ไม่พบบัญชีผู้ใช้ตัวอย่างนี้ (ลอง lead@example.com หรือ dev@example.com)";
const API_UNREACHABLE = "เชื่อมต่อ KYRON API ไม่สำเร็จ กรุณาลองใหม่";
const SUPABASE_UNREACHABLE = "เชื่อมต่อระบบเข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";
const NOT_STARTED_HERE =
  "การเข้าสู่ระบบนี้ไม่ได้เริ่มจากแท็บนี้ หรือถูกใช้ไปแล้ว — หากคุณเพิ่งกดลิงก์ยืนยันอีเมล อีเมลได้รับการยืนยันแล้ว กรุณากลับไปเข้าสู่ระบบด้วยอีเมลและรหัสผ่าน";
const TOO_LATE = "การเข้าสู่ระบบนี้หมดเวลาแล้ว กรุณาเริ่มใหม่";
const PROOF_ENDED = "หมดเวลาตั้งรหัสผ่านแล้ว กรุณาขอรหัสใหม่";
const FAILED = "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";

/** By Supabase's own names of its errors. */
const PROBLEMS: Record<string, string> = {
  invalid_credentials: "อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  email_not_confirmed: "ยังไม่ได้ยืนยันอีเมลนี้ กรุณาเปิดอีเมลและกดลิงก์ยืนยัน หรือสมัครอีกครั้งเพื่อส่งอีเมลยืนยันใหม่",
  email_exists: "มีบัญชีที่ใช้อีเมลนี้อยู่แล้ว กรุณาเข้าสู่ระบบด้วยวิธีที่เคยใช้",
  user_already_exists: "มีบัญชีที่ใช้อีเมลนี้อยู่แล้ว กรุณาเข้าสู่ระบบด้วยวิธีที่เคยใช้",
  signup_disabled: "ระบบนี้ปิดรับสมัคร กรุณาติดต่อผู้ดูแลโครงการ",
  otp_expired: "รหัสไม่ถูกต้องหรือหมดอายุแล้ว กรุณาใช้รหัสจากอีเมลล่าสุด หรือขอรหัสใหม่",
  session_expired: PROOF_ENDED,
  session_not_found: PROOF_ENDED,
  bad_jwt: PROOF_ENDED,
  weak_password: "รหัสผ่านนี้เดาง่ายหรือสั้นเกินไป กรุณาตั้งใหม่ให้ยาวขึ้น",
  email_address_invalid: "ใช้อีเมลนี้สมัครไม่ได้ กรุณาตรวจตัวสะกดหรือใช้อีเมลอื่น",
  email_address_not_authorized: "ระบบส่งอีเมลไปที่อยู่นี้ไม่ได้ กรุณาติดต่อผู้ดูแล",
  over_email_send_rate_limit: "ระบบส่งอีเมลบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  over_request_rate_limit: "ลองบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  provider_email_needs_verification:
    "บัญชีที่เลือกยังไม่ได้ยืนยันอีเมลกับผู้ให้บริการนั้น กรุณายืนยันที่นั่นก่อน หรือสมัครด้วยอีเมล",
  flow_state_not_found: TOO_LATE,
  flow_state_expired: TOO_LATE,
  flow_state_already_used: TOO_LATE,
  bad_oauth_state: TOO_LATE,
  bad_code_verifier: NOT_STARTED_HERE,
};

/** The code comes from outside, so it can also be the name of something that every object has. */
const findProblem = (errorCode: string | null) =>
  errorCode && Object.hasOwn(PROBLEMS, errorCode) ? PROBLEMS[errorCode] : undefined;

const send = (method: "POST" | "PUT", url: URL, headers: Record<string, string>, body: unknown) =>
  fetch(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    cache: "no-store",
  });

interface SupabaseAnswer {
  accessToken?: string;
  /** Set when Supabase refused or did not answer. */
  problem?: string;
  errorCode?: string;
}

async function askSupabase(
  supabase: SupabaseSettings,
  method: "POST" | "PUT",
  path: string,
  body: unknown,
  { refused, accessToken }: { refused: string; accessToken?: string },
): Promise<SupabaseAnswer> {
  try {
    const headers = {
      apikey: supabase.publishableKey,
      ...(accessToken && { authorization: `Bearer ${accessToken}` }),
    };
    const res = await send(method, new URL(path, supabase.url), headers, body);
    const reply = (await res.json().catch(() => null)) as {
      access_token?: string;
      error_code?: unknown;
    } | null;
    if (res.ok) return { accessToken: reply?.access_token };
    const errorCode = String(reply?.error_code);
    const byStatus =
      res.status === 429
        ? "ลองเข้าสู่ระบบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่"
        : res.status >= 500
          ? "ระบบเข้าสู่ระบบขัดข้อง กรุณาลองใหม่"
          : refused;
    return { errorCode, problem: findProblem(errorCode) ?? byStatus };
  } catch {
    return { problem: SUPABASE_UNREACHABLE };
  }
}

async function readSessionReply(res: Response): Promise<Session> {
  const { token, user } = (await res.json()) as {
    token: string;
    user: { id: string; displayName: string; email: string };
  };
  return { token, userId: user.id, userLabel: `${user.displayName} (${user.email})` };
}

/** Signs in to a sample account by its email. The API allows it in development only. */
export async function signInToSample(apiBaseUrl: string, email: string): Promise<Session | string> {
  try {
    const res = await send("POST", new URL("/api/v1/auth/session", apiBaseUrl), {}, { email });
    return res.ok ? await readSessionReply(res) : SAMPLE_ACCOUNT_FAILED;
  } catch {
    return API_UNREACHABLE;
  }
}

/** Trades a Supabase token for a KYRON session. */
async function openKyronSession(
  apiBaseUrl: string,
  accessToken: string,
): Promise<Session | string> {
  try {
    const url = new URL("/api/v1/auth/supabase/session", apiBaseUrl);
    const res = await send("POST", url, { authorization: `Bearer ${accessToken}` }, {});
    if (res.ok) return await readSessionReply(res);
    return res.status === 401
      ? "KYRON ไม่รับการเข้าสู่ระบบนี้ อีเมลอาจยังไม่ได้ยืนยัน กรุณาลองใหม่หรือติดต่อผู้ดูแล"
      : FAILED;
  } catch {
    return API_UNREACHABLE;
  }
}

/** Trades one proof for a Supabase token, and that token for a KYRON session. */
async function openSession(
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  grantType: "password" | "pkce",
  proof: Record<string, string>,
  refused: string,
): Promise<Session | string> {
  const path = `/auth/v1/token?grant_type=${grantType}`;
  const { problem, accessToken } = await askSupabase(supabase, "POST", path, proof, { refused });
  if (problem) return problem;
  return accessToken ? openKyronSession(apiBaseUrl, accessToken) : FAILED;
}

/** Supabase checks the password. KYRON only receives the proof, and never the password. */
export const signInWithPassword = (
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  email: string,
  password: string,
) => openSession(apiBaseUrl, supabase, "password", { email, password }, "อีเมลหรือรหัสผ่านไม่ถูกต้อง");

/** Null when Supabase does not answer in time. People can then still try a password. */
export async function loadSignInOptions(
  supabase: SupabaseSettings,
  timeoutMs = SIGN_IN_OPTIONS_TIMEOUT_MS,
): Promise<SignInOptions | null> {
  try {
    const res = await fetch(new URL("/auth/v1/settings", supabase.url), {
      headers: { apikey: supabase.publishableKey },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const settings = (await res.json()) as {
      external?: Record<string, unknown>;
      disable_signup?: unknown;
      mailer_autoconfirm?: unknown;
    };
    const isOn = (name: string) => settings.external?.[name] === true;
    return {
      providers: SIGN_IN_PROVIDERS.filter(({ id }) => isOn(id)),
      hasPassword: isOn("email"),
      // KYRON trusts a confirmed email, so nobody registers when Supabase skips that step.
      canRegister:
        isOn("email") && settings.disable_signup === false && settings.mailer_autoconfirm === false,
    };
  } catch {
    return null;
  }
}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/**
 * The secret that stays in this tab, and what Supabase gets to recognize it later (PKCE). An
 * answer is worth nothing without the secret, so nobody can sign this tab in to their account.
 */
async function createProof(): Promise<{ verifier: string; challenge: Record<string, string> }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  // Browsers hash only on HTTPS and on this computer. A test server in a private network has
  // neither, and there Supabase gets the secret itself, as Supabase's own library does it.
  if (!crypto.subtle) {
    return { verifier, challenge: { code_challenge: verifier, code_challenge_method: "plain" } };
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return {
    verifier,
    challenge: {
      code_challenge: base64Url(new Uint8Array(digest)),
      code_challenge_method: "s256",
    },
  };
}

/** Leaves for the page of the provider. Returns the problem when that is not possible. */
export async function startProviderSignIn(
  supabase: SupabaseSettings,
  provider: SignInProvider,
): Promise<string | null> {
  const { verifier, challenge } = await createProof();
  if (!tryKeepSignInAttempt({ verifier, returnTo: `/${window.location.search}` })) {
    return "เบราว์เซอร์นี้ไม่ให้เว็บเก็บข้อมูลชั่วคราว กรุณาอนุญาต หรือใช้อีเมลและรหัสผ่าน";
  }
  const url = new URL("/auth/v1/authorize", supabase.url);
  url.search = new URLSearchParams({
    provider: provider.id,
    redirect_to: new URL(SUPABASE_CALLBACK_PATH, window.location.origin).href,
    ...challenge,
    // Microsoft leaves the email out unless it is asked for.
    ...(provider.id === "azure" && { scopes: "email" }),
    // People who signed out may want another account next.
    prompt: "select_account",
  }).toString();
  window.location.assign(url);
  return null;
}

/** The answer in the address, which Supabase writes in either part of it. */
function readAnswer(address: URL): { code: string | null; problem: string | null } {
  const query = address.searchParams;
  const hash = new URLSearchParams(address.hash.slice(1));
  const read = (name: string) => query.get(name) ?? hash.get(name);
  const error = read("error");
  const errorCode = read("error_code");
  if (!error && !errorCode) return { code: query.get("code"), problem: null };
  const isCancelled = error === "access_denied" && !errorCode;
  return {
    code: null,
    problem:
      findProblem(errorCode) ?? (isCancelled ? "คุณยกเลิก หรือไม่ได้อนุญาตที่หน้าของผู้ให้บริการ" : FAILED),
  };
}

/**
 * Finishes what startProviderSignIn began in this tab. The session is null when an answer comes
 * after the person has signed in another way, because the page must then stay as it is.
 */
export async function finishProviderSignIn(
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  address: URL,
): Promise<{ session: Session | null; returnTo: string } | string> {
  const attempt = takeSignInAttempt();
  if (!attempt && readSession()) return { session: null, returnTo: "/" };
  const { code, problem } = readAnswer(address);
  if (problem) return problem;
  if (!code || !attempt) return NOT_STARTED_HERE;
  const session = await openSession(
    apiBaseUrl,
    supabase,
    "pkce",
    { auth_code: code, code_verifier: attempt.verifier },
    NOT_STARTED_HERE,
  );
  return typeof session === "string" ? session : { session, returnTo: attempt.returnTo };
}

/**
 * Registers an account with email + password and asks Supabase to send a confirmation link.
 * Uses PKCE when sessionStorage is available so clicking the link in the same tab signs in
 * automatically; clicking in another tab still confirms the email for password sign-in.
 */
export async function registerWithEmailLink(
  supabase: SupabaseSettings,
  { email, name, password }: { email: string; name: string; password: string },
): Promise<string | null> {
  const { verifier, challenge } = await createProof();
  const kept = tryKeepSignInAttempt({ verifier, returnTo: `/${window.location.search}` });
  const redirectTo = new URL(SUPABASE_CALLBACK_PATH, window.location.origin).href;
  const path = `/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`;
  const body = {
    email,
    password,
    data: { full_name: name },
    ...(kept ? challenge : {}),
  };
  const refused = "สมัครบัญชีไม่สำเร็จ กรุณาตรวจข้อมูลแล้วลองใหม่";
  const answer = await askSupabase(supabase, "POST", path, body, { refused });
  if (answer.problem && kept) takeSignInAttempt();
  return answer.problem ?? null;
}

/** Asks Supabase to resend the signup confirmation link to an unconfirmed email. */
export async function resendConfirmationEmail(
  supabase: SupabaseSettings,
  email: string,
): Promise<string | null> {
  const redirectTo = new URL(SUPABASE_CALLBACK_PATH, window.location.origin).href;
  const path = `/auth/v1/resend?redirect_to=${encodeURIComponent(redirectTo)}`;
  const body = { type: "signup", email };
  const refused = "ส่งอีเมลยืนยันไม่สำเร็จ กรุณาลองใหม่";
  return (await askSupabase(supabase, "POST", path, body, { refused })).problem ?? null;
}

/**
 * Sends a code to an email, for a new account or for one that exists. Returns the problem, or null.
 * Supabase does not say whether the email had an account. It gets nothing but the email, because
 * anybody can type that: a password has to wait until the person has read the code.
 */
export async function sendEmailCode(
  supabase: SupabaseSettings,
  email: string,
): Promise<string | null> {
  const body = { email, create_user: true };
  const refused = "ส่งรหัสไม่สำเร็จ กรุณาตรวจอีเมลแล้วลองใหม่";
  return (await askSupabase(supabase, "POST", "/auth/v1/otp", body, { refused })).problem ?? null;
}

/** A Supabase token of the person who read the code. It stays in the memory of the page. */
export interface EmailProof {
  accessToken: string;
}

export async function checkEmailCode(
  supabase: SupabaseSettings,
  email: string,
  code: string,
): Promise<EmailProof | string> {
  const body = { type: "email", email, token: code.replace(/\s/g, "") };
  const refused = "ตรวจรหัสไม่สำเร็จ กรุณาลองใหม่";
  const answer = await askSupabase(supabase, "POST", "/auth/v1/verify", body, { refused });
  return answer.accessToken ? { accessToken: answer.accessToken } : (answer.problem ?? refused);
}

/** Sets the name and the password of the account whose email was proven, and signs in to it. */
export async function finishRegistration(
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  { accessToken }: EmailProof,
  { name, password }: { name: string; password: string },
): Promise<Session | string> {
  const { problem, errorCode } = await askSupabase(
    supabase,
    "PUT",
    "/auth/v1/user",
    { password, data: { full_name: name } },
    { refused: "ตั้งรหัสผ่านไม่สำเร็จ กรุณาลองใหม่", accessToken },
  );
  // The account has this password already, for example when KYRON did not answer the first time.
  // Supabase refuses the whole PUT on same_password, so save the display name on its own.
  if (problem && errorCode === "same_password") {
    if (name.trim()) {
      const nameUpdate = await askSupabase(
        supabase,
        "PUT",
        "/auth/v1/user",
        { data: { full_name: name } },
        { refused: "บันทึกชื่อไม่สำเร็จ กรุณาลองใหม่", accessToken },
      );
      if (nameUpdate.problem) return nameUpdate.problem;
    }
  } else if (problem) {
    return problem;
  }
  return openKyronSession(apiBaseUrl, accessToken);
}

/**
 * Takes the problem of a sign-in out of the address of the start page. Supabase sends people there
 * when it no longer knows where their attempt began, which happens when it took too long.
 */
export function takeSignInProblem(): string | null {
  const address = new URL(window.location.href);
  const { problem } = readAnswer(address);
  if (!problem) return null;
  for (const name of ["error", "error_code", "error_description"]) {
    address.searchParams.delete(name);
  }
  window.history.replaceState(null, "", `${address.pathname}${address.search}`);
  return problem;
}
