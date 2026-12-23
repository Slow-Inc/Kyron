import { ValidationError } from "./access.ts";
import { type EmbeddingProvider, FIXTURE_LEXICAL_EMBEDDER } from "./document-search.ts";

export interface EmbeddingGateConfig {
  /**
   * Must be explicitly `true` ONLY after an embedding provider trial & data policy
   * is approved per G0 decision #24. Defaults to `false` (fixture embedder).
   */
  productionEmbeddingEnabled?: boolean;
  approvedModelVersion?: string;
  productionProvider?: EmbeddingProvider;
}

export function resolveEmbeddingProvider(config: EmbeddingGateConfig = {}): {
  mode: "fixture" | "production";
  provider: EmbeddingProvider;
} {
  if (!config.productionEmbeddingEnabled) {
    return { mode: "fixture", provider: FIXTURE_LEXICAL_EMBEDDER };
  }

  const approvedVersion = config.approvedModelVersion?.trim();
  if (!approvedVersion || !config.productionProvider) {
    throw new ValidationError(
      "Production embedding gate (#24) requires both approvedModelVersion and productionProvider",
    );
  }
  if (config.productionProvider.version !== approvedVersion) {
    throw new ValidationError(
      `Embedding provider version mismatch: expected ${approvedVersion}, got ${config.productionProvider.version}`,
    );
  }
  return { mode: "production", provider: config.productionProvider };
}
