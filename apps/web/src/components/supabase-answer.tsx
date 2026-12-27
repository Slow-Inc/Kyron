"use client";

import { useEffect, useRef, useState } from "react";
import { keepSession } from "../lib/session";
import { finishProviderSignIn, type SupabaseSettings } from "../lib/sign-in";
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
      if (result.session) keepSession(result.session);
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
