"use client";

import { keepSession } from "../lib/session";
import { finishProviderSignIn, type SupabaseSettings } from "../lib/sign-in";
import { OAuthAnswerPage } from "./oauth-answer";

/** Supabase sends the reader here from the page of Google, Microsoft or GitHub. */
export function ProviderAnswer({
  apiBaseUrl,
  supabase,
}: {
  apiBaseUrl: string;
  supabase: SupabaseSettings;
}) {
  return (
    <OAuthAnswerPage
      heading="เข้าสู่ระบบ"
      loadingLabel="กำลังเข้าสู่ระบบ"
      errorTitle="เข้าสู่ระบบไม่สำเร็จ"
      backHref="/"
      backLabel="ไปหน้าเข้าสู่ระบบ"
      onAnswer={async (address) => {
        const result = await finishProviderSignIn(apiBaseUrl, supabase, address);
        if (typeof result === "string") return result;
        if (result.session) keepSession(result.session);
        return { redirectTo: result.returnTo };
      }}
    />
  );
}
