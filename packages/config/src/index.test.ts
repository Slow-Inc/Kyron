import { describe, expect, it, vi } from "vitest";
import { ConfigError, parseApiConfig, parseWebConfig, parseWorkerConfig } from "./index.ts";

const TEST_SESSION_SECRET = "test-session-secret-must-be-at-least-32-chars";

describe("@kyron/config", () => {
  it("fails closed to production when KYRON_ENV is omitted and requires KYRON_SESSION_SECRET", () => {
    expect(parseApiConfig({ KYRON_SESSION_SECRET: TEST_SESSION_SECRET })).toEqual({
      KYRON_ENV: "production",
      KYRON_SESSION_SECRET: TEST_SESSION_SECRET,
      API_HOST: "127.0.0.1",
      API_PORT: 4000,
      WEB_ORIGIN: "http://127.0.0.1:3000",
      DATABASE_URL: undefined,
      GITHUB_WEBHOOK_SECRET: undefined,
    });
    expect(parseWebConfig({})).toEqual({
      KYRON_ENV: "production",
      API_BASE_URL: "http://127.0.0.1:4000",
    });
    expect(() => parseApiConfig({})).toThrow(ConfigError);
  });

  it("starts a worker without the secrets of the API, but not without a shared database", () => {
    const DATABASE_URL = "postgres://kyron@127.0.0.1:5432/kyron";
    expect(parseWorkerConfig({ DATABASE_URL })).toEqual({
      DATABASE_URL,
      WORKER_HOST: "127.0.0.1",
      WORKER_PORT: 4001,
      GITHUB_SYNC_INTERVAL_MINUTES: 15,
    });
    expect(() => parseWorkerConfig({})).toThrow(/DATABASE_URL: is required/);
    expect(() => parseWorkerConfig({ DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
    for (const wrong of [
      { GITHUB_SYNC_INTERVAL_MINUTES: "0" },
      { GITHUB_SYNC_INTERVAL_MINUTES: "1441" },
      { WORKER_PORT: "70000" },
      { GITHUB_APP_ID: "12" },
      { GITHUB_APP_PRIVATE_KEY_PATH: "key.pem" },
    ]) {
      expect(() => parseWorkerConfig({ DATABASE_URL, ...wrong })).toThrow(ConfigError);
    }
  });

  it("accepts an https desktop installer link and treats an empty one as not published", () => {
    for (const link of [
      "https://example.com/KYRON-Setup.exe",
      "http://localhost:3000/KYRON-Setup.exe",
      "http://127.0.0.1:3000/KYRON-Setup.exe",
      "http://[::1]:3000/KYRON-Setup.exe",
    ])
      expect(parseWebConfig({ DESKTOP_DOWNLOAD_URL: link }).DESKTOP_DOWNLOAD_URL).toBe(link);
    expect(parseWebConfig({ DESKTOP_DOWNLOAD_URL: "" }).DESKTOP_DOWNLOAD_URL).toBeUndefined();
  });

  it("never lets a secret Supabase key reach the browser", () => {
    const jwt = (role: string) =>
      `e30.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.c2ln`;
    for (const key of ["sb_publishable_abc", jwt("anon")]) {
      const config = parseWebConfig({
        SUPABASE_URL: "https://a.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: key,
      });
      expect(config.SUPABASE_PUBLISHABLE_KEY).toBe(key);
    }
    for (const key of ["sb_secret_abc", jwt("service_role"), "anything"]) {
      expect(() => parseWebConfig({ SUPABASE_PUBLISHABLE_KEY: key })).toThrow(/publishable key/);
      expect(() => parseWebConfig({ SUPABASE_PUBLISHABLE_KEY: key })).not.toThrow(key);
    }
  });

  it("refuses half of the Supabase settings, which would leave password sign-in off", () => {
    const both = {
      SUPABASE_URL: "https://a.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_abc",
    };
    const parse = [
      parseWebConfig,
      (env: Record<string, string | undefined>) =>
        parseApiConfig({ KYRON_SESSION_SECRET: TEST_SESSION_SECRET, ...env }),
    ];
    for (const read of parse) {
      expect(() => read(both)).not.toThrow();
      for (const name of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]) {
        expect(() => read({ ...both, [name]: "" })).toThrow(`${name}: SUPABASE_URL and`);
      }
    }
  });

  it("ignores an unsafe installer link with a warning and keeps the rest of the config", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const API_BASE_URL = "https://api.example.com";
    const unsafe = ["http://example.com/KYRON-Setup.exe", "javascript:alert(1)", "setup.exe"];
    for (const DESKTOP_DOWNLOAD_URL of unsafe) {
      const config = parseWebConfig({ API_BASE_URL, DESKTOP_DOWNLOAD_URL });
      expect(config.API_BASE_URL).toBe(API_BASE_URL);
      expect(config.DESKTOP_DOWNLOAD_URL, DESKTOP_DOWNLOAD_URL).toBeUndefined();
    }
    // The exact text also shows that the rejected value is not logged.
    const message =
      "DESKTOP_DOWNLOAD_URL is ignored: it must use https:// (http:// is allowed only for localhost)";
    expect(warn.mock.calls).toEqual(unsafe.map(() => [message]));
    warn.mockRestore();
  });

  it("does not take in the provider key, which belongs to the OpenCode server", () => {
    const config = parseApiConfig({
      KYRON_SESSION_SECRET: TEST_SESSION_SECRET,
      OPENCODE_GO_API_KEY: "oc_sk_synthetic",
    });
    expect(JSON.stringify(config)).not.toContain("oc_sk_synthetic");
  });

  it("rejects invalid config with a safe diagnostic that never leaks secret values", () => {
    const fakeSecret = "super-secret-db-password-9999";
    const shortSessionSecret = "too-short-secret-123";

    let caught: unknown;
    try {
      parseApiConfig({
        KYRON_SESSION_SECRET: shortSessionSecret,
        API_PORT: "not-a-port",
        DATABASE_URL: `mysql://admin:${fakeSecret}@db.internal/prod`,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigError);
    const configError = caught as ConfigError;
    expect(configError.message).toContain("KYRON_SESSION_SECRET");
    expect(configError.message).toContain("API_PORT");
    expect(configError.message).toContain("DATABASE_URL");
    expect(configError.message).not.toContain(shortSessionSecret);
    expect(configError.message).not.toContain(fakeSecret);
    expect(configError.issues.map((issue) => issue.field)).toEqual([
      "KYRON_SESSION_SECRET",
      "API_PORT",
      "DATABASE_URL",
    ]);
  });

  it("accepts an OpenCode runtime only with its password and over a safe address", () => {
    const password = "synthetic-runtime-password-0123456789";
    const parse = (env: Record<string, string>) =>
      parseApiConfig({ KYRON_SESSION_SECRET: TEST_SESSION_SECRET, ...env });

    expect(
      parse({ OPENCODE_BASE_URL: "http://127.0.0.1:4096", OPENCODE_SERVICE_AUTH: password }),
    ).toMatchObject({
      OPENCODE_BASE_URL: "http://127.0.0.1:4096",
      OPENCODE_SERVICE_AUTH: password,
    });
    expect(() =>
      parse({ OPENCODE_BASE_URL: "https://ai.example.com/", OPENCODE_SERVICE_AUTH: password }),
    ).not.toThrow();
    expect(parse({ OPENCODE_BASE_URL: "", OPENCODE_SERVICE_AUTH: "" })).not.toMatchObject({
      OPENCODE_BASE_URL: expect.anything(),
    });

    for (const [env, field] of [
      [{ OPENCODE_BASE_URL: "http://127.0.0.1:4096" }, "OPENCODE_SERVICE_AUTH"],
      [{ OPENCODE_SERVICE_AUTH: password }, "OPENCODE_BASE_URL"],
      [
        { OPENCODE_BASE_URL: "http://ai.example.com", OPENCODE_SERVICE_AUTH: password },
        "OPENCODE_BASE_URL",
      ],
      // The API adds its own path, so anything after the port would break every question.
      ...["/api", "?x=1", "/?", "#x"].map(
        (extra) =>
          [
            {
              OPENCODE_BASE_URL: `http://127.0.0.1:4096${extra}`,
              OPENCODE_SERVICE_AUTH: password,
            },
            "OPENCODE_BASE_URL",
          ] as const,
      ),
      [
        {
          OPENCODE_BASE_URL: `http://user:${password}@127.0.0.1:4096`,
          OPENCODE_SERVICE_AUTH: password,
        },
        "OPENCODE_BASE_URL",
      ],
      [
        { OPENCODE_BASE_URL: "http://127.0.0.1:4096", OPENCODE_SERVICE_AUTH: "short-password" },
        "OPENCODE_SERVICE_AUTH",
      ],
      // Bun and Node.js would read different passwords from the same line.
      [
        { OPENCODE_BASE_URL: "http://127.0.0.1:4096", OPENCODE_SERVICE_AUTH: `${password}$abc` },
        "OPENCODE_SERVICE_AUTH",
      ],
    ] as const) {
      let caught: unknown;
      try {
        parse(env);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConfigError);
      expect((caught as ConfigError).issues.map((issue) => issue.field)).toEqual([field]);
      expect((caught as ConfigError).message).not.toContain(password);
      expect((caught as ConfigError).message).not.toContain("short-password");
    }
  });

  it("rejects non-http API_BASE_URL for web config without leaking the input", () => {
    let caught: unknown;
    try {
      parseWebConfig({ API_BASE_URL: "ftp://secret-host:9999/internal" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigError);
    const configError = caught as ConfigError;
    expect(configError.message).toContain("API_BASE_URL");
    expect(configError.message).not.toContain("secret-host");
  });

  it("needs every setting of a GitHub App and of Google Calendar, or none", () => {
    const fields = (env: Record<string, string>) => {
      try {
        parseApiConfig({
          KYRON_ENV: "development",
          KYRON_SESSION_SECRET: TEST_SESSION_SECRET,
          ...env,
        });
        return [];
      } catch (error) {
        return (error as ConfigError).issues.map((issue) => issue.field);
      }
    };
    expect(fields({ GITHUB_APP_ID: "9", GITHUB_APP_PRIVATE_KEY_PATH: "key.pem" })).toEqual([]);
    expect(fields({ GITHUB_APP_ID: "", GOOGLE_CLIENT_ID: "" })).toEqual([]);
    expect(fields({ GITHUB_APP_ID: "9" })).toEqual(["GITHUB_APP_PRIVATE_KEY_PATH"]);
    expect(fields({ GITHUB_APP_ID: "x", GITHUB_APP_PRIVATE_KEY_PATH: "key.pem" })).toEqual([
      "GITHUB_APP_ID",
    ]);
    expect(fields({ GOOGLE_CLIENT_ID: "id" })).toEqual([
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_REDIRECT_URI",
    ]);
    const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
    expect(fields({ ...google, GOOGLE_REDIRECT_URI: "http://localhost:3000/x" })).toEqual([]);
    expect(fields({ ...google, GOOGLE_REDIRECT_URI: "http://kyron.example.com/x" })).toEqual([
      "GOOGLE_REDIRECT_URI",
    ]);
    // Only development makes its own secret for the calendar tokens.
    const live = {
      ...google,
      KYRON_ENV: "production",
      GOOGLE_REDIRECT_URI: "https://kyron.example.com/x",
    };
    expect(fields(live)).toEqual(["KYRON_CALENDAR_ENCRYPTION_SECRET"]);
    expect(fields({ ...live, KYRON_CALENDAR_ENCRYPTION_SECRET: TEST_SESSION_SECRET })).toEqual([]);
  });

  it("reads an empty Discord bot token as no bot, and refuses a blank one", () => {
    const parse = (DISCORD_BOT_TOKEN: string) =>
      parseApiConfig({ KYRON_SESSION_SECRET: TEST_SESSION_SECRET, DISCORD_BOT_TOKEN });
    expect(parse("").DISCORD_BOT_TOKEN).toBeUndefined();
    expect(parse(" synthetic-token ").DISCORD_BOT_TOKEN).toBe("synthetic-token");
    expect(() => parse("   ")).toThrow(ConfigError);
  });
});
