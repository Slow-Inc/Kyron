// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomePage from "./page";

const LINK = "https://example.com/KYRON-Setup.exe";
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150";
const request = vi.hoisted(() => ({ userAgent: null as string | null }));
let root: Root;

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => (name === "user-agent" ? request.userAgent : null),
  }),
}));

const downloadLink = () => document.querySelector(`a[href="${LINK}"]`);

async function openPage(userAgent: string | null, downloadUrl: string) {
  request.userAgent = userAgent;
  vi.stubEnv("KYRON_ENV", "development");
  vi.stubEnv("DESKTOP_DOWNLOAD_URL", downloadUrl);
  const page = await HomePage({ searchParams: Promise.resolve({}) });
  await act(async () => root.render(page));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("API is not running")));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("download button on the home page", () => {
  it("is offered in a browser once the installer is published", async () => {
    await openPage(BROWSER, LINK);
    expect(downloadLink()?.textContent).toBe("ดาวน์โหลดสำหรับ Windows");
    await openPage(null, LINK);
    expect(downloadLink()).not.toBeNull();
    await openPage(BROWSER, "");
    expect(document.body.textContent).not.toContain("ดาวน์โหลดสำหรับ Windows");
  });

  it("is hidden inside the desktop app", async () => {
    await openPage(`${BROWSER} KyronDesktop/1.0.0`, LINK);
    expect(document.querySelector("#login-email")).not.toBeNull();
    expect(downloadLink()).toBeNull();
  });

  it("disappears after sign-in", async () => {
    await openPage(BROWSER, LINK);
    expect(downloadLink()).not.toBeNull();
    vi.mocked(fetch).mockImplementation(async (url) =>
      Response.json(
        String(url).endsWith("/auth/session")
          ? { token: "t", user: { id: "u", displayName: "Lead", email: "lead@example.com" } }
          : { projects: [] },
      ),
    );
    const form = document.querySelector("#login-email")?.closest("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(document.body.textContent).toContain("Lead (lead@example.com)");
    expect(downloadLink()).toBeNull();
  });
});
