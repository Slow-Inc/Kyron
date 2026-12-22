import { PGlite } from "@electric-sql/pglite";
import { ConfigError, parseApiConfig } from "@kyron/config";
import { applyMigrations } from "@kyron/database";
import { buildApp } from "./app.ts";

async function createLocalSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'ปรับระบบล็อกอินและแยกสิทธิ์ session ตามโครงการ'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Billing API', 'อัปเดตใบเสร็จและตรวจความพร้อมก่อนขึ้น production');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-beta', 'user-lead', 'owner'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-dev', 'member');

    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', ARRAY['chat_qa'], 'connected', '{}'),
      ('int-2', 'ws-1', 'proj-alpha', 'github', ARRAY['repo_sync'], 'connected', '{}');
  `);
  return db;
}

async function main() {
  const config = parseApiConfig(process.env);
  const db = await createLocalSeededDb();
  const app = buildApp(config, { db, sessionSecret: config.KYRON_SESSION_SECRET });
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
