import { describe, expect, it } from "vitest";
import { resolveEmbeddingProvider } from "./embedding-gate.ts";

describe("G4/G8 (#24): Embedding gate enforcement", () => {
  it("keeps production embedding gated by default and enforces approved version + provider presence when enabled", () => {
    const defaultRes = resolveEmbeddingProvider();
    expect(defaultRes.mode).toBe("fixture");
    expect(defaultRes.provider.version).toBe("fixture-lexical-v1");

    // Missing both approvedModelVersion and productionProvider
    expect(() => resolveEmbeddingProvider({ productionEmbeddingEnabled: true })).toThrow(/#24/);

    // Missing productionProvider even when approvedModelVersion is set
    expect(() =>
      resolveEmbeddingProvider({
        productionEmbeddingEnabled: true,
        approvedModelVersion: "approved-embed-v1",
      }),
    ).toThrow(/#24/);

    // Version mismatch between approvedModelVersion and provider.version
    expect(() =>
      resolveEmbeddingProvider({
        productionEmbeddingEnabled: true,
        approvedModelVersion: "approved-embed-v1",
        productionProvider: {
          version: "unapproved-embed-v2",
          embed: () => [1, 0],
        },
      }),
    ).toThrow(/version mismatch/);

    // Matching approved version and provider succeeds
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
});
