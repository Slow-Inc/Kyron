import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, session, shell } from "electron";
import { isExternalLink, parseServerAddress } from "./server-address";

// Set when the installer is built, so people do not have to type the address.
const DEFAULT_SERVER = parseServerAddress(process.env.KYRON_DESKTOP_SERVER);

let current: BrowserWindow | null = null;

const settingsPath = () => join(app.getPath("userData"), "settings.json");
const setupPage = () => join(app.getAppPath(), "src", "setup.html");

function savedServer(): string | null {
  try {
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as { server?: unknown };
    return parseServerAddress(settings.server);
  } catch {
    return null;
  }
}

/** Opens the next window before closing the last one, because the app quits without windows. */
function replaceWindow(next: BrowserWindow): void {
  const previous = current;
  current = next;
  previous?.destroy();
}

const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? "#101118" : "#f8fafc");

/** The query tells the page which address to show and why it is asking. */
function createSetup(
  query: { address: string; failed?: string; redirect?: string; change?: string },
  parent?: BrowserWindow,
): BrowserWindow {
  const window = new BrowserWindow({
    width: 480,
    height: 520,
    title: "KYRON",
    backgroundColor: backgroundColor(),
    ...(parent ? { parent, modal: true } : {}),
    webPreferences: { preload: join(app.getAppPath(), "dist", "preload.cjs") },
  });
  window.removeMenu();
  void window.loadFile(setupPage(), { query });
  return window;
}

function openServer(server: string): void {
  // Visible from the start, so a slow server never leaves the app without a window.
  const window = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 360,
    minHeight: 480,
    title: "กำลังเปิด KYRON…",
    backgroundColor: backgroundColor(),
  });
  const { webContents } = window;

  const showSetup = (reason: { failed: string } | { redirect: string }) => {
    if (current === window) replaceWindow(createSetup({ address: server, ...reason }));
  };
  let loaded = false;
  webContents.once("did-navigate", () => {
    loaded = true;
  });
  const leaveApp = (url: string) => {
    if (isExternalLink(url)) void shell.openExternal(url);
  };
  const stayOnServer = (event: {
    preventDefault: () => void;
    url: string;
    isMainFrame: boolean;
  }) => {
    if (!event.isMainFrame) return;
    const origin = URL.canParse(event.url) ? new URL(event.url).origin : "";
    if (origin === server) return;
    event.preventDefault();
    if (loaded) leaveApp(event.url);
    // The server itself redirects to another address, so there is no page to show.
    else setImmediate(() => showSetup({ redirect: origin }));
  };
  webContents.on("will-navigate", stayOnServer);
  webContents.on("will-redirect", stayOnServer);
  webContents.setWindowOpenHandler(({ url }) => {
    leaveApp(url);
    return { action: "deny" };
  });
  webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    const ABORTED = -3;
    if (isMainFrame && code !== ABORTED) showSetup({ failed: "1" });
  });
  webContents.on("did-stop-loading", () => {
    // An empty reply or a file download ends without an error and without a page.
    if (!loaded) setImmediate(() => showSetup({ failed: "1" }));
  });

  replaceWindow(window);
  // did-fail-load handles a failure.
  window.loadURL(server).catch(() => {});
}

/** Opens above the current page, so closing it keeps the page and the sign-in. */
function changeServer(): void {
  if (!current) return;
  createSetup({ address: savedServer() ?? DEFAULT_SERVER ?? "", change: "1" }, current);
}

function start(): void {
  const server = savedServer() ?? DEFAULT_SERVER;
  if (server) openServer(server);
  else replaceWindow(createSetup({ address: "" }));
}

function buildMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: "KYRON",
      submenu: [
        {
          label: "เปลี่ยนที่อยู่เว็บ…",
          click: changeServer,
        },
        { type: "separator" },
        { role: "quit", label: "ออก" },
      ],
    },
    {
      label: "แก้ไข",
      submenu: [
        { role: "undo", label: "เลิกทำ" },
        { role: "redo", label: "ทำซ้ำ" },
        { type: "separator" },
        { role: "cut", label: "ตัด" },
        { role: "copy", label: "คัดลอก" },
        { role: "paste", label: "วาง" },
        { role: "selectAll", label: "เลือกทั้งหมด" },
      ],
    },
    {
      label: "มุมมอง",
      submenu: [
        { role: "reload", label: "โหลดใหม่" },
        { type: "separator" },
        { role: "resetZoom", label: "ขนาดปกติ" },
        { role: "zoomIn", label: "ขยาย" },
        { role: "zoomOut", label: "ย่อ" },
        { role: "togglefullscreen", label: "เต็มจอ" },
      ],
    },
  ]);
}

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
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
    writeFileSync(settingsPath(), JSON.stringify({ server }));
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
    Menu.setApplicationMenu(buildMenu());
    start();
  });
} else {
  app.quit();
}
