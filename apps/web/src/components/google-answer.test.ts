// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepOpenProject, keepSession, readSession } from "../lib/session";
import { GoogleAnswer } from "./google-answer";

let root: Root;
const replace = vi.fn();

const open = (code: string | null, state: string | null) =>
  act(async () =>
    root.render(createElement(GoogleAnswer, { apiBaseUrl: "http://api.test", code, state })),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({}, { status: 201 })),
  );
  vi.spyOn(window.location, "replace").mockImplementation(replace);
  replace.mockClear();
  keepSession({ token: "t", userId: "u1", userLabel: "Lead" });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("coming back from Google", () => {
  it("sends Google's answer once, as the signed-in account, and returns to the app", async () => {
    window.history.replaceState(null, "", "/oauth/google/callback?code=c&state=s");
    await open("c", "s");
    await open("c", "s");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(String(url)).toBe("http://api.test/api/v1/calendar/google/finish");
    expect(init?.headers).toMatchObject({ authorization: "Bearer t" });
    expect(JSON.parse(String(init?.body))).toEqual({ code: "c", state: "s" });
    expect(replace).toHaveBeenCalledExactlyOnceWith("/?tab=integrations");
    // The code must not stay in the address or the history.
    expect(window.location.search).toBe("");
  });

  it("returns to the project that was open", async () => {
    keepOpenProject("p 2&tab=x");
    await open("c", "s");
    expect(replace).toHaveBeenCalledExactlyOnceWith("/?tab=integrations&project=p+2%26tab%3Dx");
  });

  it("sends nothing when the reader refused, or is not signed in here", async () => {
    await open(null, "s");
    expect(document.body.textContent).toContain("ยังไม่ได้อนุญาต");
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    keepSession(null);
    await open("c", "s");
    expect(document.body.textContent).toContain("ไม่พบการเข้าสู่ระบบ");
    expect(fetch).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    [400, "คำขอนี้หมดเวลา"],
    [401, "เซสชันหมดอายุ"],
    [403, "คำขอนี้หมดเวลา"],
    [502, "ตอบกลับผิดพลาด"],
  ])("explains a refusal (%i)", async (status, text) => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status }));
    await open("c", "s");
    expect(document.querySelector("[role=alert]")?.textContent).toContain(text);
    expect(replace).not.toHaveBeenCalled();
    expect(readSession() === null).toBe(status === 401);
  });
});
