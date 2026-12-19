import { randomBytes } from "node:crypto";
import type { ApiConfig } from "@kyron/config";
import {
  HealthResponseSchema,
  LinkIdentityRequestSchema,
  PROVIDER_CATALOG,
  ProviderIdSchema,
  UpsertIntegrationRequestSchema,
} from "@kyron/contracts";
import {
  AccessDeniedError,
  ConflictError,
  findUserByEmail,
  linkUserIdentity,
  listAccessibleProjects,
  revokeProjectMembership,
  type SqlExecutor,
  unlinkUserIdentity,
  upsertProjectIntegration,
  ValidationError,
} from "@kyron/database";
import Fastify, { type FastifyInstance } from "fastify";
import { issueSessionToken, resolveRequestActor } from "./auth.ts";
import { getSeededWorkspace } from "./seed.ts";

export interface BuildAppOptions {
  db?: SqlExecutor;
  sessionSecret?: string;
}

export function buildApp(config: ApiConfig, options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = options.db;
  const sessionSecret = options.sessionSecret ?? randomBytes(32).toString("hex");

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("access-control-allow-origin", config.WEB_ORIGIN);
    reply.header("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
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

  return app;
}
