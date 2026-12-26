import { createHash, createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { type ApiConfig, ConfigError, parseApiConfig } from "@kyron/config";
import {
  applyMigrations,
  type CalendarBookingProvider,
  confirmDecisionDraft,
  connectGoogleCalendar,
  createDecisionDraft,
  createMeetingSession,
  createPostgresPoolExecutor,
  createSchedulingRequest,
  createSupabaseDocumentStorage,
  type DocumentBlobStorage,
  draftMeetingMinutes,
  enqueueSchedulingDeliveries,
  type FreeBusyProvider,
  finalizePrivateMeetingTracks,
  type GitHubInstallationVerifier,
  type GitHubSyncSource,
  ingestBilingualTranscriptSegments,
  recordMeetingConsentEvent,
  supersedeDecision,
  uploadDocumentRevision,
} from "@kyron/database";
import { type OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import { buildApp } from "./app.ts";
import { selectAssistantTransport } from "./assistant-transport.ts";
import { createSupabaseAuthVerifier, type SupabaseAuthVerifier } from "./auth.ts";
import { createDiscordBot, createSchedulingCardTransport, loginDiscordBot } from "./discord-bot.ts";
import { createGitHubApp } from "./github-app.ts";
import { createGoogleCalendar } from "./google-calendar.ts";

interface LocalDbOptions {
  /** Keeps the data here between starts. */
  dataDir?: string;
  /** Adds sample calendars and a sample meeting request. */
  sampleCalendarSecret?: string;
  /** Adds sample repositories, which the real GitHub does not know. */
  sampleGitHub: boolean;
}

async function createLocalSeededDb({
  dataDir,
  sampleCalendarSecret,
  sampleGitHub,
}: LocalDbOptions) {
  const db = new PGlite(dataDir);
  await applyMigrations(db);
  const users = await db.query("SELECT 1 FROM users LIMIT 1");
  if (users.rows.length > 0) return db;
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-lead', 'lead@example.com', 'Mina Lead'),
      ('user-dev', 'dev@example.com', 'Arun Dev');

    INSERT INTO user_identities (id, user_id, provider, external_id, verified_at) VALUES
      ('id-1', 'user-lead', 'discord', 'disc-lead-1', now()),
      ('id-2', 'user-dev', 'discord', 'disc-dev-2', now());

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'ปรับระบบล็อกอินและแยกสิทธิ์ session ตามโครงการ'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Billing API', 'อัปเดตใบเสร็จและตรวจความพร้อมก่อนขึ้น production (ซิงก์ค้างเก่า)');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
      ('mem-2', 'ws-1', 'proj-beta', 'user-lead', 'owner'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-dev', 'member');

    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config) VALUES
      ('int-1', 'ws-1', 'proj-alpha', 'discord', ARRAY['chat_qa'], 'disconnected', '{}');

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
  `);
  if (sampleGitHub) {
    await db.exec(`
    INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config) VALUES
      ('int-2', 'ws-1', 'proj-alpha', 'github', ARRAY['repo_sync'], 'connected', '{}'),
      ('int-3', 'ws-1', 'proj-beta', 'github', ARRAY['repo_sync'], 'connected', '{}');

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
  }

  // Seed P4-01/02/03/04 documents, indexed passages, confirmed/superseded decision chain, and a draft decision.
  const alphaDoc1 = await uploadDocumentRevision(db, "user-lead", "proj-alpha", {
    title: "GitHub Sync Architecture",
    filename: "sync-architecture-v1.md",
    mimeType: "text/markdown",
    content: [
      "# GitHub Sync Architecture v1",
      "Initial rollout uses scheduled 5-minute polling so we can ship safely before webhook signing is ready.",
      "หมายเหตุฉบับ 1: ใช้ polling ทุก 5 นาทีชั่วคราวก่อนเปิดรับ signed webhook",
    ].join("\n\n"),
  });
  const alphaDoc2 = await uploadDocumentRevision(db, "user-lead", "proj-alpha", {
    documentId: alphaDoc1.documentId,
    title: "GitHub Sync Architecture",
    filename: "sync-architecture-v2.md",
    mimeType: "text/markdown",
    content: [
      "# GitHub Sync Architecture v2",
      "Switched to HMAC-SHA256 signed GitHub App webhooks with polling fallback to remove 5-minute staleness during release windows.",
      "สรุปฉบับ 2: เปลี่ยนจาก polling เป็น signed webhook พร้อม fallback เพื่อลดความล่าช้าช่วงตรวจรับปล่อยงาน",
    ].join("\n\n"),
  });

  const syncDraft = await createDecisionDraft(db, "user-lead", "proj-alpha", {
    decisionKey: "sync-transport",
    title: "GitHub sync transport",
    decision: "Use scheduled 5-minute polling",
    rationale: "Simpler initial setup before HMAC-SHA256 webhook verification was complete",
    alternatives: ["Signed GitHub App webhooks", "Manual refresh"],
    sourceLocators: [alphaDoc1.sourceLocator],
  });
  const syncRev1 = await confirmDecisionDraft(db, "user-lead", "proj-alpha", syncDraft.id, {
    reviewerId: "user-lead",
    effectiveAt: "2026-10-01T09:00:00.000Z",
  });
  await supersedeDecision(db, "user-lead", "proj-alpha", syncRev1.id, {
    title: "GitHub sync transport",
    decision: "Use signed GitHub App webhooks with polling fallback",
    rationale: "5-minute polling lag delayed API readiness verification during release windows",
    alternatives: ["1-minute polling", "Webhooks only without fallback"],
    sourceLocators: [alphaDoc2.sourceLocator, "https://github.com/Slow-Inc/Kyron/pull/101"],
    reviewerId: "user-lead",
    effectiveAt: "2026-11-15T10:30:00.000Z",
  });

  // Unconfirmed draft for demonstrating abstention (UNKNOWN) and manual confirmation guard.
  await createDecisionDraft(db, "user-lead", "proj-alpha", {
    decisionKey: "draft-log-retention",
    title: "Draft log retention window",
    decision: "Retain debug audit payloads for 14 days",
    rationale: "Draft proposal awaiting security review and source spec",
    alternatives: ["7 days", "30 days"],
    sourceLocators: [],
  });

  // Seed private doc + decision in proj-beta for cross-project ACL isolation demo.
  const betaDoc = await uploadDocumentRevision(db, "user-lead", "proj-beta", {
    title: "Beacon Billing Rounding Policy",
    filename: "billing-rounding-v1.md",
    mimeType: "text/markdown",
    content: "Beacon Billing rounds VAT invoices using half-even banker's rounding.",
  });
  const betaDraft = await createDecisionDraft(db, "user-lead", "proj-beta", {
    decisionKey: "billing-rounding",
    title: "VAT invoice rounding",
    decision: "Use half-even banker's rounding",
    rationale: "Matches accounting ledger reconciliation requirements",
    alternatives: ["Half-up rounding"],
    sourceLocators: [betaDoc.sourceLocator],
  });
  await confirmDecisionDraft(db, "user-lead", "proj-beta", betaDraft.id, {
    reviewerId: "user-lead",
    effectiveAt: "2026-11-01T09:00:00.000Z",
  });

  // Seed P6 scheduling demo data in proj-alpha only with sample calendars.
  if (sampleCalendarSecret) {
    await connectGoogleCalendar(
      db,
      "user-lead",
      {
        accountEmail: "lead@example.com",
        scopes: [
          "https://www.googleapis.com/auth/calendar.freebusy",
          "https://www.googleapis.com/auth/calendar.events",
        ],
        accessToken: "demo-lead-token",
      },
      sampleCalendarSecret,
    );
    await connectGoogleCalendar(
      db,
      "user-dev",
      {
        accountEmail: "dev@example.com",
        scopes: [
          "https://www.googleapis.com/auth/calendar.freebusy",
          "https://www.googleapis.com/auth/calendar.events",
        ],
        accessToken: "demo-dev-token",
      },
      sampleCalendarSecret,
    );
    const inTwoDays = (hour: number) => {
      const day = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      return new Date(day.setUTCHours(hour, 0, 0, 0)).toISOString();
    };
    const demoSched = await createSchedulingRequest(db, "user-lead", "proj-alpha", {
      title: "Architecture Sign-Off (Webhook Migration)",
      slotStart: inTwoDays(9),
      slotEnd: inTwoDays(10),
      participantIds: ["user-lead", "user-dev"],
      expiresAt: inTwoDays(9),
    });
    await enqueueSchedulingDeliveries(db, "user-lead", "proj-alpha", demoSched.id, [
      "web_inbox",
      "discord_card",
    ]);
  }

  // Seed Phase 5 demo meetings in proj-alpha (1 live_capture with consent+tracks+transcript+draft minutes, 1 manual_import).
  const liveMtg = await createMeetingSession(db, "user-lead", "proj-alpha", {
    title: "Architecture Weekly — Webhook Rollout",
    purpose: "Review webhook migration and draft sourced minutes",
    audience: "Atlas Auth members only",
    retentionDays: 30,
    stopControl: "Click Stop Recording or leave voice channel to revoke immediately",
    sourceKind: "live_capture",
    expectedParticipantIds: ["user-lead", "user-dev"],
  });
  await recordMeetingConsentEvent(db, "user-lead", "proj-alpha", liveMtg.id, {
    eventType: "grant",
  });
  await recordMeetingConsentEvent(db, "user-dev", "proj-alpha", liveMtg.id, {
    eventType: "grant",
  });
  await finalizePrivateMeetingTracks(db, "user-lead", "proj-alpha", liveMtg.id, {
    tracks: [
      { speakerUserId: "user-lead", startOffsetMs: 0, endOffsetMs: 12000, gapBeforeMs: 0 },
      { speakerUserId: "user-dev", startOffsetMs: 14000, endOffsetMs: 26000, gapBeforeMs: 2000 },
    ],
  });
  const demoSegs = await ingestBilingualTranscriptSegments(
    db,
    "user-lead",
    "proj-alpha",
    liveMtg.id,
    [
      {
        segmentKey: "demo-seg-1",
        language: "th",
        speakerUserId: "user-lead",
        speakerUncertain: false,
        startOffsetMs: 0,
        endOffsetMs: 12000,
        text: "สรุปว่าเราเปลี่ยนไปใช้ HMAC-SHA256 signed webhook พร้อม polling fallback ในรอบนี้",
        idempotencyKey: "demo-seed-seg-1",
      },
      {
        segmentKey: "demo-seg-2",
        language: "en",
        speakerUserId: null,
        speakerUncertain: true,
        startOffsetMs: 14000,
        endOffsetMs: 26000,
        text: "Confirmed — keep staging verification evidence before marking Ready.",
        idempotencyKey: "demo-seed-seg-2",
      },
    ],
  );
  await draftMeetingMinutes(db, "user-lead", "proj-alpha", liveMtg.id, {
    summary: "ยืนยันแผนเปิดใช้ signed webhook และคง polling fallback ช่วงปล่อยงาน",
    linkedDocumentLocators: [alphaDoc2.sourceLocator],
    linkedSegmentIds: demoSegs.map((s) => s.id),
    proposals: [
      {
        decisionKey: "webhook-dead-letter-queue",
        title: "Add webhook dead-letter queue",
        proposal: "Queue failed webhook deliveries for replay",
        rationale: "Improves resilience during API restarts",
        sourceLocators: [alphaDoc2.sourceLocator],
      },
      {
        decisionKey: "unverified-chat-idea",
        title: "Uncited brainstorm idea",
        proposal: "Try an experimental push protocol",
        rationale: "Mentioned briefly with no supporting doc",
        sourceLocators: [],
      },
    ],
  });
  await createMeetingSession(db, "user-lead", "proj-alpha", {
    title: "Customer Security Sync (Imported Notes)",
    purpose: "Archive manually imported meeting summary",
    audience: "Atlas Auth members",
    retentionDays: 90,
    stopControl: "Manual import (no live audio capture)",
    sourceKind: "manual_import",
    expectedParticipantIds: ["user-lead"],
  });

  return db;
}

function createLocalGroundedTransport(): OpenCodeSessionTransport {
  let seq = 0;
  return {
    async createSession() {
      return { id: `local-sess-${++seq}` };
    },
    async prompt({ text }) {
      const questionMatch = text.match(/Question:\s*(.+)$/);
      const question = (questionMatch?.[1] ?? "").toLowerCase();
      const citationLines = text
        .split("\n")
        .filter((line) => /^\[(decision|passage|github|feature|evidence):/.test(line));

      const findCitation = (prefix: string) => {
        const line = citationLines.find((item) => item.startsWith(`[${prefix}`));
        const match = line?.match(/^\[([^\]]+)\]/);
        return match?.[1] ?? null;
      };

      // Abstain cleanly when asking about draft-only / unconfirmed topics.
      if (
        question.includes("draft") ||
        question.includes("retention") ||
        question.includes("ร่าง")
      ) {
        return { text: "UNKNOWN" };
      }

      // Decision rationale questions (respecting asOf revision present in permitted citations).
      if (
        question.includes("sync-transport") ||
        question.includes("webhook") ||
        question.includes("polling") ||
        question.includes("มติ") ||
        question.includes("เหตุผล") ||
        question.includes("decision")
      ) {
        const decR1 = findCitation("decision:sync-transport:r1");
        const decR2 = findCitation("decision:sync-transport:r2");
        if (decR1 && !decR2) {
          return {
            text: `ณ ช่วงเวลานั้นทีมใช้ scheduled 5-minute polling เนื่องจากยังไม่พร้อมเปิดระบบยืนยันลายเซ็น webhook [${decR1}]`,
          };
        }
        if (decR2) {
          const passage = findCitation("passage:");
          const suffix = passage ? ` [${passage}]` : "";
          return {
            text: `ทีมเปลี่ยนจาก 5-minute polling เป็น signed GitHub App webhooks พร้อม polling fallback เพราะความล่าช้า 5 นาทีกระทบช่วงตรวจรับปล่อยงาน [${decR2}]${suffix}`,
          };
        }
        const anyDecision = findCitation("decision:");
        if (anyDecision) {
          return {
            text: `พบมติที่ยืนยันแล้วในโครงการนี้ [${anyDecision}]`,
          };
        }
        return { text: "UNKNOWN" };
      }

      const prMatch = question.match(/pr[\s#-]*(\d+)/);
      if (prMatch?.[1]) {
        const exactPr = findCitation(`github:pr-${prMatch[1]}`);
        if (exactPr) {
          return {
            text: `PR #${prMatch[1]} สถานะล่าสุดคือ merged แล้วตามหลักฐาน GitHub [${exactPr}]`,
          };
        }
      }

      const preferred =
        findCitation("github:pr-") ??
        findCitation("github:") ??
        findCitation("decision:") ??
        findCitation("passage:") ??
        findCitation("feature:") ??
        findCitation("evidence:");
      if (!preferred) {
        return { text: "UNKNOWN" };
      }
      return {
        text: `พบหลักฐานล่าสุดในโครงการนี้แล้ว (โหมดตัวอย่างในเครื่อง) [${preferred}]`,
      };
    },
    async abortSession() {
      return true;
    },
    async deleteSession() {},
  };
}

const SAMPLE_REPOSITORIES: Record<string, string> = {
  "Slow-Inc/Beacon": "repo-2",
  "Slow-Inc/Kyron": "repo-1",
};

function createLocalGitHubVerifier(isDev: boolean): GitHubInstallationVerifier {
  return async ({ fullName }) => {
    const repositoryId = isDev ? SAMPLE_REPOSITORIES[fullName] : undefined;
    if (!repositoryId) return { approved: false };
    return { approved: true, repository: { installationId: "1001", repositoryId, fullName } };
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

function connectGitHub(config: ApiConfig) {
  if (!config.GITHUB_APP_ID || !config.GITHUB_APP_PRIVATE_KEY_PATH) return undefined;
  try {
    const privateKey = createPrivateKey(readFileSync(config.GITHUB_APP_PRIVATE_KEY_PATH));
    if (privateKey.asymmetricKeyType === "rsa") {
      return createGitHubApp({ appId: config.GITHUB_APP_ID, privateKey });
    }
  } catch {
    // The reason may hold a part of the file, so it is not shown.
  }
  throw new ConfigError("API", [
    { field: "GITHUB_APP_PRIVATE_KEY_PATH", reason: "must be the path of an RSA private key" },
  ]);
}

function connectGoogle(config: ApiConfig) {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = config;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) return undefined;
  return createGoogleCalendar({
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    redirectUri: GOOGLE_REDIRECT_URI,
  });
}

async function main() {
  const config = parseApiConfig(process.env);
  const isDev = config.KYRON_ENV === "development";
  const calendarEncryptionSecret =
    config.KYRON_CALENDAR_ENCRYPTION_SECRET ??
    // Stays the same between starts, so calendars in a kept local database can still be read.
    (isDev
      ? createHash("sha256").update(`calendar:${config.KYRON_SESSION_SECRET}`).digest("hex")
      : undefined);
  const github = connectGitHub(config);
  const googleCalendar = connectGoogle(config);
  const sample = isDev ? "sample" : "off";
  const pgExecutor = config.DATABASE_URL ? createPostgresPoolExecutor(config.DATABASE_URL) : null;
  const db =
    pgExecutor ??
    (await createLocalSeededDb({
      dataDir: config.KYRON_LOCAL_DATA_DIR,
      sampleCalendarSecret: isDev && !googleCalendar ? calendarEncryptionSecret : undefined,
      sampleGitHub: isDev && !github,
    }));
  if (pgExecutor) {
    console.log("Connected to PostgreSQL (run `bun run db:migrate` to apply pending migrations).");
  }
  const createdEvents = new Map<string, string>();
  let evtSeq = 0;

  const freeBusyProvider: FreeBusyProvider = {
    async getBusyIntervals() {
      return { ok: true, busy: [] };
    },
  };
  const calendarBookingProvider: CalendarBookingProvider = {
    async findEventByBookingKey({ bookingKey }) {
      const eventId = createdEvents.get(bookingKey);
      return eventId ? { found: true, eventId } : { found: false };
    },
    async createEvent({ bookingKey }) {
      const existing = createdEvents.get(bookingKey);
      if (existing) return { eventId: existing };
      evtSeq += 1;
      const eventId = `demo-gcal-${evtSeq}`;
      createdEvents.set(bookingKey, eventId);
      return { eventId };
    },
  };

  let documentStorage: DocumentBlobStorage | undefined;
  if (config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) {
    documentStorage = createSupabaseDocumentStorage({
      supabaseUrl: config.SUPABASE_URL,
      serviceRoleKey: config.SUPABASE_SERVICE_ROLE_KEY,
      bucket: config.SUPABASE_STORAGE_BUCKET,
    });
    await documentStorage.ensurePrivateBucket?.();
    console.log(`Supabase private storage bucket ready: ${documentStorage.bucket}`);
  }

  let supabaseAuthVerifier: SupabaseAuthVerifier | undefined;
  if (config.SUPABASE_URL && config.SUPABASE_PUBLISHABLE_KEY) {
    supabaseAuthVerifier = createSupabaseAuthVerifier({
      supabaseUrl: config.SUPABASE_URL,
      publishableKey: config.SUPABASE_PUBLISHABLE_KEY,
    });
    console.log("Supabase Auth JWT verification enabled.");
  }

  // The web app and the Discord bot share one AI runtime and one quota for each person.
  const assistantTransport = selectAssistantTransport(config, createLocalGroundedTransport);
  const assistantQuota = new UsageQuotaTracker({ maxRuns: 30, windowMs: 60_000 });
  const token = config.DISCORD_BOT_TOKEN;
  const discord = token
    ? {
        token,
        bot: createDiscordBot({ db, transport: assistantTransport, quota: assistantQuota }),
      }
    : undefined;
  const app = buildApp(config, {
    db,
    sessionSecret: config.KYRON_SESSION_SECRET,
    calendarEncryptionSecret,
    githubWebhookSecret: config.GITHUB_WEBHOOK_SECRET,
    verifyGitHubInstallation: github?.verifyInstallation ?? createLocalGitHubVerifier(isDev),
    listGitHubRepositories:
      github?.listRepositories ??
      (isDev ? async () => Object.keys(SAMPLE_REPOSITORIES) : undefined),
    githubSyncSource: github?.syncSource ?? (isDev ? createLocalGitHubSyncSource() : undefined),
    googleCalendar,
    freeBusyProvider: googleCalendar?.freeBusyProvider ?? (isDev ? freeBusyProvider : undefined),
    calendarBookingProvider:
      googleCalendar?.bookingProvider ?? (isDev ? calendarBookingProvider : undefined),
    connections: () => ({
      assistant: config.OPENCODE_BASE_URL ? "live" : sample,
      discordBot: !discord ? "off" : discord.bot.isReady() ? "online" : "offline",
      github: github ? "live" : sample,
      googleCalendar: googleCalendar ? "live" : sample,
      temporaryData: !pgExecutor && !config.KYRON_LOCAL_DATA_DIR,
    }),
    schedulingCardTransport: createSchedulingCardTransport(db, discord?.bot),
    assistantTransport,
    assistantQuota,
    documentStorage,
    supabaseAuthVerifier,
  });
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
  console.log(`kyron-api listening on http://${config.API_HOST}:${config.API_PORT}`);
  if (pgExecutor || discord || config.KYRON_LOCAL_DATA_DIR) {
    const shutdown = async () => {
      await discord?.bot.destroy();
      await app.close();
      await db.close();
      process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  if (discord) await loginDiscordBot(discord.bot, discord.token);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error("kyron-api failed to start.");
  }
  process.exit(1);
});
