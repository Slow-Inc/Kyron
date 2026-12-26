"use client";

import { useEffect, useRef, useState } from "react";
import { buildProjectTabHref } from "../lib/project-switcher";
import { keepSession, readOpenProject, readSession } from "../lib/session";
import { buttonClass, LoadingState, Notice } from "./ui";

const home = () => buildProjectTabHref("integrations", readOpenProject());

async function finish(
  apiBaseUrl: string,
  code: string | null,
  state: string | null,
): Promise<string | null> {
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
    if (res.ok) return null;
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
  const [problem, setProblem] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    // The code works once, so a second run of this effect must not send it again.
    if (startedRef.current) return;
    startedRef.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    void finish(apiBaseUrl, code, state).then((found) => {
      if (found) setProblem(found);
      else window.location.replace(home());
    });
  }, [apiBaseUrl, code, state]);

  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">เชื่อม Google Calendar</h1>
      {problem ? (
        <Notice
          tone="danger"
          title="เชื่อมปฏิทินไม่สำเร็จ"
          action={
            <a href={home()} className={buttonClass("secondary")}>
              กลับไปหน้าเชื่อมต่อแอป
            </a>
          }
        >
          {problem}
        </Notice>
      ) : (
        <LoadingState label="กำลังเชื่อมปฏิทินกับ KYRON" />
      )}
    </main>
  );
}
