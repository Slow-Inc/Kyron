import type { ApiConfig } from "@kyron/config";
import { createOpenCodeHttpTransport, type OpenCodeSessionTransport } from "@kyron/opencode-client";

/**
 * Chooses who answers KYRON questions: the OpenCode server when it is configured, scripted answers
 * in development, and nobody otherwise, which makes the endpoint return 503.
 */
export function selectAssistantTransport(
  config: Pick<ApiConfig, "KYRON_ENV" | "OPENCODE_BASE_URL" | "OPENCODE_SERVICE_AUTH">,
  createScripted: () => OpenCodeSessionTransport,
): OpenCodeSessionTransport | undefined {
  if (config.OPENCODE_BASE_URL && config.OPENCODE_SERVICE_AUTH) {
    console.log("KYRON answers come from the OpenCode server.");
    return createOpenCodeHttpTransport({
      baseUrl: config.OPENCODE_BASE_URL,
      password: config.OPENCODE_SERVICE_AUTH,
      onFailure: (message) => console.warn(message),
    });
  }
  return config.KYRON_ENV === "development" ? createScripted() : undefined;
}
