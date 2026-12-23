import { describe, expect, it } from "vitest";
import { desktopDownloadUrl } from "./desktop-app";

const url = "https://github.com/Slow-Inc/Kyron/releases/latest/download/KYRON-Setup.exe";

describe("desktopDownloadUrl", () => {
  it("offers the installer in a browser", () => {
    expect(desktopDownloadUrl(url, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150")).toBe(
      url,
    );
    expect(desktopDownloadUrl(url, null)).toBe(url);
  });

  it("offers nothing inside the desktop app or when no installer is published", () => {
    expect(desktopDownloadUrl(url, "Mozilla/5.0 Electron/45.8.2 KyronDesktop/0.1.0")).toBeNull();
    expect(desktopDownloadUrl(undefined, "Mozilla/5.0")).toBeNull();
  });
});
