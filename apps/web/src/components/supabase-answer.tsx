"use client";

import { useEffect, useRef, useState } from "react";
import { keepSession } from "../lib/session";
import { finishProviderSignIn, isEmailConfirmed, type SupabaseSettings } from "../lib/sign-in";
import { buttonClass, LoadingState, Notice } from "./ui";

/** Reads the answer once and takes it out of the address and the history. */
function useAnswer(onAnswer: (address: URL) => void) {
  const startedRef = useRef(false);
  const onAnswerRef = useRef(onAnswer);
  useEffect(() => {
    // An answer works once, so a second run of this effect must not send it again.
    if (startedRef.current) return;
    startedRef.current = true;
    const address = new URL(window.location.href);
    window.history.replaceState(null, "", address.pathname);
    onAnswerRef.current(address);
  }, []);
}

const toSignIn = (
  <a href="/" className={buttonClass("secondary")}>
    ไปหน้าเข้าสู่ระบบ
  </a>
);

/** Supabase sends the reader here from the page of Google, Microsoft or GitHub. */
export function ProviderAnswer({
  apiBaseUrl,
  supabase,
}: {
  apiBaseUrl: string;
  supabase: SupabaseSettings;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  useAnswer((address) => {
    void finishProviderSignIn(apiBaseUrl, supabase, address).then((result) => {
      if (typeof result === "string") {
        setProblem(result);
        return;
      }
      keepSession(result.session);
      window.location.replace(result.returnTo);
    });
  });
  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">เข้าสู่ระบบ</h1>
      {problem ? (
        <Notice tone="danger" title="เข้าสู่ระบบไม่สำเร็จ" action={toSignIn}>
          {problem}
        </Notice>
      ) : (
        <LoadingState label="กำลังเข้าสู่ระบบ" />
      )}
    </main>
  );
}

/** The link in the email of a registration ends here, often in another browser than the form. */
export function EmailAnswer() {
  const [result, setResult] = useState<"checking" | "confirmed" | "failed" | "unknown">("checking");
  useAnswer((address) => {
    const isConfirmed = isEmailConfirmed(address);
    setResult(isConfirmed === null ? "unknown" : isConfirmed ? "confirmed" : "failed");
  });
  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">ยืนยันอีเมล</h1>
      {result === "checking" && <LoadingState label="กำลังตรวจลิงก์" />}
      {result === "confirmed" && (
        <Notice tone="success" title="ยืนยันอีเมลแล้ว" action={toSignIn}>
          เข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่สมัครไว้ได้เลย ทั้งบนเว็บและในแอป Windows ถ้าคุณไม่ได้สมัครเอง
          กรุณาแจ้งผู้ดูแลโครงการทันที
        </Notice>
      )}
      {result === "unknown" && (
        <Notice tone="action" title="ลองเข้าสู่ระบบได้เลย" action={toSignIn}>
          หน้านี้บอกผลได้ครั้งเดียวหลังเปิดลิงก์ในอีเมล ถ้าระบบบอกว่ายังไม่ได้ยืนยันอีเมล ให้เปิดลิงก์นั้นอีกครั้ง
        </Notice>
      )}
      {result === "failed" && (
        <Notice tone="danger" title="ลิงก์นี้หมดอายุหรือถูกใช้ไปแล้ว" action={toSignIn}>
          ลองเข้าสู่ระบบก่อน เพราะอีเมลอาจยืนยันไปแล้ว ถ้ายังเข้าไม่ได้ให้สมัครอีกครั้งด้วยอีเมลเดิม
        </Notice>
      )}
    </main>
  );
}
