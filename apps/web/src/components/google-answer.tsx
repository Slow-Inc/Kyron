"use client";

import { buildProjectTabHref } from "../lib/project-switcher";
import { keepSession, readOpenProject, readSession } from "../lib/session";
import { OAuthAnswerPage } from "./oauth-answer";

const home = () => buildProjectTabHref("integrations", readOpenProject());

async function finish(
  apiBaseUrl: string,
  code: string | null,
  state: string | null,
): Promise<string | { redirectTo: string }> {
  if (!code || !state) return "คุณยังไม่ได้อนุญาตที่หน้าของ Google";
  const session = readSession();
  if (!session) {
    return "ไม่พบการเข้าสู่ระบบ KYRON ในแท็บนี้ เข้าสู่ระบบที่ที่อยู่เว็บนี้ แล้วเริ่มเชื่อมปฏิทินใหม่";
  }
  try {
    const res = await fetch(new URL("/api/v1/calendar/google/finish", apiBaseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${session.token}`, "content-type": "application/json" },
      body: JSON.stringify({ code, state }),
      cache: "no-store",
    });
    if (res.ok) return { redirectTo: home() };
    if (res.status === 401) {
      keepSession(null);
      return "เซสชันหมดอายุ กรุณาเข้าสู่ระบบแล้วเริ่มเชื่อมปฏิทินใหม่";
    }
    if (res.status === 400 || res.status === 403) {
      return "คำขอนี้หมดเวลา ถูกใช้ไปแล้ว หรืออนุญาตไม่ครบ กรุณาเริ่มเชื่อมใหม่และอนุญาตทุกข้อ";
    }
    return "Google หรือ KYRON ตอบกลับผิดพลาด กรุณาเริ่มเชื่อมใหม่";
  } catch {
    return "เชื่อมต่อ KYRON API ไม่สำเร็จ กรุณาเริ่มเชื่อมใหม่";
  }
}

export function GoogleAnswer({
  apiBaseUrl,
  code,
  state,
}: {
  apiBaseUrl: string;
  code: string | null;
  state: string | null;
}) {
  return (
    <OAuthAnswerPage
      heading="เชื่อม Google Calendar"
      loadingLabel="กำลังเชื่อมปฏิทินกับ KYRON"
      errorTitle="เชื่อมปฏิทินไม่สำเร็จ"
      backHref={home()}
      backLabel="กลับไปหน้าเชื่อมต่อแอป"
      onAnswer={() => finish(apiBaseUrl, code, state)}
    />
  );
}
