import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { type ApiConfig, ConfigError } from "@kyron/config";
import type { GitHubActivityKind, GitHubRepoBinding } from "@kyron/contracts";
import type {
  GitHubActivitySourceRecord,
  GitHubInstallationVerifier,
  GitHubRepositoryLister,
  GitHubSyncSource,
} from "@kyron/database";

const API = "https://api.github.com";
const PAGE_SIZE = 100;
/** Enough history to answer questions, without reading every commit of an old repository. */
const MAX_PAGES = 10;
const TOKEN_MARGIN_MS = 60_000;

/** Its name is stored as the reason of a stale sync, so it must hold nothing private. */
export class GitHubError extends Error {
  readonly status: number;
  constructor(name: string, status: number) {
    super(`GitHub refused the request (HTTP ${status})`);
    this.name = name;
    this.status = status;
  }
}
/** GitHub said no for this App. A used-up rate limit has the same status, but only means "later". */
const isRefusal = (error: unknown) =>
  error instanceof GitHubError &&
  error.name !== "GitHubRateLimited" &&
  [403, 404, 422].includes(error.status);

interface GitHubAppOptions {
  appId: string;
  privateKey: KeyObject;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface Item {
  number: number;
  title: string;
  state: string;
  html_url: string;
  updated_at: string;
  user: { login: string } | null;
  draft?: boolean;
  merged_at?: string | null;
  pull_request?: unknown;
}
interface Commit {
  sha: string;
  html_url: string;
  author: { login: string } | null;
  commit: { message: string; author: { name: string; date: string } };
}

/** The part of the API to read, the permission it needs, and how to store each row. */
const KINDS: Record<
  GitHubActivityKind,
  { path: string; permission: string; read: (rows: unknown) => GitHubActivitySourceRecord[] }
> = {
  pr: {
    path: "pulls?state=all&sort=updated&direction=desc",
    permission: "pull_requests",
    read: (rows) =>
      (rows as Item[]).map((item) =>
        toRecord("pr", item, readPullRequestState({ ...item, merged: Boolean(item.merged_at) })),
      ),
  },
  issue: {
    path: "issues?state=all&sort=updated&direction=desc",
    permission: "issues",
    // GitHub lists pull requests as issues too.
    read: (rows) =>
      (rows as Item[])
        .filter((item) => !item.pull_request)
        .map((item) => toRecord("issue", item, item.state)),
  },
  commit: {
    path: "commits",
    permission: "contents",
    read: (rows) =>
      (rows as Commit[]).map(({ sha, html_url, author, commit }) => ({
        externalId: `commit-${sha}`,
        number: null,
        title: commit.message.split("\n")[0]?.trim() || sha.slice(0, 7),
        state: "committed",
        author: author?.login ?? commit.author.name,
        url: html_url,
        sourceUpdatedAt: commit.author.date,
      })),
  },
};

/** A closed draft is closed: nobody is working on it any more. */
export function readPullRequestState(pr: {
  state: string;
  draft?: boolean;
  merged?: boolean;
}): string {
  if (pr.merged) return "merged";
  return pr.draft && pr.state === "open" ? "draft" : pr.state;
}

function toRecord(kind: "pr" | "issue", item: Item, state: string): GitHubActivitySourceRecord {
  return {
    externalId: `${kind}-${item.number}`,
    number: item.number,
    title: item.title,
    state,
    author: item.user?.login ?? "unknown",
    url: item.html_url,
    sourceUpdatedAt: item.updated_at,
  };
}

/** Reads repositories as a GitHub App. Every token is short-lived, read-only and for one of them. */
export function createGitHubApp({
  appId,
  privateKey,
  fetchImpl = fetch,
  now = Date.now,
}: GitHubAppOptions): {
  verifyInstallation: GitHubInstallationVerifier;
  listRepositories: GitHubRepositoryLister;
  syncSource: GitHubSyncSource;
} {
  let blockedUntil = 0;
  const tokens = new Map<string, { token: string; expiresAt: number }>();

  const appToken = () => {
    const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
    const seconds = Math.floor(now() / 1000);
    const claims = { iat: seconds - 60, exp: seconds + 300, iss: appId };
    const data = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
    return `${data}.${sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url")}`;
  };

  const call = async (path: string, token: string, body?: object) => {
    if (now() < blockedUntil) throw new GitHubError("GitHubRateLimited", 429);
    const res = await fetchImpl(new URL(path, API), {
      method: body ? "POST" : "GET",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "kyron",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: JSON.stringify(body),
    });
    if (res.ok) return res;
    const retryAfter = Number(res.headers.get("retry-after"));
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    if (res.status === 429 || (res.status === 403 && (retryAfter || isUsedUp(res)))) {
      blockedUntil = retryAfter ? now() + retryAfter * 1000 : reset || now() + 60_000;
      throw new GitHubError("GitHubRateLimited", res.status);
    }
    throw new GitHubError("GitHubError", res.status);
  };

  const newToken = async (installationId: string, scope: object) => {
    const path = `/app/installations/${encodeURIComponent(installationId)}/access_tokens`;
    const res = await call(path, appToken(), scope);
    const { token, expires_at } = (await res.json()) as { token: string; expires_at: string };
    return { token, expiresAt: Date.parse(expires_at) };
  };

  const readToken = async (binding: GitHubRepoBinding, permission: string) => {
    const key = `${binding.installationId}:${binding.repositoryId}:${permission}`;
    const known = tokens.get(key);
    if (known && known.expiresAt - TOKEN_MARGIN_MS > now()) return known.token;
    try {
      const fresh = await newToken(binding.installationId, {
        repository_ids: [Number(binding.repositoryId)],
        permissions: { [permission]: "read" },
      });
      tokens.set(key, fresh);
      return fresh.token;
    } catch (error) {
      tokens.delete(key);
      if (!isRefusal(error)) throw error;
      const canOpen = await newToken(binding.installationId, {
        repository_ids: [Number(binding.repositoryId)],
        permissions: { metadata: "read" },
      }).catch((reason: unknown) => {
        if (isRefusal(reason)) return null;
        throw reason;
      });
      throw new GitHubError(canOpen ? "GitHubPermissionMissing" : "GitHubAccessRemoved", 403);
    }
  };

  /** Reads a list to its end. */
  const readAll = async <T>(path: string, token: string, read: (body: unknown) => T[]) => {
    const all: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const res = await call(`${path}?per_page=${PAGE_SIZE}&page=${page}`, token);
      all.push(...read(await res.json()));
      if (!hasNextPage(res)) break;
    }
    return all;
  };

  return {
    async listRepositories() {
      const installations = await readAll(
        "/app/installations",
        appToken(),
        (body) => body as { id: number; suspended_at?: string | null }[],
      );
      const names = installations
        .filter((installation) => !installation.suspended_at)
        .map(async ({ id }) => {
          try {
            const { token } = await newToken(String(id), { permissions: { metadata: "read" } });
            return await readAll("/installation/repositories", token, (body) =>
              (body as { repositories: { full_name: string }[] }).repositories.map(
                (repo) => repo.full_name,
              ),
            );
          } catch (error) {
            // Suspended or removed a moment ago. The other installations still count.
            if (isRefusal(error)) return [];
            throw error;
          }
        });
      return (await Promise.all(names)).flat().sort((a, b) => a.localeCompare(b, "en"));
    },

    async verifyInstallation({ fullName, installationId, repositoryId }) {
      const repoPath = `/repos/${fullName}`;
      try {
        const found = await call(`${repoPath}/installation`, appToken());
        const installation = String(((await found.json()) as { id: number }).id);
        const { token } = await newToken(installation, {
          repositories: [fullName.split("/")[1]],
          permissions: { metadata: "read" },
        });
        const res = await call(repoPath, token);
        const repo = (await res.json()) as { id: number; full_name: string };
        const matches =
          (!installationId || installationId === installation) &&
          (!repositoryId || repositoryId === String(repo.id));
        if (!matches) return { approved: false };
        return {
          approved: true,
          repository: {
            installationId: installation,
            repositoryId: String(repo.id),
            fullName: repo.full_name,
          },
        };
      } catch (error) {
        if (isRefusal(error)) return { approved: false };
        throw error;
      }
    },

    syncSource: {
      async fetchPage(binding, kind, page) {
        const { path, permission, read } = KINDS[kind];
        const token = await readToken(binding, permission).catch((error: unknown) => {
          // Commits need the permission to read code, which a team may keep from KYRON.
          const isWithheld =
            error instanceof GitHubError && error.name === "GitHubPermissionMissing";
          if (kind === "commit" && isWithheld) return null;
          throw error;
        });
        if (token === null) return { items: [], nextPage: null };
        const separator = path.includes("?") ? "&" : "?";
        const res = await call(
          `/repos/${binding.fullName}/${path}${separator}per_page=${PAGE_SIZE}&page=${page}`,
          token,
        ).catch((error: unknown) => {
          // GitHub answers this way for the commits of a repository that is still empty.
          const isEmpty = error instanceof GitHubError && error.status === 409;
          if (kind === "commit" && isEmpty) return null;
          throw error;
        });
        if (res === null) return { items: [], nextPage: null };
        return {
          items: read(await res.json()),
          nextPage: hasNextPage(res) && page < MAX_PAGES ? page + 1 : null,
        };
      },
    },
  };
}

const hasNextPage = (res: Response) => /rel="next"/.test(res.headers.get("link") ?? "");
const isUsedUp = (res: Response) => res.headers.get("x-ratelimit-remaining") === "0";

/** Undefined when the settings have no GitHub App. */
export function connectGitHub(
  config: Pick<ApiConfig, "GITHUB_APP_ID" | "GITHUB_APP_PRIVATE_KEY_PATH">,
  program: "API" | "Worker",
) {
  if (!config.GITHUB_APP_ID || !config.GITHUB_APP_PRIVATE_KEY_PATH) return undefined;
  try {
    const privateKey = createPrivateKey(readFileSync(config.GITHUB_APP_PRIVATE_KEY_PATH));
    if (privateKey.asymmetricKeyType === "rsa") {
      return createGitHubApp({ appId: config.GITHUB_APP_ID, privateKey });
    }
  } catch {
    // The reason may hold a part of the file, so it is not shown.
  }
  throw new ConfigError(program, [
    { field: "GITHUB_APP_PRIVATE_KEY_PATH", reason: "must be the path of an RSA private key" },
  ]);
}
