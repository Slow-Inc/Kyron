import type { ApiConfig } from "@kyron/config";
import {
  BindGitHubRepoRequestSchema,
  ConfirmDecisionRequestSchema,
  ConnectGoogleCalendarRequestSchema,
  type Connections,
  CorrectTranscriptSegmentRequestSchema,
  CreateApiPlanRequestSchema,
  CreateDecisionDraftRequestSchema,
  CreateFeatureRequestSchema,
  CreateMeetingSessionRequestSchema,
  CreateSchedulingRequestSchema,
  CreateTaskRequestSchema,
  DeleteItemQuerySchema,
  DeleteWorkItemQuerySchema,
  DeliverSchedulingCardsRequestSchema,
  DraftMeetingMinutesRequestSchema,
  FinalizeMeetingTracksRequestSchema,
  FindMutualAvailabilityRequestSchema,
  FinishGoogleConsentRequestSchema,
  GitHubActivityKindSchema,
  HealthResponseSchema,
  IngestTranscriptSegmentSchema,
  LinkIdentityRequestSchema,
  PROVIDER_CATALOG,
  ProgressScopeSchema,
  ProviderIdSchema,
  RecordMeetingConsentRequestSchema,
  RecordReadinessEvidenceRequestSchema,
  RescheduleRequestSchema,
  RespondSchedulingCardRequestSchema,
  ReviewMeetingMinutesRequestSchema,
  SaveTeamMemberRequestSchema,
  SupersedeDecisionRequestSchema,
  UpdateApiPlanRequestSchema,
  UpdateFeatureRequestSchema,
  UpdateTaskRequestSchema,
  UploadDocumentRevisionRequestSchema,
  UpsertIntegrationRequestSchema,
} from "@kyron/contracts";
import {
  AccessDeniedError,
  addTeamMember,
  assertActiveCalendarCredentials,
  assertApprovedGitHubRepoAccess,
  assignOrUpdateTeamMember,
  type BookingOptions,
  bindGitHubRepository,
  bookApprovedSchedulingRequest,
  buildDocumentStoragePath,
  type CalendarBookingProvider,
  CalendarUnavailableError,
  type CardDeliveryTransport,
  ConflictError,
  confirmDecisionDraft,
  connectGoogleCalendar,
  correctTranscriptSegment,
  createApiPlan,
  createDecisionDraft,
  createDiscordLinkCode,
  createFeature,
  createMeetingSession,
  createSchedulingRequest,
  createTask,
  type DocumentBlobStorage,
  deleteApiPlan,
  deleteFeature,
  deleteTask,
  deliverPendingSchedulingCards,
  disconnectProjectDiscordChannel,
  draftMeetingMinutes,
  enqueueSchedulingDeliveries,
  type FreeBusyProvider,
  finalizePrivateMeetingTracks,
  findMutualAvailability,
  findUserByEmail,
  type GitHubInstallationVerifier,
  type GitHubRepositoryLister,
  type GitHubSyncSource,
  getApiPlanReadiness,
  getCalendarConnectionStatus,
  getDocumentRevision,
  getMyWorkProjection,
  getProjectApiPlan,
  getProjectProgressProjection,
  handleMeetingSuggestionRequest,
  ingestBilingualTranscriptSegments,
  linkUserIdentity,
  listAccessibleProjects,
  listApprovedGitHubRepositories,
  listAvailableGitHubRepositories,
  listDocumentRevisions,
  listFailedOutboxEvents,
  listGitHubActivity,
  listProjectApiPlans,
  listProjectAuditEvents,
  listProjectDecisions,
  listProjectDiscordChannels,
  listProjectFeatures,
  listProjectMeetingHistory,
  listProjectTasks,
  listSchedulingRequests,
  listTeamAndIntegrationHealth,
  listUserIdentities,
  listUserSchedulingInbox,
  openUserAccount,
  reconcileGitHubWebhook,
  recordMeetingConsentEvent,
  recordReadinessEvidence,
  replayFailedOutboxEvent,
  rescheduleRequest,
  respondToSchedulingCard,
  reviewMeetingMinutes,
  revokeCalendarConnection,
  revokeDocumentRevision,
  revokeGitHubRepository,
  revokeTeamMember,
  type SqlExecutor,
  searchDocumentPassages,
  supersedeDecision,
  syncGitHubRepository,
  UncertainBookingError,
  unlinkUserIdentity,
  updateApiPlan,
  updateFeature,
  updateTask,
  uploadDocumentRevision,
  upsertProjectIntegration,
  ValidationError,
  verifyGitHubWebhookSignature,
} from "@kyron/database";
import { type OpenCodeSessionTransport, UsageQuotaTracker } from "@kyron/opencode-client";
import Fastify, { type FastifyInstance } from "fastify";
import { issueSessionToken, resolveRequestActor, type SupabaseAuthVerifier } from "./auth.ts";
import { createSchedulingCardTransport } from "./discord-bot.ts";
import { GitHubError, readPullRequestState } from "./github-app.ts";
import { ConsentError, type GoogleCalendar } from "./google-calendar.ts";
import { askKyron } from "./kyron-qa.ts";
import { getSeededWorkspace } from "./seed.ts";

export interface BuildAppOptions {
  db?: SqlExecutor;
  sessionSecret?: string;
  verifyGitHubInstallation?: GitHubInstallationVerifier;
  listGitHubRepositories?: GitHubRepositoryLister;
  githubSyncSource?: GitHubSyncSource;
  githubWebhookSecret?: string;
  calendarEncryptionSecret?: string;
  freeBusyProvider?: FreeBusyProvider;
  calendarBookingProvider?: CalendarBookingProvider;
  /** Real Google sign-in for calendars. With it, nobody can paste a token. */
  googleCalendar?: GoogleCalendar;
  schedulingCardTransport?: CardDeliveryTransport;
  assistantTransport?: OpenCodeSessionTransport;
  assistantQuota?: UsageQuotaTracker;
  documentStorage?: DocumentBlobStorage;
  supabaseAuthVerifier?: SupabaseAuthVerifier;
  clock?: () => Date;
  /** What is really connected. Asked each time, because the Discord bot comes and goes. */
  connections?: () => Connections;
}

const NOTHING_CONNECTED: Connections = {
  assistant: "off",
  discordBot: "off",
  github: "off",
  googleCalendar: "off",
  temporaryData: false,
};

function parsePositiveIntParam(raw: string | undefined, max: number): number | null | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) return null;
  return parsed;
}

export function buildApp(config: ApiConfig, options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = options.db;
  const sessionSecret = options.sessionSecret ?? config.KYRON_SESSION_SECRET;
  const calendarEncryptionSecret =
    options.calendarEncryptionSecret ?? config.KYRON_CALENDAR_ENCRYPTION_SECRET;
  const freeBusyProvider = options.freeBusyProvider;
  const calendarBookingProvider = options.calendarBookingProvider;
  const googleCalendar = options.googleCalendar;
  const clock = options.clock;
  const bookingOptions: BookingOptions | undefined =
    calendarEncryptionSecret && freeBusyProvider && calendarBookingProvider
      ? {
          encryptionSecret: calendarEncryptionSecret,
          freeBusyProvider,
          bookingProvider: calendarBookingProvider,
          refreshCalendarTokens: googleCalendar?.refresh,
          now: clock,
        }
      : undefined;
  const verifyGitHubInstallation = options.verifyGitHubInstallation;
  const githubSyncSource = options.githubSyncSource;
  const githubWebhookSecret = options.githubWebhookSecret;
  const assistantTransport = options.assistantTransport;
  const assistantQuota =
    options.assistantQuota ?? new UsageQuotaTracker({ maxRuns: 30, windowMs: 60_000 });
  const documentStorage = options.documentStorage;
  const supabaseAuthVerifier = options.supabaseAuthVerifier;
  const revisionStoragePath = (
    projectId: string,
    rev: { documentId: string; revisionNumber: number; filename: string },
  ) => buildDocumentStoragePath(projectId, rev.documentId, rev.revisionNumber, rev.filename);

  // Preserve raw bytes on webhook route so HMAC-SHA256 is verified against exact wire payload.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (request, body: Buffer, done) => {
      if (request.url.startsWith("/api/v1/webhooks/github")) {
        done(null, body);
        return;
      }
      try {
        done(null, body.length > 0 ? JSON.parse(body.toString("utf8")) : {});
      } catch (error) {
        done(error as Error);
      }
    },
  );

  // In development the web app may be open as localhost or as 127.0.0.1.
  const allowedOrigins = new Set([config.WEB_ORIGIN]);
  const webUrl = new URL(config.WEB_ORIGIN);
  const loopbackHosts = ["localhost", "127.0.0.1"];
  if (config.KYRON_ENV === "development" && loopbackHosts.includes(webUrl.hostname)) {
    const port = webUrl.port && `:${webUrl.port}`;
    for (const host of loopbackHosts) allowedOrigins.add(`${webUrl.protocol}//${host}${port}`);
  }

  app.addHook("onSend", async (request, reply, payload) => {
    const { origin } = request.headers;
    const allowOrigin = origin && allowedOrigins.has(origin) ? origin : config.WEB_ORIGIN;
    reply.header("access-control-allow-origin", allowOrigin);
    reply.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    reply.header(
      "access-control-allow-headers",
      "authorization, content-type, x-kyron-provider, x-kyron-external-id, x-kyron-provider-signature",
    );
    reply.header("vary", "Origin");
    return payload;
  });

  app.options("/*", async (_request, reply) => {
    return reply.code(204).send();
  });

  app.get("/health", async () => {
    return HealthResponseSchema.parse({
      status: "ok",
      service: "kyron-api",
      mode: "seeded",
      env: config.KYRON_ENV,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/v1/workspace/seed", async () => {
    return getSeededWorkspace();
  });

  app.get("/api/v1/providers", async () => {
    return { providers: PROVIDER_CATALOG };
  });

  app.post("/api/v1/auth/session", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    // Where people have passwords, their email alone must not open their account.
    const hasSampleAccounts = config.KYRON_ENV === "development" || config.KYRON_ENV === "test";
    if (!hasSampleAccounts || supabaseAuthVerifier) {
      return reply.code(403).send({ error: "Signing in by email alone is turned off here" });
    }
    const body = request.body as { email?: unknown } | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    if (!email) return reply.code(400).send({ error: "Email is required" });

    const user = await findUserByEmail(db, email);
    if (!user) return reply.code(401).send({ error: "Invalid credentials" });

    const token = issueSessionToken(user.id, sessionSecret);
    return { token, user };
  });

  app.post("/api/v1/auth/supabase/session", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!supabaseAuthVerifier) {
      return reply.code(503).send({ error: "Supabase Auth is not configured" });
    }
    const authHeader = request.headers.authorization;
    const body = request.body as { accessToken?: unknown } | null;
    const rawToken =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.slice("Bearer ".length).trim()
        : typeof body?.accessToken === "string"
          ? body.accessToken.trim()
          : "";
    if (!rawToken) {
      return reply.code(400).send({ error: "Supabase access token is required" });
    }

    const supaUser = await supabaseAuthVerifier.verifyAccessToken(rawToken);
    if (!supaUser) {
      return reply.code(401).send({ error: "Invalid or expired Supabase access token" });
    }

    // Supabase decides who may register. A new account sees no project until a manager adds it.
    const user = await openUserAccount(db, supaUser.email, supaUser.displayName);
    const token = issueSessionToken(user.id, sessionSecret);
    return { token, user };
  });

  app.post("/api/v1/identities/link", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (actor?.channel !== "web") {
      return reply.code(401).send({ error: "Web session required" });
    }

    const parsed = LinkIdentityRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid identity link payload" });
    }

    try {
      const identity = await linkUserIdentity(db, actor.userId, parsed.data);
      return reply.code(201).send({ identity });
    } catch (error) {
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/identities/discord/code", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (actor?.channel !== "web") {
      return reply.code(401).send({ error: "Web session required" });
    }
    if (!config.DISCORD_BOT_TOKEN) {
      return reply.code(503).send({ error: "Discord bot is not configured" });
    }
    return reply.code(201).send(await createDiscordLinkCode(db, actor.userId));
  });

  app.delete("/api/v1/identities/:provider/:externalId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (actor?.channel !== "web") {
      return reply.code(401).send({ error: "Web session required" });
    }

    const params = request.params as { provider?: string; externalId?: string };
    const provider = ProviderIdSchema.safeParse(params.provider);
    if (!provider.success || !params.externalId) {
      return reply.code(400).send({ error: "Invalid provider or externalId" });
    }

    const removed = await unlinkUserIdentity(db, actor.userId, provider.data, params.externalId);
    return { unlinked: removed };
  });

  app.get("/api/v1/identities", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    return { identities: await listUserIdentities(db, actor.userId) };
  });

  app.get("/api/v1/connections", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    return options.connections?.() ?? NOTHING_CONNECTED;
  });

  app.get("/api/v1/projects", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });

    const projects = await listAccessibleProjects(db, actor.userId);
    return { channel: actor.channel, projects };
  });

  app.get("/api/v1/projects/:projectId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });

    const params = request.params as { projectId?: string };
    if (!params.projectId) return reply.code(400).send({ error: "Missing projectId" });

    const projects = await listAccessibleProjects(db, actor.userId);
    const project = projects.find((item) => item.id === params.projectId);
    if (!project) return reply.code(403).send({ error: "Project access denied" });
    return { channel: actor.channel, project };
  });

  app.put("/api/v1/projects/:projectId/integrations", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });

    const params = request.params as { projectId?: string };
    if (!params.projectId) return reply.code(400).send({ error: "Missing projectId" });

    const parsed = UpsertIntegrationRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid integration payload" });
    }

    try {
      const integration = await upsertProjectIntegration(
        db,
        actor.userId,
        params.projectId,
        parsed.data,
      );
      return { integration };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/members/:targetUserId/revoke", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });

    const params = request.params as { projectId?: string; targetUserId?: string };
    if (!params.projectId || !params.targetUserId) {
      return reply.code(400).send({ error: "Missing projectId or targetUserId" });
    }

    try {
      // Same guards as /team/members/:targetUserId/revoke: owners and the last owner are protected.
      const revoked = await revokeTeamMember(
        db,
        actor.userId,
        params.projectId,
        params.targetUserId,
      );
      if (!revoked) return reply.code(403).send({ error: "Unable to revoke membership" });
      return { revoked: true };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/features", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const features = await listProjectFeatures(db, actor.userId, projectId);
      return { features };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/features", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = CreateFeatureRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid feature payload" });
    try {
      const feature = await createFeature(db, actor.userId, projectId, parsed.data);
      return reply.code(201).send({ feature });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/api/v1/projects/:projectId/features/:featureId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, featureId } = request.params as { projectId?: string; featureId?: string };
    if (!projectId || !featureId)
      return reply.code(400).send({ error: "Missing route parameters" });
    const parsed = UpdateFeatureRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid feature update payload" });
    try {
      const feature = await updateFeature(db, actor.userId, projectId, featureId, parsed.data);
      return { feature };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.delete("/api/v1/projects/:projectId/features/:featureId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, featureId } = request.params as { projectId?: string; featureId?: string };
    if (!projectId || !featureId)
      return reply.code(400).send({ error: "Missing route parameters" });
    const seen = DeleteWorkItemQuerySchema.safeParse(request.query);
    if (!seen.success) return reply.code(400).send({ error: "Invalid version or tasks" });
    try {
      const deleted = await deleteFeature(db, actor.userId, projectId, featureId, seen.data);
      if (!deleted) return reply.code(404).send({ error: "Feature not found" });
      return { deleted: true };
    } catch (error) {
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/tasks", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const tasks = await listProjectTasks(db, actor.userId, projectId);
      return { tasks };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/tasks", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = CreateTaskRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid task payload" });
    try {
      const task = await createTask(db, actor.userId, projectId, parsed.data);
      return reply.code(201).send({ task });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/api/v1/projects/:projectId/tasks/:taskId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, taskId } = request.params as { projectId?: string; taskId?: string };
    if (!projectId || !taskId) return reply.code(400).send({ error: "Missing route parameters" });
    const parsed = UpdateTaskRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid task update payload" });
    try {
      const task = await updateTask(db, actor.userId, projectId, taskId, parsed.data);
      return { task };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.delete("/api/v1/projects/:projectId/tasks/:taskId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, taskId } = request.params as { projectId?: string; taskId?: string };
    if (!projectId || !taskId) return reply.code(400).send({ error: "Missing route parameters" });
    const seen = DeleteWorkItemQuerySchema.safeParse(request.query);
    if (!seen.success) return reply.code(400).send({ error: "Invalid version or tasks" });
    try {
      const deleted = await deleteTask(db, actor.userId, projectId, taskId, seen.data);
      if (!deleted) return reply.code(404).send({ error: "Task not found" });
      return { deleted: true };
    } catch (error) {
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/api-plans", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const plans = await listProjectApiPlans(db, actor.userId, projectId);
      return { plans };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/api-plans/:planId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, planId } = request.params as { projectId?: string; planId?: string };
    if (!projectId || !planId) return reply.code(400).send({ error: "Missing route parameters" });
    try {
      const plan = await getProjectApiPlan(db, actor.userId, projectId, planId);
      if (!plan) return reply.code(404).send({ error: "API plan not found" });
      return { plan };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/api-plans", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = CreateApiPlanRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid API plan payload" });
    try {
      const plan = await createApiPlan(db, actor.userId, projectId, parsed.data);
      return reply.code(201).send({ plan });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/api/v1/projects/:projectId/api-plans/:planId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, planId } = request.params as { projectId?: string; planId?: string };
    if (!projectId || !planId) return reply.code(400).send({ error: "Missing route parameters" });
    const parsed = UpdateApiPlanRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid API plan update payload" });
    try {
      const plan = await updateApiPlan(db, actor.userId, projectId, planId, parsed.data);
      return { plan };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.delete("/api/v1/projects/:projectId/api-plans/:planId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, planId } = request.params as { projectId?: string; planId?: string };
    if (!projectId || !planId) return reply.code(400).send({ error: "Missing route parameters" });
    const seen = DeleteItemQuerySchema.safeParse(request.query);
    if (!seen.success) return reply.code(400).send({ error: "Invalid version" });
    try {
      const deleted = await deleteApiPlan(db, actor.userId, projectId, planId, seen.data);
      if (!deleted) return reply.code(404).send({ error: "API plan not found" });
      return { deleted: true };
    } catch (error) {
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/audit", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const events = await listProjectAuditEvents(db, actor.userId, projectId);
      return { events };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/outbox/failed", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId: string };
    try {
      return { events: await listFailedOutboxEvents(db, actor.userId, projectId) };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/outbox/:id/replay", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, id } = request.params as { projectId: string; id: string };
    try {
      const isReplayed = await replayFailedOutboxEvent(db, actor.userId, projectId, id);
      if (!isReplayed) return reply.code(404).send({ error: "No failed event with this id" });
      return { replayed: true };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/github/repositories", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const repositories = await listApprovedGitHubRepositories(db, actor.userId, projectId);
      return { repositories };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/github/repositories/available", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    if (!options.listGitHubRepositories) {
      return reply.code(503).send({ error: "GitHub is not configured" });
    }
    const { projectId } = request.params as { projectId: string };
    try {
      const repositories = await listAvailableGitHubRepositories(
        db,
        actor.userId,
        projectId,
        options.listGitHubRepositories,
      );
      return { repositories };
    } catch (error) {
      if (error instanceof GitHubError) return reply.code(502).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/discord/channels", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId: string };
    try {
      return { channels: await listProjectDiscordChannels(db, actor.userId, projectId) };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.delete("/api/v1/projects/:projectId/discord/channels/:channelId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, channelId } = request.params as { projectId: string; channelId: string };
    try {
      const removed = await disconnectProjectDiscordChannel(db, actor.userId, projectId, channelId);
      if (!removed) return reply.code(404).send({ error: "Channel is not connected" });
      return { disconnected: true };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/github/repositories", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = BindGitHubRepoRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid GitHub binding payload" });
    try {
      const repository = await bindGitHubRepository(
        db,
        actor.userId,
        projectId,
        parsed.data,
        verifyGitHubInstallation,
      );
      return reply.code(201).send({ repository });
    } catch (error) {
      if (error instanceof GitHubError) return reply.code(502).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/github/repositories/:bindingId/revoke",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, bindingId } = request.params as {
        projectId?: string;
        bindingId?: string;
      };
      if (!projectId || !bindingId)
        return reply.code(400).send({ error: "Missing route parameters" });
      try {
        const revoked = await revokeGitHubRepository(db, actor.userId, projectId, bindingId);
        if (!revoked) return reply.code(404).send({ error: "Repository binding not found" });
        return { revoked: true };
      } catch (error) {
        if (error instanceof AccessDeniedError)
          return reply.code(403).send({ error: error.message });
        throw error;
      }
    },
  );

  app.get(
    "/api/v1/projects/:projectId/github/repositories/:repositoryId/access",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, repositoryId } = request.params as {
        projectId?: string;
        repositoryId?: string;
      };
      if (!projectId || !repositoryId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      try {
        const repository = await assertApprovedGitHubRepoAccess(
          db,
          actor.userId,
          projectId,
          repositoryId,
        );
        return { repository };
      } catch (error) {
        if (error instanceof AccessDeniedError)
          return reply.code(403).send({ error: error.message });
        throw error;
      }
    },
  );

  app.post(
    "/api/v1/projects/:projectId/github/repositories/:repositoryId/sync",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      if (!githubSyncSource) {
        return reply.code(503).send({ error: "GitHub sync source not configured" });
      }
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, repositoryId } = request.params as {
        projectId?: string;
        repositoryId?: string;
      };
      if (!projectId || !repositoryId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      try {
        const result = await syncGitHubRepository(
          db,
          actor.userId,
          projectId,
          repositoryId,
          githubSyncSource,
        );
        return result;
      } catch (error) {
        if (error instanceof AccessDeniedError)
          return reply.code(403).send({ error: error.message });
        throw error;
      }
    },
  );

  app.get("/api/v1/projects/:projectId/github/activity", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });

    const query = request.query as {
      repositoryId?: string;
      kind?: string;
      page?: string;
      pageSize?: string;
    };
    let kind: "pr" | "issue" | "commit" | undefined;
    if (query.kind) {
      const parsedKind = GitHubActivityKindSchema.safeParse(query.kind);
      if (!parsedKind.success) return reply.code(400).send({ error: "Invalid activity kind" });
      kind = parsedKind.data;
    }

    const page = parsePositiveIntParam(query.page, 100_000);
    if (page === null) return reply.code(400).send({ error: "Invalid page parameter" });
    const pageSize = parsePositiveIntParam(query.pageSize, 100);
    if (pageSize === null) return reply.code(400).send({ error: "Invalid pageSize parameter" });

    try {
      const result = await listGitHubActivity(db, actor.userId, projectId, {
        repositoryId: query.repositoryId,
        kind,
        page,
        pageSize,
      });
      return result;
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/webhooks/github", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!githubWebhookSecret) {
      return reply.code(503).send({ error: "GitHub webhook secret not configured" });
    }

    const rawBody = Buffer.isBuffer(request.body)
      ? request.body
      : Buffer.from(typeof request.body === "string" ? request.body : "", "utf8");
    const signature = request.headers["x-hub-signature-256"];
    const deliveryId = request.headers["x-github-delivery"];
    const eventName = request.headers["x-github-event"];

    if (
      typeof signature !== "string" ||
      !verifyGitHubWebhookSignature(rawBody, signature, githubWebhookSecret)
    ) {
      return reply.code(401).send({ error: "Invalid webhook signature" });
    }
    if (typeof deliveryId !== "string" || !deliveryId.trim() || typeof eventName !== "string") {
      return reply.code(400).send({ error: "Missing GitHub delivery headers" });
    }
    if (eventName === "ping") {
      return reply.code(204).send();
    }
    if (eventName !== "pull_request" && eventName !== "issues") {
      return reply.code(200).send({ status: "ignored_event", event: eventName });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
    } catch {
      return reply.code(400).send({ error: "Invalid JSON payload" });
    }

    const installation = payload.installation as { id?: string | number } | undefined;
    const repository = payload.repository as { id?: string | number } | undefined;
    if (!installation?.id || !repository?.id) {
      return reply.code(400).send({ error: "Missing installation or repository ID" });
    }

    if (eventName === "pull_request") {
      const pr = payload.pull_request as
        | {
            id?: string | number;
            number?: number;
            title?: string;
            state?: string;
            merged?: boolean;
            draft?: boolean;
            html_url?: string;
            updated_at?: string;
            user?: { login?: string };
          }
        | undefined;
      if (!pr?.id || typeof pr.number !== "number" || !pr.title || !pr.html_url || !pr.updated_at) {
        return reply.code(400).send({ error: "Invalid pull_request payload" });
      }
      const state = readPullRequestState({ ...pr, state: pr.state ?? "open" });
      const result = await reconcileGitHubWebhook(db, {
        deliveryId: deliveryId.trim(),
        eventName,
        installationId: String(installation.id),
        repositoryId: String(repository.id),
        kind: "pr",
        item: {
          externalId: `pr-${pr.number}`,
          number: pr.number,
          title: pr.title,
          state,
          author: pr.user?.login ?? "unknown",
          url: pr.html_url,
          sourceUpdatedAt: pr.updated_at,
        },
      });
      return result;
    }

    const issue = payload.issue as
      | {
          id?: string | number;
          number?: number;
          title?: string;
          state?: string;
          html_url?: string;
          updated_at?: string;
          user?: { login?: string };
        }
      | undefined;
    if (
      !issue?.id ||
      typeof issue.number !== "number" ||
      !issue.title ||
      !issue.html_url ||
      !issue.updated_at
    ) {
      return reply.code(400).send({ error: "Invalid issues payload" });
    }
    const result = await reconcileGitHubWebhook(db, {
      deliveryId: deliveryId.trim(),
      eventName,
      installationId: String(installation.id),
      repositoryId: String(repository.id),
      kind: "issue",
      item: {
        externalId: `issue-${issue.number}`,
        number: issue.number,
        title: issue.title,
        state: issue.state ?? "open",
        author: issue.user?.login ?? "unknown",
        url: issue.html_url,
        sourceUpdatedAt: issue.updated_at,
      },
    });
    return result;
  });

  app.post("/api/v1/projects/:projectId/api-plans/:planId/evidence", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, planId } = request.params as { projectId?: string; planId?: string };
    if (!projectId || !planId) return reply.code(400).send({ error: "Missing route parameters" });
    const parsed = RecordReadinessEvidenceRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid evidence payload" });
    try {
      const evidence = await recordReadinessEvidence(
        db,
        actor.userId,
        projectId,
        planId,
        parsed.data,
      );
      return reply.code(201).send({ evidence });
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/api-plans/:planId/readiness", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, planId } = request.params as { projectId?: string; planId?: string };
    if (!projectId || !planId) return reply.code(400).send({ error: "Missing route parameters" });
    try {
      const report = await getApiPlanReadiness(db, actor.userId, projectId, planId);
      return report;
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/progress", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });

    const query = request.query as { scope?: string };
    let scope: "all_tasks" | "top_level_only" = "all_tasks";
    if (query.scope) {
      const parsedScope = ProgressScopeSchema.safeParse(query.scope);
      if (!parsedScope.success) return reply.code(400).send({ error: "Invalid progress scope" });
      scope = parsedScope.data;
    }

    try {
      const projection = await getProjectProgressProjection(db, actor.userId, projectId, { scope });
      return projection;
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/kyron/ask", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!assistantTransport) {
      return reply.code(503).send({ error: "KYRON assistant transport not configured" });
    }
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });

    const body = request.body as {
      question?: unknown;
      conversationId?: unknown;
      audienceUserIds?: unknown;
      asOf?: unknown;
      decisionKey?: unknown;
    } | null;
    const question = typeof body?.question === "string" ? body.question.trim() : "";
    if (!question) return reply.code(400).send({ error: "Question is required" });
    const conversationId =
      typeof body?.conversationId === "string" && body.conversationId.trim()
        ? body.conversationId.trim()
        : `${actor.channel}:${actor.userId}`;
    const audienceUserIds = Array.isArray(body?.audienceUserIds)
      ? body.audienceUserIds.filter((item): item is string => typeof item === "string")
      : undefined;
    const rawAsOf = body?.asOf;
    let asOf: string | undefined;
    if (rawAsOf !== undefined && rawAsOf !== null && rawAsOf !== "") {
      if (
        typeof rawAsOf !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
          rawAsOf.trim(),
        ) ||
        Number.isNaN(Date.parse(rawAsOf.trim()))
      ) {
        return reply.code(400).send({ error: "Invalid asOf ISO-8601 datetime" });
      }
      asOf = new Date(rawAsOf.trim()).toISOString();
    }
    const decisionKey =
      typeof body?.decisionKey === "string" && body.decisionKey.trim()
        ? body.decisionKey.trim()
        : undefined;

    // A reader who closes the page should not leave a model run going.
    const readerLeft = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished) readerLeft.abort();
    });
    // The reader may have left while the sign-in was being checked.
    if (reply.raw.destroyed) readerLeft.abort();

    const result = await askKyron({
      db,
      transport: assistantTransport,
      quota: assistantQuota,
      actorUserId: actor.userId,
      projectId,
      conversationId,
      question,
      channel: actor.channel === "web" ? "web" : "shared",
      asOf,
      decisionKey,
      audienceUserIds,
      signal: readerLeft.signal,
    });

    if (result.status === "withheld_private") {
      return reply.code(403).send(result);
    }
    if (result.status === "rejected" && result.code === "quota_exceeded") {
      return reply.code(429).send(result);
    }
    return result;
  });

  app.get("/api/v1/projects/:projectId/documents/search", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const query = request.query as { q?: unknown; documentId?: unknown; limit?: unknown };
    if (typeof query.q !== "string" || !query.q.trim()) {
      return reply.code(400).send({ error: "Search query parameter 'q' is required" });
    }
    const q = query.q.trim();
    if (query.documentId !== undefined && typeof query.documentId !== "string") {
      return reply.code(400).send({ error: "Invalid documentId parameter" });
    }
    if (query.limit !== undefined && typeof query.limit !== "string") {
      return reply.code(400).send({ error: "Invalid limit parameter" });
    }
    const parsedLimit =
      query.limit === undefined ? undefined : parsePositiveIntParam(query.limit, 50);
    if (query.limit !== undefined && parsedLimit === null) {
      return reply.code(400).send({ error: "Invalid limit parameter" });
    }
    try {
      const results = await searchDocumentPassages(db, actor.userId, projectId, {
        query: q,
        documentId: query.documentId?.trim() || undefined,
        limit: parsedLimit ?? undefined,
      });
      return results;
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/documents/revisions", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = UploadDocumentRevisionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid document upload payload" });
    try {
      const revision = await uploadDocumentRevision(db, actor.userId, projectId, parsed.data);
      if (documentStorage) {
        const storagePath = buildDocumentStoragePath(
          projectId,
          revision.documentId,
          revision.revisionNumber,
          revision.filename,
        );
        try {
          await documentStorage.uploadObject({
            path: storagePath,
            content: Buffer.from(parsed.data.content, "utf8"),
            mimeType: revision.mimeType,
          });
        } catch (storageError) {
          await revokeDocumentRevision(db, actor.userId, projectId, revision.id).catch(() => {});
          throw storageError;
        }
      }
      return reply.code(201).send({ revision });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/documents/revisions", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const query = request.query as { documentId?: unknown };
    if (query.documentId !== undefined && typeof query.documentId !== "string") {
      return reply.code(400).send({ error: "Invalid documentId parameter" });
    }
    try {
      const revisions = await listDocumentRevisions(
        db,
        actor.userId,
        projectId,
        query.documentId?.trim() || undefined,
      );
      return { revisions };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/documents/revisions/:revisionId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, revisionId } = request.params as {
      projectId?: string;
      revisionId?: string;
    };
    if (!projectId || !revisionId) {
      return reply.code(400).send({ error: "Missing route parameters" });
    }
    try {
      const revision = await getDocumentRevision(db, actor.userId, projectId, revisionId);
      return { revision };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get(
    "/api/v1/projects/:projectId/documents/revisions/:revisionId/signed-url",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      if (!documentStorage) {
        return reply.code(503).send({ error: "Document object storage not configured" });
      }
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, revisionId } = request.params as {
        projectId?: string;
        revisionId?: string;
      };
      if (!projectId || !revisionId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      try {
        // Enforce PostgreSQL RLS & active status BEFORE issuing any signed URL.
        const revision = await getDocumentRevision(db, actor.userId, projectId, revisionId);
        const path = buildDocumentStoragePath(
          projectId,
          revision.documentId,
          revision.revisionNumber,
          revision.filename,
        );
        const signed = await documentStorage.createSignedUrl({ path, expiresInSeconds: 300 });
        return {
          signedUrl: signed.signedUrl,
          expiresAt: signed.expiresAt,
          bucket: documentStorage.bucket,
          path,
          sourceLocator: revision.sourceLocator,
        };
      } catch (error) {
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post(
    "/api/v1/projects/:projectId/documents/revisions/:revisionId/revoke",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, revisionId } = request.params as {
        projectId?: string;
        revisionId?: string;
      };
      if (!projectId || !revisionId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      try {
        let storagePath: string | null = null;
        if (documentStorage) {
          try {
            const rev = await getDocumentRevision(db, actor.userId, projectId, revisionId);
            storagePath = buildDocumentStoragePath(
              projectId,
              rev.documentId,
              rev.revisionNumber,
              rev.filename,
            );
          } catch {
            // Let revokeDocumentRevision enforce exact editor/404/403 semantics.
          }
        }
        const revoked = await revokeDocumentRevision(db, actor.userId, projectId, revisionId);
        if (!revoked) return reply.code(404).send({ error: "Revision not found" });
        if (documentStorage && storagePath) {
          await documentStorage.deleteObject({ path: storagePath }).catch(() => {});
        }
        return { revoked: true };
      } catch (error) {
        if (error instanceof AccessDeniedError)
          return reply.code(403).send({ error: error.message });
        throw error;
      }
    },
  );

  app.get("/api/v1/projects/:projectId/decisions", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const query = request.query as { decisionKey?: unknown; includeDrafts?: unknown };
    if (query.decisionKey !== undefined && typeof query.decisionKey !== "string") {
      return reply.code(400).send({ error: "Invalid decisionKey parameter" });
    }
    if (query.includeDrafts !== undefined && typeof query.includeDrafts !== "string") {
      return reply.code(400).send({ error: "Invalid includeDrafts parameter" });
    }
    try {
      const decisions = await listProjectDecisions(db, actor.userId, projectId, {
        decisionKey: query.decisionKey?.trim() || undefined,
        includeDrafts: query.includeDrafts !== "false",
      });
      return { decisions };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/decisions", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = CreateDecisionDraftRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid decision draft payload" });
    try {
      const decision = await createDecisionDraft(db, actor.userId, projectId, parsed.data);
      return reply.code(201).send({ decision });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/decisions/:decisionId/confirm", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, decisionId } = request.params as {
      projectId?: string;
      decisionId?: string;
    };
    if (!projectId || !decisionId) {
      return reply.code(400).send({ error: "Missing route parameters" });
    }
    const parsed = ConfirmDecisionRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid confirm decision payload" });
    }
    try {
      const decision = await confirmDecisionDraft(
        db,
        actor.userId,
        projectId,
        decisionId,
        parsed.data,
      );
      return { decision };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) {
        return reply.code(403).send({ error: error.message });
      }
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/decisions/:decisionId/supersede",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, decisionId } = request.params as {
        projectId?: string;
        decisionId?: string;
      };
      if (!projectId || !decisionId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      const parsed = SupersedeDecisionRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid supersede decision payload" });
      }
      try {
        const result = await supersedeDecision(
          db,
          actor.userId,
          projectId,
          decisionId,
          parsed.data,
        );
        return reply.code(201).send(result);
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post("/api/v1/calendar/google/start", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!googleCalendar || !calendarEncryptionSecret) {
      return reply.code(503).send({ error: "Google Calendar is not configured" });
    }
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    return { url: googleCalendar.begin(actor.userId) };
  });

  // The web app sends Google's answer here with the reader's own session. An answer that belongs to
  // somebody else is refused, so nobody can be led to connect their calendar to another account.
  app.post("/api/v1/calendar/google/finish", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!googleCalendar || !calendarEncryptionSecret) {
      return reply.code(503).send({ error: "Google Calendar is not configured" });
    }
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const parsed = FinishGoogleConsentRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid Google answer" });
    try {
      const consent = await googleCalendar.finish(actor.userId, parsed.data);
      const { connection, replaced } = await connectGoogleCalendar(
        db,
        actor.userId,
        consent,
        calendarEncryptionSecret,
      );
      // The new connection is saved, so a failure at Google changes nothing about it. Somebody who
      // connects the old account again in this very moment loses that access and connects once more.
      if (replaced) await googleCalendar.revoke(replaced);
      return reply.code(201).send({ connection });
    } catch (error) {
      if (error instanceof ConsentError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/calendar/google/connect", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (googleCalendar) {
      return reply.code(409).send({ error: "Connect the calendar through Google" });
    }
    if (!calendarEncryptionSecret) {
      return reply.code(503).send({ error: "Calendar encryption secret not configured" });
    }
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const parsed = ConnectGoogleCalendarRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid Google Calendar connection payload" });
    }
    try {
      const { connection } = await connectGoogleCalendar(
        db,
        actor.userId,
        parsed.data,
        calendarEncryptionSecret,
      );
      return reply.code(201).send({ connection });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/calendar/google/status", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const connection = await getCalendarConnectionStatus(db, actor.userId, "google_calendar");
    return { connection };
  });

  app.get("/api/v1/calendar/google/read-check", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!calendarEncryptionSecret) {
      return reply.code(503).send({ error: "Calendar encryption secret not configured" });
    }
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    try {
      const active = await assertActiveCalendarCredentials(
        db,
        actor.userId,
        calendarEncryptionSecret,
        "google_calendar",
        googleCalendar?.refresh,
        clock,
        true,
      );
      return {
        canReadFreeBusy: true,
        accountEmail: active.connection.accountEmail,
        scopes: active.connection.scopes,
      };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      if (error instanceof CalendarUnavailableError) {
        return reply.code(502).send({ error: "Google Calendar could not be reached" });
      }
      throw error;
    }
  });

  app.post("/api/v1/calendar/google/revoke", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const active =
      googleCalendar && calendarEncryptionSecret
        ? await assertActiveCalendarCredentials(db, actor.userId, calendarEncryptionSecret).catch(
            () => null,
          )
        : null;
    const revoked = await revokeCalendarConnection(db, actor.userId, "google_calendar");
    if (!revoked) return reply.code(404).send({ error: "No active Google Calendar connection" });
    if (!googleCalendar) return { revoked: true };
    // KYRON's copy is gone already, so a failure at Google leaves nothing usable here.
    const revokedAtGoogle = active !== null && (await googleCalendar.revoke(active.tokens));
    return { revoked: true, revokedAtGoogle };
  });

  app.post("/api/v1/projects/:projectId/scheduling/availability", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    if (!calendarEncryptionSecret) {
      return reply.code(503).send({ error: "Calendar encryption secret not configured" });
    }
    if (!freeBusyProvider) {
      return reply.code(503).send({ error: "Free/busy provider not configured" });
    }
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = FindMutualAvailabilityRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid mutual availability payload" });
    }
    try {
      const result = await findMutualAvailability(db, actor.userId, projectId, parsed.data, {
        encryptionSecret: calendarEncryptionSecret,
        freeBusyProvider,
        refreshCalendarTokens: googleCalendar?.refresh,
        now: clock,
      });
      return result;
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/scheduling/requests", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = CreateSchedulingRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid scheduling request payload" });
    }
    try {
      const created = await createSchedulingRequest(db, actor.userId, projectId, parsed.data, {
        now: clock ?? (() => new Date()),
      });
      return reply.code(201).send({ request: created });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/scheduling/requests", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const requests = await listSchedulingRequests(db, actor.userId, projectId);
      return { requests };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/scheduling/requests/:requestId/respond",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, requestId } = request.params as {
        projectId?: string;
        requestId?: string;
      };
      if (!projectId || !requestId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      const parsed = RespondSchedulingCardRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid scheduling card response payload" });
      }
      try {
        const result = await respondToSchedulingCard(
          db,
          actor.userId,
          projectId,
          requestId,
          parsed.data,
          clock ? { now: clock } : undefined,
        );
        return result;
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post(
    "/api/v1/projects/:projectId/scheduling/requests/:requestId/reschedule",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, requestId } = request.params as { projectId: string; requestId: string };
      const parsed = RescheduleRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid new meeting time" });
      }
      try {
        return {
          request: await rescheduleRequest(
            db,
            actor.userId,
            projectId,
            requestId,
            parsed.data,
            clock,
            bookingOptions,
          ),
        };
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        if (error instanceof UncertainBookingError) {
          return reply.code(502).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post(
    "/api/v1/projects/:projectId/scheduling/requests/:requestId/book",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      if (!calendarEncryptionSecret) {
        return reply.code(503).send({ error: "Calendar encryption secret not configured" });
      }
      if (!bookingOptions) {
        return reply.code(503).send({ error: "Calendar booking providers not configured" });
      }
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, requestId } = request.params as {
        projectId?: string;
        requestId?: string;
      };
      if (!projectId || !requestId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      try {
        const result = await bookApprovedSchedulingRequest(
          db,
          actor.userId,
          projectId,
          requestId,
          bookingOptions,
        );
        if (result.outcome === "conflict" || result.outcome === "calendar_unavailable") {
          return reply.code(409).send(result);
        }
        if (result.outcome === "booked") {
          return reply.code(201).send(result);
        }
        return reply.code(200).send(result);
      } catch (error) {
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        if (error instanceof UncertainBookingError) {
          return reply.code(502).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.get("/api/v1/inbox/scheduling", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const query = request.query as { projectId?: unknown };
    if (query.projectId !== undefined && typeof query.projectId !== "string") {
      return reply.code(400).send({ error: "Invalid projectId parameter" });
    }
    const items = await listUserSchedulingInbox(db, actor.userId, {
      projectId: query.projectId?.trim() || undefined,
    });
    return { items };
  });

  app.post(
    "/api/v1/projects/:projectId/scheduling/requests/:requestId/deliver",
    async (request, reply) => {
      if (!db) {
        return reply.code(503).send({ error: "Database not configured" });
      }
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, requestId } = request.params as {
        projectId?: string;
        requestId?: string;
      };
      if (!projectId || !requestId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      const parsedBody = DeliverSchedulingCardsRequestSchema.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send({ error: "Invalid scheduling delivery channels payload" });
      }
      try {
        await enqueueSchedulingDeliveries(
          db,
          actor.userId,
          projectId,
          requestId,
          parsedBody.data.channels,
        );
        const result = await deliverPendingSchedulingCards(
          db,
          actor.userId,
          projectId,
          // Without the Discord bot, cards still reach the inbox on the web.
          options.schedulingCardTransport ?? createSchedulingCardTransport(db, undefined),
          { requestId },
        );
        return result;
      } catch (error) {
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.get("/api/v1/my-work", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const query = request.query as { projectId?: unknown };
    if (query.projectId !== undefined && typeof query.projectId !== "string") {
      return reply.code(400).send({ error: "Invalid projectId parameter" });
    }
    try {
      const myWork = await getMyWorkProjection(db, actor.userId, {
        projectId: query.projectId?.trim() || undefined,
      });
      return myWork;
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/team/admin", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const overview = await listTeamAndIntegrationHealth(db, actor.userId, projectId);
      return overview;
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/team/members", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = SaveTeamMemberRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid team member assignment payload" });
    }
    try {
      const member =
        "email" in parsed.data
          ? await addTeamMember(db, actor.userId, projectId, parsed.data)
          : await assignOrUpdateTeamMember(db, actor.userId, projectId, parsed.data);
      return reply.code(201).send({ member });
    } catch (error) {
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/team/members/:targetUserId/revoke",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, targetUserId } = request.params as {
        projectId?: string;
        targetUserId?: string;
      };
      if (!projectId || !targetUserId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      try {
        const revoked = await revokeTeamMember(db, actor.userId, projectId, targetUserId);
        if (!revoked) return reply.code(404).send({ error: "Active membership not found" });
        return { revoked: true };
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post("/api/v1/projects/:projectId/meetings", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const parsed = CreateMeetingSessionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid meeting session payload" });
    try {
      const meeting = await createMeetingSession(db, actor.userId, projectId, parsed.data);
      return reply.code(201).send({ meeting });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/meetings", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    try {
      const history = await listProjectMeetingHistory(db, actor.userId, projectId);
      return { history };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/v1/projects/:projectId/meetings/:meetingId/consent", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, meetingId } = request.params as { projectId?: string; meetingId?: string };
    if (!projectId || !meetingId)
      return reply.code(400).send({ error: "Missing route parameters" });
    const parsed = RecordMeetingConsentRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid consent event payload" });
    try {
      const meeting = await recordMeetingConsentEvent(
        db,
        actor.userId,
        projectId,
        meetingId,
        parsed.data,
      );
      return { meeting };
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/meetings/:meetingId/tracks/finalize",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, meetingId } = request.params as { projectId?: string; meetingId?: string };
      if (!projectId || !meetingId)
        return reply.code(400).send({ error: "Missing route parameters" });
      const parsed = FinalizeMeetingTracksRequestSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid tracks payload" });
      try {
        const result = await finalizePrivateMeetingTracks(
          db,
          actor.userId,
          projectId,
          meetingId,
          parsed.data,
        );
        return result;
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError)
          return reply.code(403).send({ error: error.message });
        throw error;
      }
    },
  );

  app.post("/api/v1/projects/:projectId/meetings/:meetingId/transcript", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, meetingId } = request.params as { projectId?: string; meetingId?: string };
    if (!projectId || !meetingId)
      return reply.code(400).send({ error: "Missing route parameters" });
    const body = request.body as { segments?: unknown } | null;
    const rawSegments = Array.isArray(body?.segments) ? body.segments : [];
    const parsedSegments = [];
    for (const seg of rawSegments) {
      const parsed = IngestTranscriptSegmentSchema.safeParse(seg);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid transcript segment" });
      parsedSegments.push(parsed.data);
    }
    if (parsedSegments.length === 0) {
      return reply.code(400).send({ error: "At least one transcript segment is required" });
    }
    try {
      const segments = await ingestBilingualTranscriptSegments(
        db,
        actor.userId,
        projectId,
        meetingId,
        parsedSegments,
      );
      return reply.code(201).send({ segments });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.patch(
    "/api/v1/projects/:projectId/meetings/:meetingId/transcript",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, meetingId } = request.params as { projectId?: string; meetingId?: string };
      if (!projectId || !meetingId)
        return reply.code(400).send({ error: "Missing route parameters" });
      const parsed = CorrectTranscriptSegmentRequestSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid correction payload" });
      try {
        const segment = await correctTranscriptSegment(
          db,
          actor.userId,
          projectId,
          meetingId,
          parsed.data,
        );
        return { segment };
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError)
          return reply.code(403).send({ error: error.message });
        throw error;
      }
    },
  );

  app.post("/api/v1/projects/:projectId/meetings/:meetingId/minutes", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, meetingId } = request.params as { projectId?: string; meetingId?: string };
    if (!projectId || !meetingId)
      return reply.code(400).send({ error: "Missing route parameters" });
    const parsed = DraftMeetingMinutesRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid draft minutes payload" });
    try {
      const minutes = await draftMeetingMinutes(
        db,
        actor.userId,
        projectId,
        meetingId,
        parsed.data,
      );
      return reply.code(201).send({ minutes });
    } catch (error) {
      if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/meetings/minutes/:minutesId/review",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
      if (!actor) return reply.code(401).send({ error: "Authentication required" });
      const { projectId, minutesId } = request.params as {
        projectId?: string;
        minutesId?: string;
      };
      if (!projectId || !minutesId) {
        return reply.code(400).send({ error: "Missing route parameters" });
      }
      const parsed = ReviewMeetingMinutesRequestSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid review payload" });
      try {
        // Pre-resolve the exact storage path before retract/expire revokes the active document revision.
        let preRevokeStoragePath: string | null = null;
        if (
          documentStorage &&
          (parsed.data.action === "retract" || parsed.data.action === "expire")
        ) {
          try {
            const history = await listProjectMeetingHistory(db, actor.userId, projectId);
            const targetMinutes = history.flatMap((h) => h.minutes).find((m) => m.id === minutesId);
            if (targetMinutes?.publishedDocumentRevisionId) {
              const rev = await getDocumentRevision(
                db,
                actor.userId,
                projectId,
                targetMinutes.publishedDocumentRevisionId,
              );
              preRevokeStoragePath = revisionStoragePath(projectId, rev);
            }
          } catch {
            // Let reviewMeetingMinutes enforce exact status/auth errors.
          }
        }

        const minutes = await reviewMeetingMinutes(
          db,
          actor.userId,
          projectId,
          minutesId,
          parsed.data,
        );
        if (documentStorage && minutes.publishedDocumentRevisionId) {
          if (parsed.data.action === "publish") {
            const rev = await getDocumentRevision(
              db,
              actor.userId,
              projectId,
              minutes.publishedDocumentRevisionId,
            );
            const storagePath = revisionStoragePath(projectId, rev);
            try {
              await documentStorage.uploadObject({
                path: storagePath,
                content: Buffer.from(rev.content, "utf8"),
                mimeType: rev.mimeType,
              });
            } catch (storageError) {
              await reviewMeetingMinutes(db, actor.userId, projectId, minutesId, {
                action: "retract",
                reviewerId: actor.userId,
              }).catch(() => {});
              throw storageError;
            }
          } else if (
            (parsed.data.action === "retract" || parsed.data.action === "expire") &&
            preRevokeStoragePath
          ) {
            await documentStorage.deleteObject({ path: preRevokeStoragePath }).catch(() => {});
          }
        }
        return { minutes };
      } catch (error) {
        if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
        if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
        if (error instanceof AccessDeniedError) {
          return reply.code(403).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post("/api/v1/projects/:projectId/meetings/suggest", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret, supabaseAuthVerifier);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId } = request.params as { projectId?: string };
    if (!projectId) return reply.code(400).send({ error: "Missing projectId" });
    const body = request.body as { message?: unknown; botMentioned?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message : "";
    const botMentioned = body?.botMentioned === true;
    try {
      return await handleMeetingSuggestionRequest(db, actor.userId, projectId, {
        message,
        botMentioned,
      });
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  return app;
}
