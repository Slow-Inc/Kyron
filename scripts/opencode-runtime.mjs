#!/usr/bin/env node
// Runs the isolated OpenCode server that the KYRON API asks. Only this process needs the provider key.
import { DEFAULT_GO_MODEL_ID as MODEL_ID } from "../packages/opencode-client/src/runner.ts";
import { startRuntime } from "../spikes/opencode/fixture.mjs";
import { fetchGoModel, goConfig, goRuntimeOptions } from "../spikes/providers/go.mjs";

function runtimeSettings(env) {
  const key = env.OPENCODE_GO_API_KEY?.trim();
  const password = env.OPENCODE_SERVICE_AUTH?.trim();
  if (!key) throw new Error("OPENCODE_GO_API_KEY is missing (put it in .env.opencode.local)");
  // A line break inside the key would make fetch print the key in its error.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("OPENCODE_GO_API_KEY has an invalid character");
  if (!password || password.length < 32) {
    throw new Error("OPENCODE_SERVICE_AUTH must be at least 32 characters");
  }
  const address = env.OPENCODE_BASE_URL;
  const url = address && URL.canParse(address) ? new URL(address) : null;
  if (url?.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) {
    throw new Error("OPENCODE_BASE_URL must look like http://127.0.0.1:4096");
  }
  return { key, password, port: Number(url.port) };
}

async function main() {
  const { key, password, port } = runtimeSettings(process.env);
  const cleanups = [];
  // Runs once: a second call must not exit before the first has deleted the temporary folder.
  let stopping;
  const stop = (code) => {
    stopping ??= (async () => {
      for (const cleanup of cleanups.splice(0)) await cleanup();
      process.exit(code);
    })();
    return stopping;
  };
  process.once("SIGINT", () => stop(0));
  process.once("SIGTERM", () => stop(0));
  try {
    const model = await fetchGoModel(MODEL_ID, key);
    const { baseUrl, child } = await startRuntime(
      goConfig(MODEL_ID, key, model),
      (cleanup) => cleanups.push(cleanup),
      { ...goRuntimeOptions, password, port },
    );
    child.once("exit", () => {
      if (cleanups.length === 0) return;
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
