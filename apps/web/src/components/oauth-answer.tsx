"use client";

import { useEffect, useRef, useState } from "react";
import { buttonClass, LoadingState, Notice } from "./ui";

/**
 * Shared callback shell for OAuth return pages (Google Calendar and Supabase providers).
 * Reads the callback once, strips query/hash parameters from history, and either navigates on
 * success or shows a single error notice with a return link.
 */
export function OAuthAnswerPage({
  heading,
  loadingLabel,
  errorTitle,
  backHref,
  backLabel,
  onAnswer,
}: {
  heading: string;
  loadingLabel: string;
  errorTitle: string;
  backHref: string;
  backLabel: string;
  onAnswer: (address: URL) => Promise<string | { redirectTo: string }>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const startedRef = useRef(false);
  const onAnswerRef = useRef(onAnswer);

  useEffect(() => {
    onAnswerRef.current = onAnswer;
  }, [onAnswer]);

  useEffect(() => {
    // An OAuth answer works once, so a second run of this effect must not send it again.
    if (startedRef.current) return;
    startedRef.current = true;
    const address = new URL(window.location.href);
    window.history.replaceState(null, "", address.pathname);
    void onAnswerRef
      .current(address)
      .then((result) => {
        if (typeof result === "string") setProblem(result);
        else window.location.replace(result.redirectTo);
      })
      .catch(() => {
        setProblem("เกิดข้อผิดพลาดที่ไม่คาดคิด กรุณาลองใหม่");
      });
  }, []);

  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
      {problem ? (
        <Notice
          tone="danger"
          title={errorTitle}
          action={
            <a href={backHref} className={buttonClass("secondary")}>
              {backLabel}
            </a>
          }
        >
          {problem}
        </Notice>
      ) : (
        <LoadingState label={loadingLabel} />
      )}
    </main>
  );
}
