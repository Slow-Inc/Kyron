import { randomBytes } from "node:crypto";
import type { ApiConfig } from "@kyron/config";
import {
  BindGitHubRepoRequestSchema,
  CreateApiPlanRequestSchema,
  CreateFeatureRequestSchema,
  CreateTaskRequestSchema,
  GitHubActivityKindSchema,
  HealthResponseSchema,
  LinkIdentityRequestSchema,
  PROVIDER_CATALOG,
  ProviderIdSchema,
  UpdateApiPlanRequestSchema,
  UpdateFeatureRequestSchema,
  UpdateTaskRequestSchema,
  UpsertIntegrationRequestSchema,
} from "@kyron/contracts";
import {
  AccessDeniedError,
  assertApprovedGitHubRepoAccess,
  bindGitHubRepository,
  ConflictError,
  createApiPlan,
  createFeature,
  createTask,
  deleteApiPlan,
  deleteFeature,
  deleteTask,
  findUserByEmail,
  type GitHubInstallationVerifier,
  type GitHubSyncSource,
  getProjectApiPlan,
  linkUserIdentity,
  listAccessibleProjects,
  listApprovedGitHubRepositories,
  listGitHubActivity,
  listProjectApiPlans,
  listProjectAuditEvents,
  listProjectFeatures,
  listProjectTasks,
  revokeGitHubRepository,
  revokeProjectMembership,
  type SqlExecutor,
  syncGitHubRepository,
  unlinkUserIdentity,
  updateApiPlan,
  updateFeature,
  updateTask,
  upsertProjectIntegration,
  ValidationError,
} from "@kyron/database";
import Fastify, { type FastifyInstance } from "fastify";
import { issueSessionToken, resolveRequestActor } from "./auth.ts";
import { getSeededWorkspace } from "./seed.ts";

export interface BuildAppOptions {
  db?: SqlExecutor;
  sessionSecret?: string;
  verifyGitHubInstallation?: GitHubInstallationVerifier;
  githubSyncSource?: GitHubSyncSource;
}

export function buildApp(config: ApiConfig, options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = options.db;
  const sessionSecret = options.sessionSecret ?? randomBytes(32).toString("hex");
  const verifyGitHubInstallation = options.verifyGitHubInstallation;
  const githubSyncSource = options.githubSyncSource;

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("access-control-allow-origin", config.WEB_ORIGIN);
    reply.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    reply.header(
      "access-control-allow-headers",
      "authorization, content-type, x-kyron-provider, x-kyron-external-id",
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
    const body = request.body as { email?: unknown } | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    if (!email) return reply.code(400).send({ error: "Email is required" });

    const user = await findUserByEmail(db, email);
    if (!user) return reply.code(401).send({ error: "Invalid credentials" });

    const token = issueSessionToken(user.id, sessionSecret);
    return { token, user };
  });

  app.post("/api/v1/identities/link", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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

  app.delete("/api/v1/identities/:provider/:externalId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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

  app.get("/api/v1/projects", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });

    const projects = await listAccessibleProjects(db, actor.userId);
    return { channel: actor.channel, projects };
  });

  app.get("/api/v1/projects/:projectId", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });

    const params = request.params as { projectId?: string; targetUserId?: string };
    if (!params.projectId || !params.targetUserId) {
      return reply.code(400).send({ error: "Missing projectId or targetUserId" });
    }

    try {
      const revoked = await revokeProjectMembership(
        db,
        actor.userId,
        params.projectId,
        params.targetUserId,
      );
      if (!revoked) return reply.code(403).send({ error: "Unable to revoke membership" });
      return { revoked: true };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/features", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, featureId } = request.params as { projectId?: string; featureId?: string };
    if (!projectId || !featureId)
      return reply.code(400).send({ error: "Missing route parameters" });
    try {
      const deleted = await deleteFeature(db, actor.userId, projectId, featureId);
      if (!deleted) return reply.code(404).send({ error: "Feature not found" });
      return { deleted: true };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/tasks", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, taskId } = request.params as { projectId?: string; taskId?: string };
    if (!projectId || !taskId) return reply.code(400).send({ error: "Missing route parameters" });
    try {
      const deleted = await deleteTask(db, actor.userId, projectId, taskId);
      if (!deleted) return reply.code(404).send({ error: "Task not found" });
      return { deleted: true };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/api-plans", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
    if (!actor) return reply.code(401).send({ error: "Authentication required" });
    const { projectId, planId } = request.params as { projectId?: string; planId?: string };
    if (!projectId || !planId) return reply.code(400).send({ error: "Missing route parameters" });
    try {
      const deleted = await deleteApiPlan(db, actor.userId, projectId, planId);
      if (!deleted) return reply.code(404).send({ error: "API plan not found" });
      return { deleted: true };
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get("/api/v1/projects/:projectId/audit", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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

  app.get("/api/v1/projects/:projectId/github/repositories", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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

  app.post("/api/v1/projects/:projectId/github/repositories", async (request, reply) => {
    if (!db) return reply.code(503).send({ error: "Database not configured" });
    const actor = await resolveRequestActor(request, db, sessionSecret);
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
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.post(
    "/api/v1/projects/:projectId/github/repositories/:bindingId/revoke",
    async (request, reply) => {
      if (!db) return reply.code(503).send({ error: "Database not configured" });
      const actor = await resolveRequestActor(request, db, sessionSecret);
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
      const actor = await resolveRequestActor(request, db, sessionSecret);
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
      const actor = await resolveRequestActor(request, db, sessionSecret);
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
    const actor = await resolveRequestActor(request, db, sessionSecret);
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

    try {
      const result = await listGitHubActivity(db, actor.userId, projectId, {
        repositoryId: query.repositoryId,
        kind,
        page: query.page ? Number.parseInt(query.page, 10) : undefined,
        pageSize: query.pageSize ? Number.parseInt(query.pageSize, 10) : undefined,
      });
      return result;
    } catch (error) {
      if (error instanceof AccessDeniedError) return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  return app;
}
