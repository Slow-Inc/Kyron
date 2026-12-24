import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { parseServerAddress } from "./server-address";

// Set when the installer is built, so people do not have to type the address.
const DEFAULT_SERVER = parseServerAddress(process.env.KYRON_DESKTOP_SERVER);

const settingsPath = () => join(app.getPath("userData"), "settings.json");

function savedServer(): string | null {
  try {
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as { server?: unknown };
    return parseServerAddress(settings.server);
  } catch {
    return null;
  }
}

/** The address that the reader chose, or the one that came with the installer. */
export const knownServer = (): string | null => savedServer() ?? DEFAULT_SERVER;

export function saveServer(server: string): void {
  writeFileSync(settingsPath(), JSON.stringify({ server }));
}
