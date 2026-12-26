import { BrowserWindow, dialog, shell } from "electron";
import { isProviderSignIn, signInWithBrowser } from "../browser-sign-in";
import { isExternalLink } from "../server-address";
import { backgroundColor, currentWindow, replaceWindow } from "../window";
import { createSetup } from "./setup";

/** Shows the web app. It gets no preload script, and it stays on the server's address. */
export function openServer(server: string): void {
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
    if (currentWindow() === window) replaceWindow(createSetup({ address: server, ...reason }));
  };
  let loaded = false;
  webContents.once("did-navigate", () => {
    loaded = true;
  });
  const leaveApp = (url: string) => {
    if (isExternalLink(url)) void shell.openExternal(url);
  };
  const signIn = (url: string) => {
    const openAnswer = (page: string) => {
      if (currentWindow() !== window) return;
      window.loadURL(page).catch(() => {});
      if (window.isMinimized()) window.restore();
      window.focus();
    };
    signInWithBrowser(url, server, leaveApp, openAnswer).catch(() => {
      dialog.showErrorBox(
        "เปิดหน้าเข้าสู่ระบบไม่ได้",
        "คอมพิวเตอร์นี้ไม่ให้แอปรับคำตอบจากเบราว์เซอร์ ลองอีกครั้ง หรือเข้าสู่ระบบด้วยอีเมลและรหัสผ่าน",
      );
    });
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
    if (loaded && isProviderSignIn(event.url, server)) signIn(event.url);
    else if (loaded) leaveApp(event.url);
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
