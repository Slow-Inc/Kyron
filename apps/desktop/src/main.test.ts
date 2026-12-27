import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SERVER = "https://kyron.example.com";
const APP_PATH = join(tmpdir(), "kyron app");
const SETUP_URL = `${pathToFileURL(join(APP_PATH, "src", "pages", "setup.html"))}?address=`;

type Connect = (
  event: { sender: unknown; senderFrame: { url: string } | null },
  address: unknown,
) => boolean;

const electron = vi.hoisted(() => ({
  userData: "",
  windows: [] as unknown[],
  openExternal: vi.fn(),
  showErrorBox: vi.fn(),
  connect: undefined as unknown,
  permissionRequest: undefined as unknown,
  permissionCheck: undefined as unknown,
  menu: [] as { submenu: { label?: string; click?: () => void }[] }[],
  app: { userAgentFallback: "" },
}));

class FakeWindow extends EventEmitter {
  page = "";
  destroyed = false;
  focused = false;
  minimized = false;
  openWindow: (details: { url: string }) => unknown = () => undefined;
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: (handler: FakeWindow["openWindow"]) => {
      this.openWindow = handler;
    },
  });
  constructor(
    readonly options: {
      show?: boolean;
      parent?: unknown;
      modal?: boolean;
      webPreferences?: { preload?: string };
    },
  ) {
    super();
    electron.windows.push(this);
  }
  static fromWebContents(contents: unknown) {
    return (electron.windows as FakeWindow[]).find((window) => window.webContents === contents);
  }
  removeMenu() {}
  isMinimized() {
    return this.minimized;
  }
  restore() {
    this.minimized = false;
  }
  focus() {
    this.focused = true;
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
  async loadFile(_path: string, { query }: { query: Record<string, string> }) {
    this.page = `setup ${JSON.stringify(query)}`;
  }
  async loadURL(url: string) {
    this.page = url;
  }
  /** Tries to go to a page and reports whether the app stopped it. */
  go(url: string, event = "will-navigate", isMainFrame = true) {
    const preventDefault = vi.fn();
    this.webContents.emit(event, { url, preventDefault, isMainFrame });
    return preventDefault.mock.calls.length > 0;
  }
}

vi.mock("electron", () => ({
  app: Object.assign(electron.app, {
    getPath: () => electron.userData,
    getAppPath: () => APP_PATH,
    getVersion: () => "1.2.3",
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: () => {},
    quit: () => {},
  }),
  BrowserWindow: FakeWindow,
  ipcMain: {
    handle: (_channel: string, handler: unknown) => {
      electron.connect = handler;
    },
  },
  Menu: {
    buildFromTemplate: (template: typeof electron.menu) => {
      electron.menu = template;
    },
    setApplicationMenu: () => {},
  },
  nativeTheme: { shouldUseDarkColors: false },
  session: {
    defaultSession: {
      setPermissionRequestHandler: (handler: unknown) => {
        electron.permissionRequest = handler;
      },
      setPermissionCheckHandler: (handler: unknown) => {
        electron.permissionCheck = handler;
      },
    },
  },
  shell: { openExternal: electron.openExternal },
  dialog: { showErrorBox: electron.showErrorBox },
}));

const settingsFile = () => join(electron.userData, "settings.json");
const lastWindow = () => electron.windows.at(-1) as FakeWindow;
const connect = (address: unknown, url: string | null = SETUP_URL) =>
  (electron.connect as Connect)(
    { sender: lastWindow().webContents, senderFrame: url === null ? null : { url } },
    address,
  );
const chooseChangeServer = () =>
  electron.menu
    .flatMap((menu) => menu.submenu)
    .find((entry) => entry.click)
    ?.click?.();

async function startApp(savedServer?: string) {
  if (savedServer) writeFileSync(settingsFile(), JSON.stringify({ server: savedServer }));
  vi.resetModules();
  await import("./main");
  await vi.waitFor(() => expect(electron.windows).toHaveLength(1));
  return lastWindow();
}

beforeEach(() => {
  electron.userData = mkdtempSync(join(tmpdir(), "kyron-desktop-"));
  electron.windows.length = 0;
  electron.openExternal.mockClear();
  electron.app.userAgentFallback = "Chrome";
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(electron.userData, { recursive: true, force: true });
});

describe("desktop app", () => {
  it("asks for the address first, then remembers and opens it", async () => {
    const setup = await startApp();
    expect(setup.page).toBe('setup {"address":""}');
    expect(setup.options.webPreferences).toEqual({
      preload: join(APP_PATH, "dist", "setup-preload.cjs"),
    });

    expect(connect(`${SERVER}/projects`)).toBe(true);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8"))).toEqual({ server: SERVER });
    expect(lastWindow().page).toBe(SERVER);
    expect(setup.destroyed).toBe(true);
  });

  it("opens the address set when the installer was built", async () => {
    vi.stubEnv("KYRON_DESKTOP_SERVER", SERVER);
    expect((await startApp()).page).toBe(SERVER);
  });

  it("ignores damaged settings", async () => {
    writeFileSync(settingsFile(), "{ damaged");
    expect((await startApp()).page).toBe('setup {"address":""}');
  });

  it("suggests the address in use, the built-in one, or none when changing servers", async () => {
    vi.stubEnv("KYRON_DESKTOP_SERVER", SERVER);
    await startApp();
    chooseChangeServer();
    expect(lastWindow().page).toBe(`setup {"address":"${SERVER}","change":"1"}`);

    vi.unstubAllEnvs();
    electron.windows.length = 0;
    await startApp(SERVER);
    writeFileSync(settingsFile(), "{ damaged");
    chooseChangeServer();
    expect(lastWindow().page).toBe('setup {"address":"","change":"1"}');
  });

  it("shows every window at once, even while the server is silent", async () => {
    const setup = await startApp();
    connect(SERVER);
    for (const window of [setup, lastWindow()]) expect(window.options.show).not.toBe(false);
  });

  it("tells the web app that it runs inside the desktop app", async () => {
    await startApp(SERVER);
    expect(electron.app.userAgentFallback).toBe("Chrome KyronDesktop/1.2.3");
  });

  it("keeps the page open while the address is being changed", async () => {
    const page = await startApp(SERVER);
    chooseChangeServer();
    const dialog = lastWindow();
    expect(dialog.page).toBe(`setup {"address":"${SERVER}","change":"1"}`);
    expect(dialog.options).toMatchObject({ parent: page, modal: true });
    expect(page.destroyed).toBe(false);

    expect(connect("https://new.example.com")).toBe(true);
    expect(page.destroyed).toBe(true);
    expect(dialog.destroyed).toBe(true);
    expect(lastWindow().page).toBe("https://new.example.com");
    expect(lastWindow().destroyed).toBe(false);
  });

  it("changes the server only for the setup page and a safe address", async () => {
    await startApp();
    const otherFile = `${pathToFileURL(join(APP_PATH, "src", "pages", "other.html"))}`;
    for (const sender of [`${SERVER}/setup.html`, otherFile, null])
      expect(connect(SERVER, sender), String(sender)).toBe(false);
    expect(connect("http://kyron.example.com")).toBe(false);
    expect(electron.windows).toHaveLength(1);
  });

  it("keeps the window on the server and hands other web links to the browser", async () => {
    const window = await startApp(SERVER);
    expect(window.page).toBe(SERVER);
    window.webContents.emit("did-navigate");

    expect(window.go(`${SERVER}/projects`)).toBe(false);
    expect(window.go("https://kyron.example.com.evil.test/")).toBe(true);
    expect(window.go("ms-settings:")).toBe(true);
    expect(window.go("https://embed.example.com/", "will-redirect", false)).toBe(false);
    expect(window.go("https://github.com/", "will-redirect")).toBe(true);
    expect(window.openWindow({ url: "https://example.com/" })).toEqual({ action: "deny" });
    expect(window.openWindow({ url: "file:///C:/Windows/win.ini" })).toEqual({ action: "deny" });
    expect(electron.openExternal.mock.calls.flat()).toEqual([
      "https://kyron.example.com.evil.test/",
      "https://github.com/",
      "https://example.com/",
    ]);
    expect(electron.windows).toHaveLength(1);
  });

  describe("signing in with Google, Microsoft or GitHub", () => {
    const authorize = (server = SERVER) =>
      `https://auth.example.com/auth/v1/authorize?${new URLSearchParams({
        provider: "google",
        redirect_to: `${server}/oauth/supabase/callback`,
        code_challenge: "abc",
      })}`;
    const openedUrls = () => electron.openExternal.mock.calls.map(([url]) => new URL(url));
    /** Leaves for the provider, and returns the address that waits for the answer. */
    const leave = async (window: FakeWindow) => {
      const before = openedUrls().length;
      expect(window.go(authorize())).toBe(true);
      await vi.waitFor(() => expect(openedUrls()).toHaveLength(before + 1));
      return openedUrls().at(-1)?.searchParams.get("redirect_to") ?? "";
    };
    const start = async () => {
      const window = await startApp(SERVER);
      window.webContents.emit("did-navigate");
      return window;
    };

    it("uses the computer's browser and brings only the answer back to the app", async () => {
      const window = await start();
      const answerUrl = await leave(window);
      expect(answerUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/supabase\/callback$/);
      expect(openedUrls()[0]?.searchParams.get("code_challenge")).toBe("abc");

      // Something else on this computer asks first.
      expect((await fetch(new URL("/favicon.ico", answerUrl))).status).toBe(404);
      // Not a URL on its own, which must not stop the app.
      expect((await fetch(`${new URL(answerUrl).origin}//`)).status).toBe(404);
      expect((await fetch(answerUrl)).status).toBe(404);
      expect((await fetch(`${answerUrl}?code=c1`, { method: "POST" })).status).toBe(404);
      expect(window.page).toBe(SERVER);

      window.minimized = true;
      const reply = await fetch(`${answerUrl}?code=c%261&next=https://evil.test`);
      expect(await reply.text()).toContain("กลับไปที่แอป KYRON");
      expect(window.page).toBe(`${SERVER}/oauth/supabase/callback?code=c%261`);
      expect(window.focused).toBe(true);
      expect(window.minimized).toBe(false);
      await expect(fetch(`${answerUrl}?code=again`)).rejects.toThrow();
    });

    it("brings a refusal back as well, and forgets an attempt that was started again", async () => {
      const window = await start();
      const first = await leave(window);
      const second = await leave(window);
      await expect(fetch(`${first}?code=old`)).rejects.toThrow();
      await fetch(`${second}?error=access_denied&error_code=signup_disabled`);
      expect(window.page).toBe(
        `${SERVER}/oauth/supabase/callback?error=access_denied&error_code=signup_disabled`,
      );
    });

    it("stops waiting for an answer after ten minutes", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const window = await start();
        const answerUrl = await leave(window);
        vi.advanceTimersByTime(9 * 60_000);
        expect((await fetch(answerUrl)).status).toBe(404);
        vi.advanceTimersByTime(60_000);
        await expect(fetch(`${answerUrl}?code=late`)).rejects.toThrow();
        expect(window.page).toBe(SERVER);
      } finally {
        vi.useRealTimers();
      }
    });

    it("ignores unreadable URLs, non-http schemes, and paths other than /auth/v1/authorize", async () => {
      const window = await start();
      expect(window.go("not a valid url")).toBe(true);
      expect(
        window.go(
          `ms-settings://x/auth/v1/authorize?redirect_to=${encodeURIComponent(`${SERVER}/oauth/supabase/callback`)}`,
        ),
      ).toBe(true);
      expect(
        window.go(
          `https://auth.example.com/other/path?redirect_to=${encodeURIComponent(`${SERVER}/oauth/supabase/callback`)}`,
        ),
      ).toBe(true);
      // None should have been rewritten to a local 127.0.0.1 callback receiver.
      expect(
        openedUrls().every(
          (u) => !u.searchParams.get("redirect_to")?.startsWith("http://127.0.0.1:"),
        ),
      ).toBe(true);
    });

    it("gives no answer to a server that is no longer open", async () => {
      const window = await start();
      const answerUrl = await leave(window);
      connect("https://new.example.com", SETUP_URL);
      await fetch(`${answerUrl}?code=c1`);
      expect(window.page).toBe(SERVER);
      expect(lastWindow().page).toBe("https://new.example.com");
    });

    it("says so when this computer cannot receive the answer", async () => {
      const window = await start();
      const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
        this: Server,
      ) {
        setImmediate(() => this.emit("error", new Error("EACCES")));
        return this;
      });
      expect(window.go(authorize())).toBe(true);
      await vi.waitFor(() => expect(electron.showErrorBox).toHaveBeenCalledOnce());
      listen.mockRestore();
      // The browser has no secret for the answer, so opening the page there would not help.
      expect(electron.openExternal).not.toHaveBeenCalled();
    });

    it("treats the sign-in page of another web app as any other link", async () => {
      const window = await start();
      expect(window.go(authorize("https://other.example.com"))).toBe(true);
      expect(openedUrls().map(String)).toEqual([authorize("https://other.example.com")]);
    });
  });

  it("returns to the setup page when the server redirects away or cannot be reached", async () => {
    const redirected = await startApp(SERVER);
    expect(redirected.go("https://elsewhere.example.com/", "will-redirect")).toBe(true);
    redirected.webContents.emit("did-stop-loading");
    await vi.waitFor(() => expect(electron.windows).toHaveLength(2));
    expect(lastWindow().page).toBe(
      `setup {"address":"${SERVER}","redirect":"https://elsewhere.example.com"}`,
    );
    expect(electron.openExternal).not.toHaveBeenCalled();

    const fail = async (window: FakeWindow, code: number, isMainFrame = true) => {
      window.webContents.emit("did-fail-load", {}, code, "", SERVER, isMainFrame);
      window.webContents.emit("did-stop-loading");
      await new Promise((resolve) => setImmediate(resolve));
    };
    const ABORTED = -3;
    const NOT_FOUND = -105;
    connect(SERVER);
    await fail(lastWindow(), ABORTED);
    expect(lastWindow().page).toBe(`setup {"address":"${SERVER}","failed":"1"}`);

    connect(SERVER);
    const open = lastWindow();
    open.webContents.emit("did-navigate");
    await fail(open, ABORTED);
    await fail(open, NOT_FOUND, false);
    expect(lastWindow()).toBe(open);
    await fail(open, NOT_FOUND);
    expect(lastWindow().page).toContain('"failed":"1"');
  });

  it("gives server pages no preload script and no device permissions", async () => {
    const window = await startApp(SERVER);
    expect(window.options.webPreferences).toBeUndefined();
    const reply = vi.fn();
    (electron.permissionRequest as (...args: unknown[]) => void)({}, "media", reply);
    expect(reply).toHaveBeenCalledWith(false);
    expect((electron.permissionCheck as () => boolean)()).toBe(false);
  });
});
