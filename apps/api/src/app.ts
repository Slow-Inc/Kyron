import type { ApiConfig } from "@kyron/config";
import { HealthResponseSchema } from "@kyron/contracts";
import Fastify, { type FastifyInstance } from "fastify";
import { getSeededWorkspace } from "./seed.ts";

export function buildApp(config: ApiConfig): FastifyInstance {
  const app = Fastify({ logger: false });

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("access-control-allow-origin", config.WEB_ORIGIN);
    reply.header("vary", "Origin");
    return payload;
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

  return app;
}
