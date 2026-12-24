#!/usr/bin/env node
// Runs the isolated OpenCode server that the KYRON API asks. Only this process needs the provider key.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SERVICE_AUTH_PATTERN, SERVICE_AUTH_RULE } from "../packages/config/src/service-auth.ts";
import { DEFAULT_GO_MODEL_ID as MODEL_ID } from "../packages/opencode-client/src/runner.ts";
import { startRuntime } from "../spikes/opencode/fixture.mjs";
import { fetchGoModel, goConfig, goRuntimeOptions } from "../spikes/providers/go.mjs";

export function runtimeSettings(env) {
  const key = env.OPENCODE_GO_API_KEY?.trim();
  const password = env.OPENCODE_SERVICE_AUTH?.trim();
  if (!key) throw new Error("OPENCODE_GO_API_KEY is missing (put it in .env.opencode.local)");
  // A line break inside the key would make fetch print the key in its error.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("OPENCODE_GO_API_KEY has an invalid character");
  if (!SERVICE_AUTH_PATTERN.test(password ?? "")) {
    throw new Error(`OPENCODE_SERVICE_AUTH ${SERVICE_AUTH_RULE}`);
  }
  const address = env.OPENCODE_BASE_URL;
  const url = address && URL.canParse(address) ? new URL(address) : null;
  // The server listens on 127.0.0.1 only, so [::1] would not reach it.
  const local = url?.hostname === "127.0.0.1" || url?.hostname === "localhost";
  if (url?.protocol !== "http:" || !local || !url.port) {
    throw new Error("OPENCODE_BASE_URL must look like http://127.0.0.1:4096");
  }
  return { key, password, port: Number(url.port) };
}

export function createShutdown(exit) {
  const cleanups = [];
  let stopping;
  return {
    onCleanup: (cleanup) => cleanups.push(cleanup),
    isStopping: () => Boolean(stopping),
    // Runs once: a second call must not exit before the first has deleted the temporary folder.
    stop(code) {
      stopping ??= (async () => {
        for (const cleanup of cleanups) await cleanup();
        exit(code);
      })();
      return stopping;
    },
  };
}

async function main() {
  const { key, password, port } = runtimeSettings(process.env);
  const { onCleanup, isStopping, stop } = createShutdown((code) => process.exit(code));
  // SIGHUP: the terminal window was closed.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => stop(0));
  try {
    const model = await fetchGoModel(MODEL_ID, key);
    const { baseUrl, child } = await startRuntime(goConfig(MODEL_ID, key, model), onCleanup, {
      ...goRuntimeOptions,
      password,
      port,
    });
    child.once("exit", () => {
      if (isStopping()) return;
      console.error("OpenCode stopped.");
      void stop(1);
    });
    console.log(`OpenCode is ready at ${baseUrl} with opencode-go/${MODEL_ID}`);
  } catch (error) {
    console.error(error.message);
    await stop(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
