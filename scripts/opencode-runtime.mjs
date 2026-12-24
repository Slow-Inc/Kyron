#!/usr/bin/env node
// Runs the isolated OpenCode server that the KYRON API asks. Only this process needs the provider key.
import { DEFAULT_GO_MODEL_ID as MODEL_ID } from "../packages/opencode-client/src/runner.ts";
import { startRuntime } from "../spikes/opencode/fixture.mjs";
import { fetchGoModel, goConfig, goRuntimeOptions } from "../spikes/providers/go.mjs";
import { createShutdown, runtimeSettings } from "./opencode-runtime-settings.mts";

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

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
