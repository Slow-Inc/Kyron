import { describe, expect, it } from "vitest";
import { resolveEmbeddingProvider } from "./embedding-gate.ts";
import { withUserContext } from "./migrate.ts";
import { createPostgresPoolExecutor, type PgPoolLike } from "./pg-adapter.ts";
import { ProviderAdapterRegistry } from "./provider-adapters.ts";

describe("Round 3: Real PostgreSQL pool adapter, #24 embedding gate & provider adapter registry", () => {
  it("wraps pg.Pool transactions with BEGIN/COMMIT and ROLLBACK on error", async () => {
    const sqlLog: string[] = [];
    let released = 0;

    const fakePool: PgPoolLike = {
      async query<T>(text: string) {
        sqlLog.push(`pool:${text}`);
        return { rows: [] as T[] };
      },
      async connect() {
        return {
          async query<T>(text: string) {
            sqlLog.push(`client:${text}`);
            return { rows: [] as T[] };
          },
          release() {
            released += 1;
          },
        };
      },
    };

    const executor = createPostgresPoolExecutor(fakePool);
    await withUserContext(executor, "user-lead", async (tx) => {
      await tx.query("SELECT 1");
    });
    expect(sqlLog).toEqual([
      "client:BEGIN",
      "client:SET LOCAL ROLE kyron_app",
      "client:SELECT set_config('app.current_user_id', $1, true)",
      "client:SELECT 1",
      "client:COMMIT",
    ]);
    expect(released).toBe(1);

    await expect(
      withUserContext(executor, "user-lead", async (tx) => {
        await tx.query("INSERT INTO demo VALUES (1)");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(sqlLog.slice(-3)).toEqual([
      "client:SELECT set_config('app.current_user_id', $1, true)",
      "client:INSERT INTO demo VALUES (1)",
      "client:ROLLBACK",
    ]);
    expect(released).toBe(2);
  });

  it("keeps production embedding gated by default per #24 and requires approved version when enabled", () => {
    const defaultRes = resolveEmbeddingProvider();
    expect(defaultRes.mode).toBe("fixture");
    expect(defaultRes.provider.version).toBe("fixture-lexical-v1");

    expect(() => resolveEmbeddingProvider({ productionEmbeddingEnabled: true })).toThrow(/#24/);

    const approved = resolveEmbeddingProvider({
      productionEmbeddingEnabled: true,
      approvedModelVersion: "approved-embed-v1",
      productionProvider: {
        version: "approved-embed-v1",
        embed: () => [1, 0],
      },
    });
    expect(approved.mode).toBe("production");
    expect(approved.provider.version).toBe("approved-embed-v1");
  });

  it("registers capability-validated runtime adapters and reports catalog readiness", () => {
    const registry = new ProviderAdapterRegistry();
    registry.register({
      provider: "teams",
      capabilities: ["chat_qa"],
      async healthCheck() {
        return { ok: true, detail: "Teams webhook ready" };
      },
    });
    expect(registry.get("teams", "chat_qa")).not.toBeNull();
    expect(registry.get("teams", "repo_sync")).toBeNull();

    expect(() =>
      registry.register({
        provider: "github",
        capabilities: ["calendar_scheduling"],
        async healthCheck() {
          return { ok: true, detail: "bad" };
        },
      }),
    ).toThrow(/unsupported capabilities/);

    const status = registry.listStatus();
    expect(status.find((s) => s.provider === "teams")?.registered).toBe(true);
    expect(status.find((s) => s.provider === "slack")?.registered).toBe(false);
  });
});
