import { ConfigError, parseApiConfig } from "@kyron/config";
import { buildApp } from "./app.ts";

async function main() {
  const config = parseApiConfig(process.env);
  const app = buildApp(config);
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
  console.log(`kyron-api listening on http://${config.API_HOST}:${config.API_PORT}`);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error("kyron-api failed to start.");
  }
  process.exit(1);
});
