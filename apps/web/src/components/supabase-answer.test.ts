// @vitest-environment happy-dom
import { act, createElement, type FunctionComponentElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSession, tryKeepSignInAttempt } from "../lib/session";
import { EmailAnswer, ProviderAnswer } from "./supabase-answer";

let root: Root;
let supabaseReply: () => Response;
let kyronReply: () => Response;
const replace = vi.fn();

const open = (address: string, page: FunctionComponentElement<unknown>) => {
  window.history.replaceState(null, "", address);
  return act(async () => root.render(page));
};
const openAnswer = (address: string) =>
  open(
    address,
    createElement(ProviderAnswer, {
      apiBaseUrl: "http://api.test",
      supabase: { url: "https://auth.test", publishableKey: "public-key" },
    }) as FunctionComponentElement<unknown>,
  );
const openEmail = (address: string) =>
  open(address, createElement(EmailAnswer) as FunctionComponentElement<unknown>);
const nextPage = async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  root = createRoot(document.body.appendChild(document.createElement("div")));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  supabaseReply = () => Response.json({ access_token: "supabase-token" });
  kyronReply = () =>
    Response.json({ token: "t", user: { id: "u1", displayName: "Lead", email: "l@example.com" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      url.origin === "https://auth.test" ? supabaseReply() : kyronReply(),
    ),
  );
  vi.spyOn(window.location, "replace").mockImplementation(replace);
  replace.mockClear();
  sessionStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("coming back from a provider", () => {
  const start = () => tryKeepSignInAttempt({ verifier: "secret", returnTo: "/?tab=team" });

  it("trades the code once, and returns to the page where the sign-in began", async () => {
    start();
    await openAnswer("/oauth/supabase/callback?code=c1");
    await openAnswer("/oauth/supabase/callback");
    expect(fetch).toHaveBeenCalledTimes(2);
    const [[tokenUrl, tokenInit], [, sessionInit]] = vi.mocked(fetch).mock.calls as [
      [URL, RequestInit],
      [URL, RequestInit],
    ];
    expect(tokenUrl.href).toBe("https://auth.test/auth/v1/token?grant_type=pkce");
    expect(JSON.parse(String(tokenInit.body))).toEqual({
      auth_code: "c1",
      code_verifier: "secret",
    });
    expect(sessionInit.headers).toMatchObject({ authorization: "Bearer supabase-token" });
    expect(readSession()).toEqual({
      token: "t",
      userId: "u1",
      userLabel: "Lead (l@example.com)",
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith("/?tab=team");
    expect(window.location.search).toBe("");
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/secret|supabase-token/);
  });

  it("signs nobody in with an answer that this tab did not ask for", async () => {
    await openAnswer("/oauth/supabase/callback?code=foreign");
    expect(document.body.textContent).toContain("ไม่ได้เริ่มจากแท็บนี้");
    await nextPage();
    // A token in the address is never used.
    await openAnswer("/oauth/supabase/callback#access_token=foreign");
    expect(window.location.hash).toBe("");
    expect(fetch).not.toHaveBeenCalled();
    await nextPage();

    start();
    supabaseReply = () => Response.json({ error_code: "bad_code_verifier" }, { status: 400 });
    await openAnswer("/oauth/supabase/callback?code=foreign");
    expect(document.body.textContent).toContain("ไม่ได้เริ่มจากแท็บนี้");
    expect(readSession()).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    ["?error=access_denied", "คุณยกเลิก"],
    ["?error=access_denied&error_code=signup_disabled", "ปิดรับสมัคร"],
    ["#error=access_denied&error_code=provider_email_needs_verification", "ยังไม่ได้ยืนยันอีเมล"],
    ["?error=invalid_request&error_code=bad_oauth_state", "หมดเวลา"],
    ["?error=server_error&error_code=unexpected_failure", "เข้าสู่ระบบไม่สำเร็จ"],
  ])("explains %s", async (answer, text) => {
    start();
    await openAnswer(`/oauth/supabase/callback${answer}`);
    expect(document.querySelector("[role=alert]")?.textContent).toContain(text);
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("explains an email that KYRON refuses", async () => {
    start();
    kyronReply = () => new Response(null, { status: 401 });
    await openAnswer("/oauth/supabase/callback?code=c1");
    expect(document.body.textContent).toContain("อีเมลอาจยังไม่ได้ยืนยัน");
    expect(readSession()).toBeNull();
  });
});

describe("the link in the email of a registration", () => {
  it("says whether it worked, and signs nobody in", async () => {
    await openEmail("/oauth/confirmed?code=c1");
    expect(document.body.textContent).toContain("ยืนยันอีเมลแล้ว");
    expect(window.location.search).toBe("");
    await nextPage();
    await openEmail("/oauth/confirmed#error=access_denied&error_code=otp_expired");
    expect(document.body.textContent).toContain("หมดอายุหรือถูกใช้ไปแล้ว");
    await nextPage();
    // The page was loaded again, so the answer is no longer in the address.
    await openEmail("/oauth/confirmed");
    expect(document.body.textContent).not.toContain("ยืนยันอีเมลแล้ว");
    expect(document.body.textContent).not.toContain("หมดอายุ");
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/");
    expect(fetch).not.toHaveBeenCalled();
    expect(readSession()).toBeNull();
  });
});
