import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomePage from "./page";

const LINK = "https://example.com/KYRON-Setup.exe";
const request = vi.hoisted(() => ({ userAgent: "" }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": request.userAgent }),
}));

async function renderSignedOut(userAgent: string, downloadUrl: string) {
  request.userAgent = userAgent;
  vi.stubEnv("DESKTOP_DOWNLOAD_URL", downloadUrl);
  return renderToStaticMarkup(await HomePage({ searchParams: Promise.resolve({}) }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("API is not running")));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("home page before sign-in", () => {
  it("offers the installer in a browser once it is published", async () => {
    expect(await renderSignedOut("Mozilla/5.0 Chrome", LINK)).toContain(`href="${LINK}"`);
    expect(await renderSignedOut("Mozilla/5.0 Chrome", "")).not.toContain("ดาวน์โหลดสำหรับ Windows");
  });

  it("does not offer the installer inside the desktop app", async () => {
    const html = await renderSignedOut("Mozilla/5.0 Chrome KyronDesktop/1.0.0", LINK);
    expect(html).toContain("KYRON");
    expect(html).not.toContain(LINK);
  });
});
