import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, session, shell } from "electron";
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
  next.once("ready-to-show", () => next.show());
  previous?.destroy();
}

function openSetup(address = "", failed = false): void {
  const window = new BrowserWindow({
    width: 480,
    height: 440,
    show: false,
    title: "KYRON",
    webPreferences: { preload: join(app.getAppPath(), "dist", "preload.cjs") },
  });
  replaceWindow(window);
  void window.loadFile(setupPage(), {
    query: { address, ...(failed ? { failed: "1" } : {}) },
  });
}

function openServer(server: string): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 360,
    minHeight: 480,
    show: false,
    title: "KYRON",
  });
  const { webContents } = window;

  const showSetup = () => {
    if (current === window) openSetup(server, true);
  };
  let loaded = false;
  webContents.once("did-navigate", () => {
    loaded = true;
  });
  const leaveApp = (url: string) => {
    if (isExternalLink(url)) void shell.openExternal(url);
  };
  const stayOnServer = (event: { preventDefault: () => void; url: string }) => {
    if (URL.canParse(event.url) && new URL(event.url).origin === server) return;
    event.preventDefault();
    if (loaded) leaveApp(event.url);
    // The server itself redirects to another address, so there is no page to show.
    else setImmediate(showSetup);
  };
  webContents.on("will-navigate", stayOnServer);
  webContents.on("will-redirect", stayOnServer);
  webContents.setWindowOpenHandler(({ url }) => {
    leaveApp(url);
    return { action: "deny" };
  });
  webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    const ABORTED = -3;
    if (isMainFrame && code !== ABORTED) showSetup();
  });

  replaceWindow(window);
  // did-fail-load handles a failure.
  window.loadURL(server).catch(() => {});
}

function start(): void {
  const server = savedServer() ?? DEFAULT_SERVER;
  if (server) openServer(server);
  else openSetup();
}

function buildMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: "KYRON",
      submenu: [
        {
          label: "เปลี่ยนที่อยู่เซิร์ฟเวอร์…",
          click: () => openSetup(savedServer() ?? DEFAULT_SERVER ?? ""),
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
    openServer(server);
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
