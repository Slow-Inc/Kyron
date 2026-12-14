import { describe, expect, it } from "vitest";
import { ConfigError, parseApiConfig, parseWebConfig } from "./index.ts";

describe("@kyron/config", () => {
  it("parses safe local defaults when env is empty", () => {
    expect(parseApiConfig({})).toEqual({
      KYRON_ENV: "development",
      API_HOST: "127.0.0.1",
      API_PORT: 4000,
      WEB_ORIGIN: "http://127.0.0.1:3000",
      DATABASE_URL: undefined,
      OPENCODE_GO_API_KEY: undefined,
    });
    expect(parseWebConfig({})).toEqual({
      KYRON_ENV: "development",
      API_BASE_URL: "http://127.0.0.1:4000",
    });
  });

  it("rejects invalid config with a safe diagnostic that never leaks secret values", () => {
    const fakeSecret = "super-secret-db-password-9999";
    const fakeKey = "oc_sk_top_secret_value";

    let caught: unknown;
    try {
      parseApiConfig({
        API_PORT: "not-a-port",
        DATABASE_URL: `mysql://admin:${fakeSecret}@db.internal/prod`,
        OPENCODE_GO_API_KEY: fakeKey,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigError);
    const configError = caught as ConfigError;
    expect(configError.message).toContain("API_PORT");
    expect(configError.message).toContain("DATABASE_URL");
    expect(configError.message).not.toContain(fakeSecret);
    expect(configError.message).not.toContain(fakeKey);
    expect(configError.issues.map((issue) => issue.field)).toEqual(["API_PORT", "DATABASE_URL"]);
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
});
