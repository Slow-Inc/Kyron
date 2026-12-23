import { describe, expect, it } from "vitest";
import { isExternalLink, parseServerAddress } from "./server-address";

describe("parseServerAddress", () => {
  it("keeps only the origin and assumes https", () => {
    expect(parseServerAddress(" kyron.example.com ")).toBe("https://kyron.example.com");
    expect(parseServerAddress("https://kyron.example.com/?tab=meetings#top")).toBe(
      "https://kyron.example.com",
    );
    expect(parseServerAddress("kyron.example.com:8443")).toBe("https://kyron.example.com:8443");
    expect(parseServerAddress("https:/kyron.example.com")).toBe("https://kyron.example.com");
    expect(parseServerAddress("kyron.example.com/?next=https://a.example")).toBe(
      "https://kyron.example.com",
    );
  });

  it("allows http only for this computer", () => {
    expect(parseServerAddress("http://127.0.0.1:3000/")).toBe("http://127.0.0.1:3000");
    expect(parseServerAddress("http://localhost:3000")).toBe("http://localhost:3000");
    expect(parseServerAddress("http://[::1]:3000")).toBe("http://[::1]:3000");
    expect(parseServerAddress("localhost:3000")).toBe("http://localhost:3000");
    expect(parseServerAddress("localhost/projects")).toBe("http://localhost");
    expect(parseServerAddress("[::1]:3000")).toBe("http://[::1]:3000");
    expect(parseServerAddress("127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(parseServerAddress("http://kyron.example.com")).toBeNull();
    expect(parseServerAddress("http://localhost.example.com")).toBeNull();
  });

  it("refuses other schemes, embedded passwords and unusable values", () => {
    for (const value of [
      "",
      "   ",
      "not an address",
      "file:///C:/Windows",
      "javascript:alert(1)",
      "https://user:secret@kyron.example.com",
      "https://user@kyron.example.com",
      "https://:secret@kyron.example.com",
      "localhost@kyron.example.com",
      null,
      42,
    ]) {
      expect(parseServerAddress(value), String(value)).toBeNull();
    }
  });
});

describe("isExternalLink", () => {
  it("hands only web links to the browser", () => {
    expect(isExternalLink("https://github.com/Slow-Inc/Kyron/pull/1")).toBe(true);
    expect(isExternalLink("http://example.com")).toBe(true);
    for (const url of [
      "file:///C:/Windows/System32/calc.exe",
      "ms-settings:",
      "mailto:a@b.co",
      "x",
    ])
      expect(isExternalLink(url), url).toBe(false);
  });
});
