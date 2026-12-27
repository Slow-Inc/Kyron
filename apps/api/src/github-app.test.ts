import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitHubRepoBinding } from "@kyron/contracts";
import { describe, expect, it } from "vitest";
import { connectGitHub, createGitHubApp } from "./github-app.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const REPO = { id: 7, full_name: "team/app", private: true };
const BINDING = {
  installationId: "42",
  repositoryId: "7",
  fullName: "team/app",
} as GitHubRepoBinding;

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Asked = { permissions: Record<string, string> };

/** Answers like api.github.com and keeps what was asked. */
function github(replies: Record<string, Reply | ((url: URL, body: Asked) => Reply)>) {
  const calls: { key: string; auth: string; body: unknown }[] = [];
  let now = Date.parse("2026-12-20T10:00:00.000Z");
  const send = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, auth: headers.get("authorization") ?? "", body });
    const found = replies[key] ?? { status: 404 };
    const reply = typeof found === "function" ? found(url, body) : found;
    return Response.json(reply.body ?? {}, {
      status: reply.status ?? 200,
      headers: reply.headers,
    });
  }) as typeof fetch;
  const app = createGitHubApp({ appId: "9", privateKey, fetchImpl: send, now: () => now });
  return { app, calls, wait: (ms: number) => (now += ms) };
}
const TOKEN = {
  status: 201,
  body: { token: "short-lived", expires_at: "2026-12-20T11:00:00.000Z" },
};
const INSTALLED = {
  "GET /repos/team/app/installation": { body: { id: 42 } },
  "POST /app/installations/42/access_tokens": TOKEN,
  "GET /repos/team/app": { body: REPO },
};

describe("binding a repository", () => {
  it("finds the IDs of a repository by its name, signed as the App", async () => {
    const { app, calls } = github(INSTALLED);
    expect(await app.verifyInstallation({ fullName: "team/app" })).toEqual({
      approved: true,
      repository: { installationId: "42", repositoryId: "7", fullName: "team/app" },
    });
    const jwt = calls.find((call) => call.key.endsWith("/installation"))?.auth.slice(7) ?? "";
    const [header, claims, signature] = jwt.split(".") as [string, string, string];
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(read(header).alg).toBe("RS256");
    expect(read(claims)).toMatchObject({ iss: "9" });
    expect(read(claims).exp - read(claims).iat).toBeLessThanOrEqual(600);
    const check = createVerify("RSA-SHA256").update(`${header}.${claims}`);
    expect(check.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("saves GitHub's own spelling of a name that was typed in another letter case", async () => {
    const { app } = github({
      ...INSTALLED,
      "GET /repos/Team/APP/installation": { body: { id: 42 } },
      "GET /repos/Team/APP": { body: REPO },
    });
    expect(await app.verifyInstallation({ fullName: "Team/APP" })).toMatchObject({
      approved: true,
      repository: { repositoryId: "7", fullName: "team/app" },
    });
  });

  it("asks for a token that can only read this repository", async () => {
    const { app, calls } = github(INSTALLED);
    await app.verifyInstallation({ fullName: "team/app" });
    const asked = calls.find((call) => call.key.startsWith("POST"))?.body;
    expect(asked).toEqual({ repositories: ["app"], permissions: { metadata: "read" } });
  });

  it("refuses a repository without the App, and IDs that belong to another one", async () => {
    const { app } = github(INSTALLED);
    expect(await app.verifyInstallation({ fullName: "team/secret" })).toEqual({ approved: false });
    for (const wrong of [{ installationId: "1" }, { repositoryId: "8" }]) {
      const input = { fullName: "team/app", ...wrong };
      expect(await app.verifyInstallation(input)).toEqual({ approved: false });
    }
  });

  it("does not call a GitHub failure a refusal", async () => {
    const { app } = github({ "GET /repos/team/app/installation": { status: 500 } });
    await expect(app.verifyInstallation({ fullName: "team/app" })).rejects.toThrow("GitHub");
  });

  it("does not call a used-up rate limit a refusal", async () => {
    const usedUp = { status: 403, headers: { "x-ratelimit-remaining": "0" } };
    const { app } = github({ ...INSTALLED, "GET /repos/team/app": usedUp });
    await expect(app.verifyInstallation({ fullName: "team/app" })).rejects.toThrow("GitHub");
  });
});

describe("listing repositories to choose from", () => {
  it("lists every repository that the App may read, page by page", async () => {
    const { app, calls } = github({
      "GET /app/installations": {
        body: [{ id: 42 }, { id: 43, suspended_at: "2026-12-01T00:00:00Z" }, { id: 44 }],
      },
      "POST /app/installations/42/access_tokens": TOKEN,
      // Suspended or removed between the two calls.
      "POST /app/installations/44/access_tokens": { status: 403 },
      "GET /installation/repositories": (url) =>
        url.searchParams.get("page") === "1"
          ? {
              body: { repositories: [{ full_name: "team/web" }] },
              headers: { link: '<https://api.github.com/x?page=2>; rel="next"' },
            }
          : { body: { repositories: [{ full_name: "team/App" }] } },
    });
    expect(await app.listRepositories()).toEqual(["team/App", "team/web"]);
    expect(calls.some((call) => call.key.includes("/43/"))).toBe(false);
    const asked = calls.find((call) => call.key.startsWith("POST"))?.body;
    expect(asked).toEqual({ permissions: { metadata: "read" } });
  });

  it("stops after ten pages of a list that never ends", async () => {
    const { app, calls } = github({
      "GET /app/installations": { body: [{ id: 42 }] },
      "POST /app/installations/42/access_tokens": TOKEN,
      "GET /installation/repositories": (url) => ({
        body: { repositories: [{ full_name: `team/app-${url.searchParams.get("page")}` }] },
        headers: { link: '<https://api.github.com/x?page=99>; rel="next"' },
      }),
    });
    expect(await app.listRepositories()).toHaveLength(10);
    expect(calls.filter((call) => call.key === "GET /installation/repositories")).toHaveLength(10);
  });

  it("does not call a GitHub failure an empty list", async () => {
    const { app } = github({ "GET /app/installations": { status: 500 } });
    await expect(app.listRepositories()).rejects.toThrow("GitHub");
  });
});

describe("reading a repository", () => {
  const user = { login: "mina" };
  const base = { user, updated_at: "2026-12-19T00:00:00Z", html_url: "https://github.com/x" };

  it("maps pull requests, issues and commits, and follows the pages", async () => {
    const { app } = github({
      ...INSTALLED,
      "GET /repos/team/app/pulls": (url) => ({
        body: [
          {
            ...base,
            number: 3,
            title: "Three",
            state: "closed",
            merged_at: "2026-12-19T00:00:00Z",
          },
          { ...base, number: 2, title: "Two", state: "open", draft: true, merged_at: null },
          {
            ...base,
            number: 1,
            title: "One",
            state: "closed",
            draft: true,
            merged_at: null,
            user: null,
          },
        ],
        headers:
          url.searchParams.get("page") === "1"
            ? { link: '<https://api.github.com/x?page=2>; rel="next"' }
            : undefined,
      }),
      "GET /repos/team/app/issues": {
        body: [
          { ...base, number: 5, title: "Five", state: "open" },
          { ...base, number: 3, title: "A pull request", state: "closed", pull_request: {} },
        ],
      },
      "GET /repos/team/app/commits": {
        body: [
          {
            sha: "abc",
            html_url: "https://github.com/c",
            author: null,
            commit: { message: "Fix it\n\nBody", author: { name: "Arun", date: base.updated_at } },
          },
        ],
      },
    });
    const pulls = await app.syncSource.fetchPage(BINDING, "pr", 1);
    expect(pulls.nextPage).toBe(2);
    expect(pulls.items.map((item) => [item.externalId, item.state, item.author])).toEqual([
      ["pr-3", "merged", "mina"],
      ["pr-2", "draft", "mina"],
      ["pr-1", "closed", "unknown"],
    ]);
    expect((await app.syncSource.fetchPage(BINDING, "pr", 2)).nextPage).toBeNull();
    const issues = await app.syncSource.fetchPage(BINDING, "issue", 1);
    expect(issues.items.map((item) => item.externalId)).toEqual(["issue-5"]);
    expect((await app.syncSource.fetchPage(BINDING, "commit", 1)).items).toEqual([
      {
        externalId: "commit-abc",
        number: null,
        title: "Fix it",
        state: "committed",
        author: "Arun",
        url: "https://github.com/c",
        sourceUpdatedAt: "2026-12-19T00:00:00Z",
      },
    ]);
  });

  it("reads ten pages at most, also when GitHub has more", async () => {
    const { app } = github({
      ...INSTALLED,
      "GET /repos/team/app/issues": {
        body: [],
        headers: { link: '<https://api.github.com/x?page=99>; rel="next"' },
      },
    });
    expect((await app.syncSource.fetchPage(BINDING, "issue", 9)).nextPage).toBe(10);
    expect((await app.syncSource.fetchPage(BINDING, "issue", 10)).nextPage).toBeNull();
  });

  it("finds no commits in a repository that is still empty", async () => {
    const { app } = github({ ...INSTALLED, "GET /repos/team/app/commits": { status: 409 } });
    expect(await app.syncSource.fetchPage(BINDING, "commit", 1)).toEqual({
      items: [],
      nextPage: null,
    });
  });

  it("uses one token until it is about to end", async () => {
    const { app, calls, wait } = github({
      ...INSTALLED,
      "GET /repos/team/app/issues": { body: [] },
    });
    const tokens = () => calls.filter((call) => call.key.startsWith("POST"));
    await app.syncSource.fetchPage(BINDING, "issue", 1);
    await app.syncSource.fetchPage(BINDING, "issue", 2);
    expect(tokens()).toHaveLength(1);
    expect(tokens()[0]?.body).toEqual({ repository_ids: [7], permissions: { issues: "read" } });
    wait(59.5 * 60_000);
    await app.syncSource.fetchPage(BINDING, "issue", 1);
    expect(tokens()).toHaveLength(2);
  });

  it("stops asking until GitHub's rate limit ends", async () => {
    const limited: Reply = { status: 429, headers: { "retry-after": "60" } };
    const { app, calls, wait } = github({ ...INSTALLED, "GET /repos/team/app/issues": limited });
    const load = () => app.syncSource.fetchPage(BINDING, "issue", 1);
    await expect(load()).rejects.toMatchObject({ name: "GitHubRateLimited" });
    const asked = calls.length;
    await expect(load()).rejects.toMatchObject({ name: "GitHubRateLimited" });
    expect(calls).toHaveLength(asked);
    wait(61_000);
    await expect(load()).rejects.toMatchObject({ name: "GitHubRateLimited" });
    expect(calls.length).toBeGreaterThan(asked);
  });

  it("leaves commits out when the App may not read code, and says so for anything else", async () => {
    const { app } = github({
      "POST /app/installations/42/access_tokens": (_url, { permissions }) =>
        permissions.metadata ? TOKEN : { status: 422 },
    });
    expect(await app.syncSource.fetchPage(BINDING, "commit", 1)).toEqual({
      items: [],
      nextPage: null,
    });
    await expect(app.syncSource.fetchPage(BINDING, "pr", 1)).rejects.toMatchObject({
      name: "GitHubPermissionMissing",
    });
  });

  it("cannot read a repository that was taken out of the installation, and shows no token", async () => {
    const { app } = github({ "POST /app/installations/42/access_tokens": { status: 422 } });
    const error = await app.syncSource.fetchPage(BINDING, "pr", 1).catch((e: Error) => e);
    expect(error).toMatchObject({ name: "GitHubAccessRemoved" });
    expect(String(error)).not.toMatch(/Bearer|short-lived/);
  });
});

describe("the settings of the GitHub App", () => {
  it("accept an RSA key only, and say which setting is wrong", () => {
    const folder = mkdtempSync(join(tmpdir(), "kyron-key-"));
    const connect = (key: typeof privateKey) => {
      const path = join(folder, "key.pem");
      writeFileSync(path, key.export({ type: "pkcs8", format: "pem" }));
      return connectGitHub({ GITHUB_APP_ID: "9", GITHUB_APP_PRIVATE_KEY_PATH: path }, "Worker");
    };
    try {
      expect(connect(privateKey)).toBeDefined();
      const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
      expect(() => connect(other)).toThrow(/GITHUB_APP_PRIVATE_KEY_PATH/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
