import { PGlite } from "@electric-sql/pglite";
import { ConfigError, parseApiConfig } from "@kyron/config";
import {
  applyMigrations,
  type GitHubInstallationVerifier,
  type GitHubSyncSource,
} from "@kyron/database";
import { type OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import { buildApp } from "./app.ts";

async function createLocalSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev');

    INSERT INTO user_identities (id, user_id, provider, external_id) VALUES
      ('id-1', 'user-lead', 'discord', 'disc-lead-1'),
      ('id-2', 'user-dev', 'discord', 'disc-dev-2');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'ปรับระบบล็อกอินและแยกสิทธิ์ session ตามโครงการ'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Billing API', 'อัปเดตใบเสร็จและตรวจความพร้อมก่อนขึ้น production (ซิงก์ค้างเก่า)');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-beta', 'user-lead', 'owner'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-dev', 'member');

    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', ARRAY['chat_qa'], 'connected', '{}'),
      ('int-2', 'ws-1', 'proj-alpha', 'github', ARRAY['repo_sync'], 'connected', '{}');

    INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
      ('feat-1', 'ws-1', 'proj-alpha', 'Session Isolation & RLS', 'user-lead', 'in_progress'),
      ('feat-2', 'ws-1', 'proj-alpha', 'Audit Outbox', 'user-dev', 'planned');

    INSERT INTO tasks (id, workspace_id, project_id, feature_id, parent_task_id, title, owner_id, status) VALUES
      ('t-1', 'ws-1', 'proj-alpha', 'feat-1', NULL, 'Enforce PostgreSQL RLS', 'user-lead', 'done'),
      ('t-2', 'ws-1', 'proj-alpha', 'feat-1', NULL, 'Verify rollback & restore', 'user-dev', 'in_progress'),
      ('t-3', 'ws-1', 'proj-alpha', 'feat-1', 't-2', 'Add CI test coverage', 'user-dev', 'done');

    INSERT INTO api_plans (id, workspace_id, project_id, feature_id, method, path, environment, owner_id, readiness) VALUES
      ('api-1', 'ws-1', 'proj-alpha', 'feat-1', 'POST', '/v1/auth/session', 'production', 'user-lead', 'pending_checks'),
      ('api-2', 'ws-1', 'proj-alpha', 'feat-1', 'GET', '/v1/projects', 'staging', 'user-dev', 'ready');

    INSERT INTO api_readiness_evidence
      (id, workspace_id, project_id, api_plan_id, environment, stage, source_type, source_ref, observed_at) VALUES
      ('ev-1', 'ws-1', 'proj-alpha', 'api-1', 'production', 'merged', 'github_pr', 'https://github.com/Slow-Inc/Kyron/pull/101', '2026-12-19T02:00:00.000Z'),
      ('ev-2', 'ws-1', 'proj-alpha', 'api-2', 'staging', 'verified', 'ci_check', 'https://github.com/Slow-Inc/Kyron/actions/runs/501', '2026-12-19T02:10:00.000Z'),
      ('ev-3', 'ws-1', 'proj-alpha', 'api-2', 'staging', 'deployed', 'deployment', 'https://staging.kyron.local/v1/projects', '2026-12-19T02:15:00.000Z');

    INSERT INTO github_repo_bindings (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status) VALUES
      ('ghb-1', 'ws-1', 'proj-alpha', '1001', 'repo-1', 'Slow-Inc/Kyron', 'read_only', 'active'),
      ('ghb-2', 'ws-1', 'proj-beta', '1001', 'repo-2', 'Slow-Inc/Beacon', 'read_only', 'active');

    INSERT INTO github_activity_items
      (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author, url, source_updated_at) VALUES
      ('gha-1', 'ws-1', 'proj-alpha', 'repo-1', 'pr', 'pr-101', 101, 'Add PostgreSQL RLS policies', 'merged', 'mina', 'https://github.com/Slow-Inc/Kyron/pull/101', '2026-12-19T02:00:00.000Z'),
      ('gha-2', 'ws-1', 'proj-alpha', 'repo-1', 'issue', 'issue-201', 201, 'Track API readiness by environment', 'open', 'arun', 'https://github.com/Slow-Inc/Kyron/issues/201', '2026-12-19T03:00:00.000Z');

    INSERT INTO github_sync_cursors (project_id, workspace_id, repository_id, kind, next_page, status, last_synced_at) VALUES
      ('proj-alpha', 'ws-1', 'repo-1', 'pr', 1, 'fresh', '2026-12-19T04:00:00.000Z'),
      ('proj-beta', 'ws-1', 'repo-2', 'pr', 2, 'stale', '2026-12-19T01:00:00.000Z');
  `);
  return db;
}

function createLocalGroundedTransport(): OpenCodeSessionTransport {
  let seq = 0;
  return {
    async createSession() {
      return { id: `local-sess-${++seq}` };
    },
    async prompt({ text }) {
      const citationMatch = text.match(/\[(github:[^\]]+|feature:[^\]]+|evidence:[^\]]+)\]/);
      if (!citationMatch?.[1]) {
        return { text: "UNKNOWN" };
      }
      return {
        text: `พบหลักฐานล่าสุดในโครงการนี้แล้ว (โหมดตัวอย่างในเครื่อง) [${citationMatch[1]}]`,
      };
    },
    async abortSession() {
      return true;
    },
    async deleteSession() {},
  };
}

function createLocalGitHubVerifier(isDev: boolean): GitHubInstallationVerifier {
  const localApproved = new Set(["1001:repo-1", "1001:repo-2"]);
  return async (input) => {
    if (!isDev) return { approved: false };
    return { approved: localApproved.has(`${input.installationId}:${input.repositoryId}`) };
  };
}

function createLocalGitHubSyncSource(): GitHubSyncSource {
  return {
    async fetchPage() {
      return {
        items: [],
        nextPage: null,
      };
    },
  };
}

async function main() {
  const config = parseApiConfig(process.env);
  const db = await createLocalSeededDb();
  const isDev = config.KYRON_ENV === "development";
  const app = buildApp(config, {
    db,
    sessionSecret: config.KYRON_SESSION_SECRET,
    githubWebhookSecret: config.GITHUB_WEBHOOK_SECRET,
    verifyGitHubInstallation: createLocalGitHubVerifier(isDev),
    githubSyncSource: isDev ? createLocalGitHubSyncSource() : undefined,
    assistantTransport: isDev ? createLocalGroundedTransport() : undefined,
    assistantQuota: new UsageQuotaTracker({ maxRuns: 30, windowMs: 60_000 }),
  });
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
  console.log(`kyron-api listening on http://${config.API_HOST}:${config.API_PORT}`);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error("kyron-api failed to start.");
  }
  process.exit(1);
});
