import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { backgroundColor } from "../window";

export const setupPage = () => join(app.getAppPath(), "src", "pages", "setup.html");

/** The query tells the page which address to show and why it is asking. */
export function createSetup(
  query: { address: string; failed?: string; redirect?: string; change?: string },
  parent?: BrowserWindow,
): BrowserWindow {
  const window = new BrowserWindow({
    width: 480,
    height: 520,
    title: "KYRON",
    backgroundColor: backgroundColor(),
    ...(parent ? { parent, modal: true } : {}),
    webPreferences: { preload: join(app.getAppPath(), "dist", "setup-preload.cjs") },
  });
  window.removeMenu();
  void window.loadFile(setupPage(), { query });
  return window;
}
