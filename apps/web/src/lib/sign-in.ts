export interface SupabaseSettings {
  url: string;
  publishableKey: string;
}

interface SignedIn {
  token: string;
  user: { id: string; displayName: string; email: string };
}

const SAMPLE_ACCOUNT_FAILED = "ไม่พบบัญชีผู้ใช้ตัวอย่างนี้ (ลอง lead@example.com หรือ dev@example.com)";
const API_UNREACHABLE = "เชื่อมต่อ KYRON API ไม่สำเร็จ กรุณาลองใหม่";

const post = (url: URL, headers: Record<string, string>, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    cache: "no-store",
  });

/** Signs in to a sample account by its email. The API allows it in development only. */
export async function signInToSample(
  apiBaseUrl: string,
  email: string,
): Promise<SignedIn | string> {
  try {
    const res = await post(new URL("/api/v1/auth/session", apiBaseUrl), {}, { email });
    return res.ok ? ((await res.json()) as SignedIn) : SAMPLE_ACCOUNT_FAILED;
  } catch {
    return API_UNREACHABLE;
  }
}

/** Supabase checks the password. KYRON only receives the proof, and never the password. */
export async function signInWithPassword(
  apiBaseUrl: string,
  supabase: SupabaseSettings,
  email: string,
  password: string,
): Promise<SignedIn | string> {
  let accessToken: string | undefined;
  try {
    const url = new URL("/auth/v1/token?grant_type=password", supabase.url);
    const res = await post(url, { apikey: supabase.publishableKey }, { email, password });
    if (res.status === 429) return "ลองเข้าสู่ระบบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่";
    if (res.status >= 500) return "ระบบเข้าสู่ระบบขัดข้อง กรุณาลองใหม่";
    if (!res.ok) return "อีเมลหรือรหัสผ่านไม่ถูกต้อง";
    accessToken = ((await res.json()) as { access_token?: string }).access_token;
  } catch {
    return "เชื่อมต่อระบบเข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";
  }
  try {
    const url = new URL("/api/v1/auth/supabase/session", apiBaseUrl);
    const res = await post(url, { authorization: `Bearer ${accessToken}` }, {});
    if (res.status === 403) {
      return "KYRON ยังไม่ได้เพิ่มบัญชีนี้ กรุณาติดต่อผู้ดูแลโครงการ";
    }
    return res.ok ? ((await res.json()) as SignedIn) : "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";
  } catch {
    return API_UNREACHABLE;
  }
}
