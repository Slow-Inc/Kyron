import { type Session, takeSignInAttempt, tryKeepSignInAttempt } from "./session";

export interface SupabaseSettings {
  url: string;
  publishableKey: string;
}

export const SIGN_IN_PROVIDERS = [
  { id: "google", label: "Google" },
  { id: "azure", label: "Microsoft" },
  { id: "github", label: "GitHub" },
] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

/** What is turned on in the settings of Supabase Authentication. */
export interface SignInOptions {
  providers: SignInProvider[];
  hasPassword: boolean;
  canRegister: boolean;
}

/** Supabase sends the reader back to these pages. The Windows app knows the first one as well. */
const ANSWER_PATH = "/oauth/supabase/callback";
const CONFIRMED_PATH = "/oauth/confirmed";

const SAMPLE_ACCOUNT_FAILED = "ไม่พบบัญชีผู้ใช้ตัวอย่างนี้ (ลอง lead@example.com หรือ dev@example.com)";
const API_UNREACHABLE = "เชื่อมต่อ KYRON API ไม่สำเร็จ กรุณาลองใหม่";
const SUPABASE_UNREACHABLE = "เชื่อมต่อระบบเข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";
const NOT_STARTED_HERE = "การเข้าสู่ระบบนี้ไม่ได้เริ่มจากแท็บนี้ หรือถูกใช้ไปแล้ว กรุณากลับไปเริ่มใหม่ที่หน้าเข้าสู่ระบบ";
const TOO_LATE = "การเข้าสู่ระบบนี้หมดเวลาแล้ว กรุณาเริ่มใหม่";
const FAILED = "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";

/** By Supabase's own names of its errors. */
const PROBLEMS: Record<string, string> = {
  invalid_credentials: "อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  email_not_confirmed: "ยังไม่ได้ยืนยันอีเมลนี้ เปิดลิงก์ในอีเมลก่อน ถ้าไม่ได้รับให้สมัครอีกครั้งด้วยอีเมลเดิม",
  signup_disabled: "ระบบนี้ปิดรับสมัคร กรุณาติดต่อผู้ดูแลโครงการ",
  weak_password: "รหัสผ่านนี้เดาง่ายหรือสั้นเกินไป กรุณาตั้งใหม่ให้ยาวขึ้น",
  email_address_invalid: "ใช้อีเมลนี้สมัครไม่ได้ กรุณาตรวจตัวสะกดหรือใช้อีเมลอื่น",
  email_address_not_authorized: "ระบบส่งอีเมลไปที่อยู่นี้ไม่ได้ กรุณาติดต่อผู้ดูแล",
  over_email_send_rate_limit: "ระบบส่งอีเมลบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  over_request_rate_limit: "ลองบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  provider_email_needs_verification:
    "บัญชีที่เลือกยังไม่ได้ยืนยันอีเมล เปิดลิงก์ที่ส่งไปทางอีเมลก่อน แล้วเข้าสู่ระบบอีกครั้ง",
  flow_state_not_found: TOO_LATE,
  flow_state_expired: TOO_LATE,
  flow_state_already_used: TOO_LATE,
  bad_oauth_state: TOO_LATE,
  bad_code_verifier: NOT_STARTED_HERE,
};

const post = (url: URL, headers: Record<string, string>, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    cache: "no-store",
  });

async function readProblem(res: Response, otherwise: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error_code?: unknown } | null;
  const known = PROBLEMS[String(body?.error_code)];
  if (known) return known;
  if (res.status === 429) return "ลองเข้าสู่ระบบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่";
  return res.status >= 500 ? "ระบบเข้าสู่ระบบขัดข้อง กรุณาลองใหม่" : otherwise;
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
    const res = await post(new URL("/api/v1/auth/session", apiBaseUrl), {}, { email });
    return res.ok ? await readSessionReply(res) : SAMPLE_ACCOUNT_FAILED;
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
  let accessToken: string | undefined;
  try {
    const url = new URL(`/auth/v1/token?grant_type=${grantType}`, supabase.url);
    const res = await post(url, { apikey: supabase.publishableKey }, proof);
    if (!res.ok) return await readProblem(res, refused);
    accessToken = ((await res.json()) as { access_token?: string }).access_token;
  } catch {
    return SUPABASE_UNREACHABLE;
  }
  try {
    const url = new URL("/api/v1/auth/supabase/session", apiBaseUrl);
    const res = await post(url, { authorization: `Bearer ${accessToken}` }, {});
    if (res.ok) return await readSessionReply(res);
    return res.status === 401
      ? "KYRON ไม่รับการเข้าสู่ระบบนี้ อีเมลอาจยังไม่ได้ยืนยัน กรุณาลองใหม่หรือติดต่อผู้ดูแล"
      : FAILED;
  } catch {
    return API_UNREACHABLE;
  }
}

/** Supabase checks the password. KYRON only receives the proof, and never the password. */
export const signInWithPassword = (
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  email: string,
  password: string,
) => openSession(apiBaseUrl, supabase, "password", { email, password }, "อีเมลหรือรหัสผ่านไม่ถูกต้อง");

/** Null when Supabase does not answer. People can then still try a password. */
export async function loadSignInOptions(supabase: SupabaseSettings): Promise<SignInOptions | null> {
  try {
    const res = await fetch(new URL("/auth/v1/settings", supabase.url), {
      headers: { apikey: supabase.publishableKey },
      cache: "no-store",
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
  const canHash = Boolean(crypto.subtle);
  const hash = async () =>
    base64Url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    );
  return {
    verifier,
    challenge: {
      code_challenge: canHash ? await hash() : verifier,
      code_challenge_method: canHash ? "s256" : "plain",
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
    redirect_to: new URL(ANSWER_PATH, window.location.origin).href,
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
      PROBLEMS[errorCode ?? ""] ?? (isCancelled ? "คุณยกเลิก หรือไม่ได้อนุญาตที่หน้าของผู้ให้บริการ" : FAILED),
  };
}

/** Finishes what startProviderSignIn began in this tab. */
export async function finishProviderSignIn(
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  address: URL,
): Promise<{ session: Session; returnTo: string } | string> {
  const attempt = takeSignInAttempt();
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
 * Asks Supabase to make an account. Returns the problem, or null when an email is on its way.
 * Supabase does not say whether the email had an account already.
 */
export async function register(
  supabase: SupabaseSettings,
  { name, email, password }: { name: string; email: string; password: string },
): Promise<string | null> {
  try {
    const url = new URL("/auth/v1/signup", supabase.url);
    url.searchParams.set("redirect_to", new URL(CONFIRMED_PATH, window.location.origin).href);
    // With a challenge the link in the email brings a code and no token. Nobody uses that code:
    // the person signs in with the password.
    const { challenge } = await createProof();
    const res = await post(
      url,
      { apikey: supabase.publishableKey },
      { email, password, data: { full_name: name }, ...challenge },
    );
    return res.ok ? null : await readProblem(res, "สมัครไม่สำเร็จ กรุณาตรวจข้อมูลแล้วลองใหม่");
  } catch {
    return SUPABASE_UNREACHABLE;
  }
}

/** Whether the link in the email worked. Null when the address has no answer, as after a reload. */
export function isEmailConfirmed(address: URL): boolean | null {
  const { code, problem } = readAnswer(address);
  if (problem) return false;
  return code ? true : null;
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
