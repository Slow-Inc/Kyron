import { isBareUrl } from "../packages/config/src/secure-url.ts";
import { SERVICE_AUTH_PATTERN, SERVICE_AUTH_RULE } from "../packages/config/src/service-auth.ts";

export function runtimeSettings(env: Record<string, string | undefined>) {
  const key = env.OPENCODE_GO_API_KEY?.trim();
  const password = env.OPENCODE_SERVICE_AUTH?.trim();
  if (!key) throw new Error("OPENCODE_GO_API_KEY is missing (put it in .env.opencode.local)");
  // A line break inside the key would make fetch print the key in its error.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("OPENCODE_GO_API_KEY has an invalid character");
  if (!password || !SERVICE_AUTH_PATTERN.test(password)) {
    throw new Error(`OPENCODE_SERVICE_AUTH ${SERVICE_AUTH_RULE}`);
  }
  const address = env.OPENCODE_BASE_URL;
  const url = address && URL.canParse(address) ? new URL(address) : null;
  // The server listens on 127.0.0.1 only, so [::1] would not reach it.
  const local = url?.hostname === "127.0.0.1" || url?.hostname === "localhost";
  if (url?.protocol !== "http:" || !local || !url.port || !isBareUrl(url)) {
    throw new Error("OPENCODE_BASE_URL must look like http://127.0.0.1:4096");
  }
  return { key, password, port: Number(url.port) };
}

/** A program can throw a value that has no text form, and that must not stop the cleanup. */
function describe(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "unknown reason";
  }
}

export function createShutdown(exit: (code: number) => void) {
  const cleanups: (() => Promise<void>)[] = [];
  let stopping: Promise<void> | undefined;
  return {
    onCleanup(cleanup: () => Promise<void>) {
      cleanups.push(cleanup);
    },
    isStopping: () => Boolean(stopping),
    // Runs once: a second call must not exit before the first has deleted the temporary folder.
    stop(code: number): Promise<void> {
      stopping ??= (async () => {
        for (const cleanup of cleanups) {
          try {
            await cleanup();
          } catch (error) {
            console.error(`Cleanup failed: ${describe(error)}`);
          }
        }
        exit(code);
      })();
      return stopping;
    },
  };
}
