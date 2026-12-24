import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, session } from "electron";
import { buildMenu } from "./menu";
import { openServer } from "./pages/server";
import { createSetup, setupPage } from "./pages/setup";
import { parseServerAddress } from "./server-address";
import { knownServer, saveServer } from "./settings";
import { currentWindow, replaceWindow } from "./window";

/** Opens above the current page, so closing it keeps the page and the sign-in. */
function changeServer(): void {
  const current = currentWindow();
  if (!current) return;
  createSetup({ address: knownServer() ?? "", change: "1" }, current);
}

function start(): void {
  const server = knownServer();
  if (server) openServer(server);
  else replaceWindow(createSetup({ address: "" }));
}

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    const current = currentWindow();
    if (current?.isMinimized()) current.restore();
    current?.focus();
  });
  app.on("window-all-closed", () => app.quit());

  ipcMain.handle("connect", (event, address: unknown): boolean => {
    // Only the setup page may change the server.
    const sender = event.senderFrame?.url ?? "";
    if (!sender.startsWith("file:") || fileURLToPath(sender) !== setupPage()) return false;
    const server = parseServerAddress(address);
    if (!server) return false;
    saveServer(server);
    const setup = BrowserWindow.fromWebContents(event.sender);
    openServer(server);
    // The first setup page is gone by now, but a dialog is not the window that was replaced.
    if (setup && !setup.isDestroyed()) setup.destroy();
    return true;
  });

  void app.whenReady().then(() => {
    // The web app uses this to hide its download link.
    app.userAgentFallback += ` KyronDesktop/${app.getVersion()}`;
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, reply) =>
      reply(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(buildMenu(changeServer));
    start();
  });
} else {
  app.quit();
}
