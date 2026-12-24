import { type BrowserWindow, nativeTheme } from "electron";

let current: BrowserWindow | null = null;

export const currentWindow = () => current;

/** Opens the next window before closing the last one, because the app quits without windows. */
export function replaceWindow(next: BrowserWindow): void {
  const previous = current;
  current = next;
  previous?.destroy();
}

export const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? "#101118" : "#f8fafc");
