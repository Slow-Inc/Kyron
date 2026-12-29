// @vitest-environment happy-dom

import { createHash } from "node:crypto";
import { PROVIDER_CATALOG, STALE_ITEM, type Task } from "@kyron/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTab } from "../lib/project-switcher";
import { keepSession, readOpenProject } from "../lib/session";
import { WorkspaceShell } from "./workspace-shell";

const PROJECT = {
  id: "p1",
  workspaceId: "w1",
  slug: "atlas",
  name: "Atlas",
  summary: "Sign-in work",
  role: "owner",
  integrations: [],
};
const SLOT = {
  title: "Webhook review",
  organizerId: "u2",
  slotStart: "2026-12-22T09:00:00.000Z",
  slotEnd: "2026-12-22T10:00:00.000Z",
  status: "pending",
  version: 1,
  externalEventId: null,
};
const ACTIVITY = {
  id: "a1",
  kind: "pr",
  title: "Add webhook",
  url: "https://example.com/pr/1",
  state: "open",
  author: "dev",
  syncedAt: "2026-12-22T09:00:00.000Z",
};
const FRESH = { status: "fresh", isStale: false, lastSyncedAt: "2026-12-22T09:00:00.000Z" };

/** Replies by "METHOD path-ending". A function may wait or fail. */
type Reply = unknown | (() => Response | Promise<Response>);
let api: Record<string, Reply>;
let root: Root;

const main = () => document.querySelector("main") as HTMLElement;
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const calls = (key: string) =>
  vi.mocked(fetch).mock.calls.filter(([url, init]) => {
    const [method, path] = key.split(" ") as [string, string];
    return (init?.method ?? "GET") === method && new URL(String(url)).pathname.endsWith(path);
  }).length;
const lastUrl = (path: string) =>
  vi
    .mocked(fetch)
    .mock.calls.map(([url]) => String(url))
    .filter((url) => url.includes(path))
    .at(-1);
const click = (target: HTMLElement | undefined) => act(async () => target?.click());

const newRoot = () => createRoot(document.body.appendChild(document.createElement("div")));
/** Closes the shell and starts again, for a test that opens it more than once. */
async function resetShell() {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  root = newRoot();
}
/** Closes the page and opens it again in the same browser tab. */
async function reloadPage(tab: WorkspaceTab = "overview") {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  root = newRoot();
  await openShell(tab);
}

async function openShell(
  tab: WorkspaceTab,
  installerUrl: string | null = null,
  supabase: { url: string; publishableKey: string } | null = null,
  hasSampleAccounts = supabase === null,
) {
  const shell = createElement(WorkspaceShell, {
    apiBaseUrl: "http://api.test",
    installerUrl,
    supabase,
    hasSampleAccounts,
    providers: PROVIDER_CATALOG,
    initialSeed: { ok: false, kind: "unreachable", message: "API is not running" },
    initialTab: tab,
  });
  await act(async () => root.render(shell));
}

async function signIn(tab: WorkspaceTab = "overview") {
  await openShell(tab);
  const form = main().querySelector("#login-email")?.closest("form");
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  api = {
    "POST /auth/session": {
      token: "t",
      user: { id: "u1", displayName: "Lead", email: "lead@example.com" },
    },
    "GET /projects": { projects: [PROJECT] },
    "GET /projects/p1": { project: PROJECT },
    "GET /progress": {
      projectId: "p1",
      scope: "all_tasks",
      completedTasks: 0,
      totalTasks: 0,
      progressPercent: null,
      uncertainties: [],
      freshness: FRESH,
      features: [],
    },
    "GET /features": { features: [] },
    "GET /api-plans": { plans: [] },
    "GET /github/activity": { items: [], total: 0, freshness: FRESH },
    "GET /github/repositories": { repositories: [] },
    "GET /documents/revisions": { revisions: [] },
    "GET /decisions": { decisions: [] },
    "GET /tasks": { tasks: [] },
    "GET /scheduling/requests": { requests: [{ id: "r1", ...SLOT }] },
    "GET /inbox/scheduling": {
      items: [{ requestId: "r1", ...SLOT, needsAction: true, deliveries: [] }],
    },
    "GET /meetings": { history: [] },
    "GET /discord/channels": { channels: [] },
    "GET /connections": {
      assistant: "live",
      discordBot: "online",
      github: "live",
      googleCalendar: "live",
      temporaryData: false,
    },
    "GET /identities": { identities: [] },
    "GET /calendar/google/status": { connection: null },
    "GET /team/admin": {
      projectId: "p1",
      integrationHealth: [],
      members: [
        {
          userId: "u2",
          email: "dev@example.com",
          displayName: "Dev",
          role: "member",
          status: "active",
        },
      ],
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(url));
      const key = Object.keys(api)
        .filter((item) => {
          const [method, path] = item.split(" ") as [string, string];
          return method === (init?.method ?? "GET") && pathname.endsWith(path);
        })
        .sort((a, b) => b.length - a.length)[0];
      const reply = key ? api[key] : undefined;
      if (typeof reply === "function") return reply();
      return reply ? Response.json(reply) : Response.json({ error: "not found" }, { status: 404 });
    }),
  );
  root = newRoot();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("before sign-in", () => {
  it("leaves room for the download link only when there is one", async () => {
    const installer = "https://example.com/KYRON-Setup.exe";
    const panel = () => main().querySelector("#login-email")?.closest("section")?.parentElement;
    await openShell("overview", installer);
    expect(panel()?.querySelector(`a[href="${installer}"]`)).not.toBeNull();
    expect(panel()?.classList.contains("md:grid-cols-2")).toBe(true);
    expect(panel()?.classList.contains("max-w-xl")).toBe(false);
    await resetShell();
    await openShell("overview");
    expect(panel()?.querySelector("a")).toBeNull();
    expect(panel()?.classList.contains("md:grid-cols-2")).toBe(false);
    expect(panel()?.classList.contains("max-w-xl")).toBe(true);
  });

  it("explains a sign-in that failed, next to the field, and clears it on success", async () => {
    const session = api["POST /auth/session"];
    for (const [reply, text] of [
      [() => new Response(null, { status: 401 }), "ไม่พบบัญชีผู้ใช้ตัวอย่างนี้"],
      [() => Promise.reject(new Error("offline")), "API"],
    ] as const) {
      api["POST /auth/session"] = reply;
      await signIn();
      const field = main().querySelector("#login-email");
      expect(field?.getAttribute("aria-invalid")).toBe("true");
      expect(field?.getAttribute("aria-describedby")).toBe("login-error");
      expect(main().querySelector("#login-error[role=alert]")?.textContent).toContain(text);
      expect(button("เข้าสู่ระบบ", main())?.disabled).toBe(false);
    }
    api["POST /auth/session"] = session;
    await signIn();
    expect(main().querySelector("#login-email")).toBeNull();
    expect(main().textContent).not.toContain("ไม่พบบัญชี");
  });

  it("explains an attempt that ended too late, for which Supabase only knows this page", async () => {
    const answer = "error=invalid_request&error_code=bad_oauth_state";
    window.history.replaceState(null, "", `/?tab=team&${answer}&error_description=x#${answer}&sb=`);
    await openShell("team", null, { url: "https://auth.test", publishableKey: "public-key" });
    expect(main().querySelector("#login-error[role=alert]")?.textContent).toContain("หมดเวลา");
    expect(window.location.search + window.location.hash).toBe("?tab=team");
    await resetShell();
    await openShell("team", null, { url: "https://auth.test", publishableKey: "public-key" });
    expect(main().querySelector("#login-error")).toBeNull();
    window.history.replaceState(null, "", "/");
  });

  it("offers no sample account outside development", async () => {
    await openShell("overview", null, null, false);
    expect(main().querySelector("#login-email")).toBeNull();
    expect(main().textContent).toContain("ยังไม่ได้ตั้งค่าการเข้าสู่ระบบ");
    expect(main().textContent).not.toContain("ตัวอย่าง");
  });

  it("offers a retry when the sample projects did not load", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    api["POST /auth/session"] = () => new Response(null, { status: 401 });
    await signIn();
    const notice = [...main().querySelectorAll("[role=alert]")].find((item) =>
      item.textContent?.includes("โหลดข้อมูลตัวอย่างไม่สำเร็จ"),
    );
    expect(notice?.textContent).toContain("API is not running");
    await click(button("ลองใหม่", notice));
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("menu on phones", () => {
  const sheet = () => document.querySelector<HTMLDialogElement>("dialog[aria-label=เมนูทั้งหมด]");
  const bar = () => document.querySelector<HTMLElement>("nav[aria-label=เมนูหลัก]") ?? undefined;

  it("opens from the bar and closes from its button and from the area outside it", async () => {
    await signIn();
    expect(sheet()?.open).toBe(false);
    for (const closer of [
      () => document.querySelector<HTMLElement>("[aria-label=ปิดเมนู]"),
      () => sheet(),
    ]) {
      await click(button("เมนู", bar()));
      expect(sheet()?.open).toBe(true);
      await click(sheet()?.querySelector("p") ?? undefined);
      expect(sheet()?.open, "a tap inside the sheet").toBe(true);
      await click(closer() ?? undefined);
      expect(sheet()?.open).toBe(false);
    }
  });

  it("opens the chosen page from the sheet, closes it and marks the page", async () => {
    await signIn();
    await click(button("เมนู", bar()));
    await click(button("ความพร้อมของ API", sheet() ?? undefined));
    expect(sheet()?.open).toBe(false);
    expect(main().querySelector("h1")?.textContent).toBe("ความพร้อมของ API");
    expect(button("ความพร้อมของ API", sheet() ?? undefined)?.getAttribute("aria-current")).toBe(
      "page",
    );
    expect(bar()?.querySelector("[aria-current=page]")).toBeNull();
    await click(bar()?.querySelector("button") ?? undefined);
    expect(bar()?.querySelectorAll("[aria-current=page]")).toHaveLength(1);
  });
});

describe("project data states", () => {
  it("says it is loading, not empty, until the project data arrives", async () => {
    let release = () => {};
    api["GET /progress"] = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(new Response(null, { status: 500 }));
      });
    await signIn("api");
    expect(main().querySelector("[aria-busy=true]")).not.toBeNull();
    expect(main().textContent).not.toContain("ยังไม่มี");
    await act(async () => release());
    expect(main().querySelector("[aria-busy=true]")).toBeNull();
  });

  it("offers a retry that loads the project again", async () => {
    const progress = api["GET /progress"];
    api["GET /progress"] = () => new Response(null, { status: 500 });
    await signIn("api");
    expect(main().querySelector("[role=alert]")?.textContent).toContain("ไม่สำเร็จ");
    api["GET /progress"] = progress;
    await click(button("ลองใหม่", main()));
    expect(main().querySelector("[role=alert]")).toBeNull();
    expect(main().textContent).toContain("ยังไม่มีแผน API");
  });

  it("explains a project that this account may not open", async () => {
    api["GET /projects/p1"] = () => new Response(null, { status: 403 });
    await signIn("api");
    expect(main().querySelector("[role=alert]")?.textContent).toContain("ไม่มีสิทธิ์เข้าถึงโครงการ");
    expect(button("ลองใหม่", main())).toBeUndefined();
  });

  it("clears the page when a refresh finds that access was removed", async () => {
    api["GET /documents/search"] = { hits: [], searchMode: "lexical", embeddingVersion: "OLD" };
    await signIn("knowledge");
    const form = main().querySelector("#document-search")?.closest("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(main().textContent).toContain("OLD");
    api["GET /progress"] = () => new Response(null, { status: 403 });
    await click(button("รีเฟรชข้อมูล", main()));
    expect(main().textContent).not.toContain("OLD");
    expect(main().querySelector("#document-search")).toBeNull();
    expect(main().querySelector("[role=alert]")?.textContent).toContain("ไม่มีสิทธิ์");
    expect(document.querySelector("aside select option[value=p1]")).toBeNull();
  });

  it("refreshes the scope and the GitHub page that are open", async () => {
    api["GET /github/activity"] = { items: [ACTIVITY], total: 40, freshness: FRESH };
    await signIn();
    await fill("#progress-scope", "top_level_only");
    await click(button("ความเคลื่อนไหว GitHub"));
    await click(button("ถัดไป", main()));
    const loads = calls("GET /progress");
    await click(button("รีเฟรชข้อมูล", main()));
    expect(calls("GET /progress")).toBe(loads + 1);
    expect(lastUrl("/progress")).toContain("scope=top_level_only");
    expect(lastUrl("/github/activity")).toContain("page=2&");
    const pages = main().querySelector<HTMLElement>("nav[aria-label='หน้าของรายการ GitHub']");
    expect(pages?.textContent).toContain("หน้า 2 จาก 2");
    expect(button("ก่อนหน้า", pages ?? undefined)?.disabled).toBe(false);
    expect(button("ถัดไป", pages ?? undefined)?.disabled).toBe(true);
  });

  it("offers a retry when the project itself did not load", async () => {
    api["GET /projects/p1"] = () => new Response(null, { status: 500 });
    await signIn("api");
    expect(main().querySelector("[role=alert]")?.textContent).toContain("โหลดโครงการไม่สำเร็จ");
    api["GET /projects/p1"] = { project: PROJECT };
    await click(button("ลองใหม่", main()));
    expect(main().querySelector("[role=alert]")).toBeNull();
    expect(main().textContent).toContain("ยังไม่มีแผน API");
  });

  it("explains an account without projects and a project list that failed", async () => {
    api["GET /projects"] = () => new Response(null, { status: 500 });
    await signIn();
    expect(main().querySelector("[role=alert]")?.textContent).toContain("รายการโครงการ");
    api["GET /projects"] = { projects: [] };
    await click(button("ลองใหม่", main()));
    expect(main().querySelector("[role=alert]")).toBeNull();
    expect(main().textContent).toContain("ยังไม่มีโครงการ");
  });
});

describe("changes", () => {
  it("sends one reply when the button is tapped twice", async () => {
    let release = () => {};
    api["POST /respond"] = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({}));
      });
    await signIn("scheduling");
    const accept = button("ตอบรับ");
    await act(async () => {
      accept?.click();
      accept?.click();
    });
    expect(calls("POST /respond")).toBe(1);
    expect(button("ปฏิเสธ")?.disabled).toBe(true);
    await act(async () => release());
    expect(button("ปฏิเสธ")?.disabled).toBe(false);
  });

  it.each([
    { tab: "team", name: "Dev" },
    { tab: "github", name: "atlas/web" },
  ] as const)("asks before it revokes $name", async ({ tab, name }) => {
    api["POST /revoke"] = {};
    api["GET /github/repositories"] = { repositories: [{ id: "b1", fullName: "atlas/web" }] };
    await signIn(tab);
    await click(button("เพิกถอนสิทธิ์"));
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    expect(dialog?.textContent).toContain(name);
    await click(button("ยกเลิก", dialog ?? undefined));
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(calls("POST /revoke")).toBe(0);

    await click(button("เพิกถอนสิทธิ์"));
    await click(button("เพิกถอนสิทธิ์", document.querySelector("dialog[open]") ?? undefined));
    expect(calls("POST /revoke")).toBe(1);
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("clears a success message on its own and keeps a failure until it is closed", async () => {
    vi.useFakeTimers();
    api["POST /respond"] = {};
    await signIn("scheduling");
    await click(button("ตอบรับ"));
    expect(document.body.textContent).toContain("บันทึกคำตอบแล้ว");
    await act(async () => vi.advanceTimersByTime(5000));
    expect(document.body.textContent).not.toContain("บันทึกคำตอบแล้ว");

    api["POST /respond"] = () => Response.json({ error: "slot changed" }, { status: 409 });
    await click(button("ตอบรับ"));
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(document.querySelector("[role=alert]")?.textContent).toContain("slot changed");
    await click(document.querySelector<HTMLElement>("[aria-label=ปิดข้อความ]") ?? undefined);
    expect(document.body.textContent).not.toContain("slot changed");
  });
});

/** Types or chooses a value. React ignores a value that is set on the element itself. */
const fill = (selector: string, value: string) =>
  act(async () => {
    const field = main().querySelector<HTMLInputElement>(selector);
    if (!field) throw new Error(`no ${selector}`);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    field.dispatchEvent(
      new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
    );
  });

describe("connecting Discord", () => {
  const CODE = { code: "ABCDE12345", expiresAt: "2026-12-25T09:10:00.000Z" };
  const CHANNEL = { guildId: "g1", channelId: "c1", channelName: "atlas-dev" };

  it("shows a code and the command to use, and asks for no Discord ID", async () => {
    api["POST /identities/discord/code"] = CODE;
    await signIn("onboarding");
    expect(main().querySelector("#link-external-id")).toBeNull();
    await click(button("ขอรหัสเชื่อม Discord", main()));
    expect(main().textContent).toContain("/kyron-link");
    expect(main().textContent).toContain(CODE.code);
    expect(main().querySelector(`time[datetime="${CODE.expiresAt}"]`)).not.toBeNull();
    expect(calls("POST /identities/link")).toBe(0);
  });

  it("never shows one account's code to the next account", async () => {
    let send = () => {};
    const reply = () =>
      new Promise<Response>((resolve) => {
        send = () => resolve(Response.json(CODE));
      });
    for (const late of [false, true]) {
      api["POST /identities/discord/code"] = late ? reply : CODE;
      api["POST /auth/session"] = { token: "t", user: { id: "u1", displayName: "A", email: "a" } };
      await signIn("onboarding");
      await click(button("ขอรหัสเชื่อม Discord", main()));
      if (!late) expect(main().textContent).toContain(CODE.code);
      await click(button("ออกจากระบบ"));
      expect(main().textContent).not.toContain(CODE.code);
      api["POST /auth/session"] = { token: "t2", user: { id: "u2", displayName: "B", email: "b" } };
      await signIn("onboarding");
      await act(async () => send());
      expect(main().textContent).not.toContain(CODE.code);
      await resetShell();
    }
  });

  it("keeps the open account's code when an older account's reply arrives", async () => {
    let send = () => {};
    api["POST /identities/discord/code"] = () =>
      new Promise<Response>((resolve) => {
        send = () => resolve(Response.json({ ...CODE, code: "OLDACCOUNT" }));
      });
    await signIn("onboarding");
    await click(button("ขอรหัสเชื่อม Discord", main()));
    const sendOld = send;
    await click(button("ออกจากระบบ"));
    api["POST /auth/session"] = { token: "t2", user: { id: "u2", displayName: "B", email: "b" } };
    api["POST /identities/discord/code"] = CODE;
    await signIn("onboarding");
    await click(button("ขอรหัสเชื่อม Discord", main()));
    expect(main().textContent).toContain(CODE.code);
    await act(async () => sendOld());
    expect(main().textContent).toContain(CODE.code);
  });

  it("explains why there is no code", async () => {
    await signIn("onboarding");
    for (const [reply, reason] of [
      [() => Response.json({ error: "x" }, { status: 503 }), "ยังไม่ได้ตั้งค่า Discord bot"],
      [() => Response.json({ error: "x" }, { status: 500 }), "ขอรหัสไม่สำเร็จ"],
      [() => Promise.reject(new TypeError("offline")), "เชื่อมต่อ API ไม่สำเร็จ"],
    ] as const) {
      api["POST /identities/discord/code"] = reply;
      await click(button("ขอรหัสเชื่อม Discord", main()));
      expect(document.body.textContent).toContain(reason);
    }
  });

  it("lists the project's channels and removes one after a confirmation", async () => {
    api["GET /discord/channels"] = { channels: [CHANNEL] };
    api["DELETE /discord/channels/c1"] = { disconnected: true };
    await signIn("integrations");
    expect(main().textContent).toContain("#atlas-dev");
    await click(button("เลิกผูก", main()));
    expect(calls("DELETE /discord/channels/c1")).toBe(0);
    const dialog = document.querySelector("dialog[open]") as HTMLElement;
    expect(dialog.textContent).toContain("#atlas-dev");
    api["GET /discord/channels"] = { channels: [] };
    await click(button("เลิกผูก", dialog));
    expect(calls("DELETE /discord/channels/c1")).toBe(1);
    expect(main().textContent).not.toContain("#atlas-dev");
    expect(main().textContent).toContain("/kyron-channel connect");
  });

  it("does not offer removal to a member, and says when the list did not load", async () => {
    api["GET /projects/p1"] = { project: { ...PROJECT, role: "member" } };
    api["GET /discord/channels"] = { channels: [CHANNEL] };
    await signIn("integrations");
    expect(main().textContent).toContain("#atlas-dev");
    expect(button("เลิกผูก", main())).toBeUndefined();
    await resetShell();
    api["GET /discord/channels"] = () => new Response(null, { status: 500 });
    await signIn("integrations");
    expect(main().textContent).toContain("โหลดรายชื่อห้องไม่สำเร็จ");
  });
});

describe("adding data", () => {
  const FEATURE = {
    featureId: "f1",
    title: "Sign-in",
    status: "in_progress",
    completedTasks: 0,
    totalTasks: 1,
    progressPercent: 0,
    uncertainties: [],
  };
  const task = (id: string, extra = {}) => ({
    id,
    projectId: "p1",
    featureId: "f1",
    parentTaskId: null,
    title: `Task ${id}`,
    ownerId: "u1",
    status: "todo",
    weight: 1,
    version: 1,
    ...extra,
  });
  const DOC = {
    id: "rev1",
    documentId: "doc1",
    projectId: "p1",
    title: "Auth notes",
    revisionNumber: 1,
    filename: "auth.md",
    mimeType: "text/markdown",
    sha256: "0".repeat(64),
    sourceLocator: "kyron://doc1/1",
    content: "Rotate the secret.",
  };
  const MEETING = {
    meeting: {
      id: "m1",
      title: "Kickoff",
      purpose: "Plan",
      audience: "team",
      retentionDays: 90,
      stopControl: "none",
      captureState: "finalized",
      consentedUserIds: [],
      expectedParticipantIds: ["u2"],
      consentRound: 1,
    },
    sourceLabel: "manual_import",
    tracks: [],
    transcriptSegments: [],
    minutes: [],
  };
  const form = () => main().querySelector<HTMLFormElement>("form[data-add-form]");
  const submit = () =>
    act(async () => {
      form()?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  const sent = (path: string) => {
    const call = vi
      .mocked(fetch)
      .mock.calls.findLast(([url, init]) => init?.method === "POST" && String(url).endsWith(path));
    return call && JSON.parse(String(call[1]?.body));
  };
  const tick = (value: string) =>
    click(main().querySelector<HTMLElement>(`input[type=checkbox][value="${value}"]`) ?? undefined);
  const options = (selector: string) =>
    [...main().querySelectorAll(`${selector} option`)].map((item) => item.textContent);

  beforeEach(() => {
    api["GET /progress"] = { ...(api["GET /progress"] as object), features: [FEATURE] };
    api["GET /tasks"] = { tasks: [task("t1"), task("t2", { parentTaskId: "t1" })] };
    api["GET /my-work"] = {
      tasks: [],
      progressPercent: null,
      completedWeight: 0,
      totalWeight: 0,
      countedTaskCount: 0,
      excludedParentCount: 0,
    };
    api["GET /documents/revisions"] = { revisions: [DOC] };
    api["GET /meetings"] = { history: [MEETING] };
  });

  it("adds a feature, shows the new data and puts focus back on the button", async () => {
    api["POST /features"] = () => Response.json({ feature: {} }, { status: 201 });
    await signIn();
    await click(button("เพิ่มฟีเจอร์", main()));
    expect(document.activeElement?.id).toBe("feature-title");
    await fill("#feature-title", " Billing ");
    await fill("#feature-ownerId", "u2");
    const loads = calls("GET /progress");
    await submit();
    expect(sent("/projects/p1/features")).toEqual({
      title: "Billing",
      description: "",
      ownerId: "u2",
    });
    expect(calls("GET /progress")).toBe(loads + 1);
    expect(document.body.textContent).toContain("เพิ่มฟีเจอร์แล้ว");
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(button("เพิ่มฟีเจอร์", main()));
  });

  it("keeps what was typed when saving fails, and says why in Thai", async () => {
    await signIn();
    await click(button("เพิ่มฟีเจอร์", main()));
    await fill("#feature-title", "Billing");
    for (const [reply, reason] of [
      [() => Response.json({ error: "x" }, { status: 403 }), "ไม่มีสิทธิ์"],
      [() => Response.json({ error: "Owner is gone" }, { status: 400 }), "Owner is gone"],
      [() => Promise.reject(new TypeError("offline")), "กดปุ่มรีเฟรชข้อมูล"],
    ] as const) {
      api["POST /features"] = reply;
      await submit();
      expect(document.querySelector("[role=alert]")?.textContent).toContain(reason);
      expect(main().querySelector<HTMLInputElement>("#feature-title")?.value).toBe("Billing");
    }
  });

  it("sends nothing while a required field is blank, and points at it", async () => {
    await signIn();
    await click(button("เพิ่มฟีเจอร์", main()));
    await fill("#feature-title", "   ");
    await submit();
    expect(calls("POST /features")).toBe(0);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("ชื่อฟีเจอร์");
    expect(document.activeElement?.id).toBe("feature-title");
  });

  describe("correcting and deleting a saved item (#141)", () => {
    const SAVED_FEATURE = {
      id: "f1",
      projectId: "p1",
      title: "Sign-in",
      description: "Old text",
      ownerId: "u2",
      status: "planned",
      version: 3,
    };
    const PLAN = {
      id: "a1",
      projectId: "p1",
      featureId: "f1",
      method: "GET",
      path: "/v1/me",
      environment: "development",
      ownerId: null,
      readiness: "ready",
      version: 2,
    };
    const patched = (path: string) => {
      const call = vi
        .mocked(fetch)
        .mock.calls.findLast(
          ([url, init]) => init?.method === "PATCH" && String(url).endsWith(path),
        );
      return call && JSON.parse(String(call[1]?.body));
    };
    /** What the page said that the reader saw, in the last request to delete this item. */
    const deleted = (path: string) => {
      const sent = vi
        .mocked(fetch)
        .mock.calls.findLast(
          ([url, init]) =>
            init?.method === "DELETE" && new URL(String(url)).pathname.endsWith(path),
        );
      return sent && Object.fromEntries(new URL(String(sent[0])).searchParams);
    };
    const value = (selector: string) =>
      main().querySelector<HTMLInputElement>(selector)?.value ?? null;
    const alertText = () => document.querySelector("[role=alert]")?.textContent ?? "";
    const openFeature = async () => {
      await signIn();
      await click(button("Sign-in", main()));
    };
    const question = () =>
      document.querySelector("dialog[aria-labelledby=confirm-title]") as HTMLElement;
    const confirm = (label: string) => click(button(label, question()));

    beforeEach(() => {
      api["GET /features"] = { features: [SAVED_FEATURE] };
      api["GET /api-plans"] = { plans: [PLAN] };
      api["PATCH /features/f1"] = { feature: {} };
      api["PATCH /tasks/t1"] = { task: {} };
      api["PATCH /api-plans/a1"] = { plan: {} };
    });

    it("shows a feature with every task in it, and closes it again", async () => {
      api["GET /tasks"] = { tasks: [task("t1"), task("t2", { ownerId: "u2" })] };
      await openFeature();
      expect(main().textContent).toContain("Old text");
      expect(main().textContent).toContain("งานในฟีเจอร์นี้ (2)");
      expect(main().textContent).toContain("Task t1");
      expect(main().textContent).toContain("Task t2");
      await click(button("Sign-in", main()));
      expect(main().textContent).not.toContain("Old text");
    });

    it("starts with the saved values and sends only what changed", async () => {
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      expect(value("#edit-f1-title")).toBe("Sign-in");
      expect(value("#edit-f1-description")).toBe("Old text");
      expect(value("#edit-f1-ownerId")).toBe("u2");
      await fill("#edit-f1-title", " Login ");
      await submit();
      expect(patched("/projects/p1/features/f1")).toEqual({ version: 3, title: "Login" });
      expect(document.body.textContent).toContain("แก้ไขฟีเจอร์แล้ว");
      expect(form()).toBeNull();
    });

    it.each([
      ["f1", "description", " New text ", { description: "New text" }],
      ["f1", "ownerId", "", { ownerId: null }],
      ["f1", "status", "in_progress", { status: "in_progress" }],
      ["t1", "title", "Other", { title: "Other" }],
      ["t1", "ownerId", "u2", { ownerId: "u2" }],
      ["t1", "weight", "5", { weight: 5 }],
      ["t2", "parentTaskId", "", { parentTaskId: null }],
      ["a1", "method", "POST", { method: "POST" }],
      ["a1", "environment", "production", { environment: "production" }],
      ["a1", "featureId", "", { featureId: null }],
      ["a1", "ownerId", "u2", { ownerId: "u2" }],
    ])("saves a change of %s %s and nothing else", async (id, field, typed, change) => {
      api["PATCH /tasks/t2"] = { task: {} };
      const [path, opener, version] = (
        {
          f1: ["features/f1", "แก้ไขฟีเจอร์ Sign-in", 3],
          t1: ["tasks/t1", "แก้ไขงาน Task t1", 1],
          t2: ["tasks/t2", "แก้ไขงาน Task t2", 1],
          a1: ["api-plans/a1", "แก้ไขแผน API GET /v1/me", 2],
        } as Record<string, [string, string, number]>
      )[id] as [string, string, number];
      if (id === "a1") await signIn("api");
      else await openFeature();
      await click(main().querySelector<HTMLElement>(`[aria-label="${opener}"]`) ?? undefined);
      await fill(`#edit-${id}-${field}`, typed);
      await submit();
      expect(patched(path)).toEqual({ version, ...change });
    });

    it("keeps the draft when a change is refused or the API does not answer", async () => {
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      await fill("#edit-f1-title", "Login");
      for (const [reply, reason] of [
        [() => Response.json({ error: "x" }, { status: 403 }), "แก้ไม่ได้"],
        [() => Promise.reject(new TypeError("offline")), "เชื่อมต่อ API ไม่สำเร็จ"],
      ] as const) {
        api["PATCH /features/f1"] = reply;
        await submit();
        expect(alertText()).toContain(reason);
        expect(value("#edit-f1-title")).toBe("Login");
      }
      api["PATCH /features/f1"] = { feature: {} };
      await submit();
      expect(patched("/features/f1")).toEqual({ version: 3, title: "Login" });
      expect(form()).toBeNull();
    });

    it("sends nothing when nothing changed", async () => {
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      await fill("#edit-f1-title", "Login");
      await fill("#edit-f1-title", "Sign-in");
      await submit();
      expect(calls("PATCH /features/f1")).toBe(0);
      expect(form()).toBeNull();
    });

    it("keeps the draft when somebody else was first, and saves on the newest version", async () => {
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      await fill("#edit-f1-title", "Login");
      api["PATCH /features/f1"] = () =>
        Response.json({ error: `${STALE_ITEM} feature version` }, { status: 409 });
      api["GET /features"] = {
        features: [{ ...SAVED_FEATURE, title: "Theirs", description: "New text", version: 4 }],
      };
      await submit();
      expect(alertText()).toContain("ถูกแก้หลังจากที่เปิดฟอร์มนี้");
      expect(value("#edit-f1-title")).toBe("Login");
      expect(value("#edit-f1-description")).toBe("New text");
      api["PATCH /features/f1"] = { feature: {} };
      await submit();
      expect(patched("/features/f1")).toEqual({ version: 4, title: "Login" });
    });

    it("asks to look again when the page already has a newer version", async () => {
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      await fill("#edit-f1-title", "Login");
      api["GET /features"] = { features: [{ ...SAVED_FEATURE, title: "Theirs", version: 4 }] };
      await click(button("รีเฟรชข้อมูล"));
      await submit();
      expect(calls("PATCH /features/f1")).toBe(0);
      expect(alertText()).toContain("ถูกแก้หลังจากที่เปิดฟอร์มนี้");
      await submit();
      expect(patched("/features/f1")).toEqual({ version: 4, title: "Login" });
    });

    it("keeps a draft with its own item", async () => {
      api["GET /progress"] = {
        ...(api["GET /progress"] as object),
        features: [FEATURE, { ...FEATURE, featureId: "f2", title: "Billing" }],
      };
      api["GET /features"] = {
        features: [SAVED_FEATURE, { ...SAVED_FEATURE, id: "f2", title: "Billing" }],
      };
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      await fill("#edit-f1-title", "Login");
      await click(button("Billing", main()));
      expect(form()).toBeNull();
      await click(button("แก้ไขฟีเจอร์", main()));
      expect(value("#edit-f2-title")).toBe("Billing");
      await click(button("Sign-in", main()));
      expect(value("#edit-f1-title")).toBe("Login");
    });

    it("keeps a draft with its own project and account", async () => {
      // Both projects answer with the same item here, so only the project tells the drafts apart.
      api["GET /projects"] = { projects: [PROJECT, { ...PROJECT, id: "p2", name: "Beacon" }] };
      api["GET /projects/p2"] = { project: { ...PROJECT, id: "p2", name: "Beacon" } };
      const openProject = (id: string) =>
        act(async () => {
          const select = document.querySelector<HTMLSelectElement>("aside select");
          if (!select) throw new Error("no project list");
          select.value = id;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        });
      const showFeature = async () => {
        if (!button("แก้ไขฟีเจอร์", main()) && !form()) await click(button("Sign-in", main()));
      };
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      await fill("#edit-f1-title", "Login");
      await openProject("p2");
      await showFeature();
      expect(form()).toBeNull();
      await click(button("แก้ไขฟีเจอร์", main()));
      expect(value("#edit-f1-title")).toBe("Sign-in");
      await openProject("p1");
      await showFeature();
      expect(value("#edit-f1-title")).toBe("Login");
      await click(button("ออกจากระบบ"));
      await openFeature();
      expect(form()).toBeNull();
      await click(button("แก้ไขฟีเจอร์", main()));
      expect(value("#edit-f1-title")).toBe("Sign-in");
    });

    it("moves a task, and keeps a main task with subtasks at the top", async () => {
      api["GET /progress"] = {
        ...(api["GET /progress"] as object),
        features: [FEATURE, { ...FEATURE, featureId: "f2", title: "Billing" }],
      };
      const { tasks } = api["GET /tasks"] as { tasks: Task[] };
      const other = { ...(tasks[0] as Task), id: "t9", title: "Other main task" };
      api["GET /tasks"] = { tasks: [...tasks, other] };
      await openFeature();
      await click(main().querySelector<HTMLElement>('[aria-label="แก้ไขงาน Task t2"]') ?? undefined);
      expect(options("#edit-t2-parentTaskId")).toContain("Other main task");
      await click(
        main().querySelector<HTMLElement>('[aria-label="แก้ไขงาน Other main task"]') ?? undefined,
      );
      expect(options("#edit-t9-parentTaskId")).toEqual(["ไม่มี เป็นงานหลัก", "Task t1"]);
      await click(main().querySelector<HTMLElement>('[aria-label="แก้ไขงาน Task t1"]') ?? undefined);
      expect(options("#edit-t1-parentTaskId")).toEqual(["ไม่มี เป็นงานหลัก"]);
      expect(main().textContent).toContain("งานนี้มีงานย่อย จึงเป็นงานหลักเท่านั้น");
      await fill("#edit-t1-featureId", "f2");
      await submit();
      expect(patched("/tasks/t1")).toEqual({ version: 1, featureId: "f2" });
    });

    it("keeps an owner whose name this account cannot see", async () => {
      api["GET /projects"] = { projects: [{ ...PROJECT, role: "member" }] };
      api["GET /projects/p1"] = { project: { ...PROJECT, role: "member" } };
      api["GET /team/admin"] = () => Response.json({ error: "x" }, { status: 403 });
      await openFeature();
      await click(button("แก้ไขฟีเจอร์", main()));
      expect(value("#edit-f1-ownerId")).toBe("u2");
      expect(options("#edit-f1-ownerId")).toContain("ผู้รับผิดชอบคนเดิม");
    });

    it("tells a duplicate API plan from a changed one", async () => {
      await signIn("api");
      await click(button("แก้ไขแผน API", main()));
      await fill("#edit-a1-path", "/v1/you");
      api["PATCH /api-plans/a1"] = () => Response.json({ error: "Duplicate" }, { status: 409 });
      await submit();
      expect(patched("/api-plans/a1")).toEqual({ version: 2, path: "/v1/you" });
      expect(alertText()).toContain("อยู่แล้ว");
      expect(value("#edit-a1-path")).toBe("/v1/you");
    });

    it("asks before it deletes, and says what goes with the item", async () => {
      api["DELETE /features/f1"] = { deleted: true };
      await openFeature();
      await click(button("ลบฟีเจอร์", main()));
      const dialog = question().textContent;
      expect(dialog).toContain("Sign-in");
      expect(dialog).toContain("งานทั้งหมด 2 งาน");
      expect(dialog).toContain("แผน API 1 รายการ");
      expect(calls("DELETE /features/f1")).toBe(0);
      api["GET /features"] = { features: [] };
      await confirm("ลบฟีเจอร์");
      expect(calls("DELETE /features/f1")).toBe(1);
      expect(document.body.textContent).toContain('ลบฟีเจอร์ "Sign-in" แล้ว');
      expect(main().textContent).not.toContain("Old text");
      expect(document.activeElement).toBe(main());
    });

    it("asks again when tasks were added after the page was read", async () => {
      api["DELETE /features/f1"] = () => Response.json({ error: "Stale" }, { status: 409 });
      await openFeature();
      await click(button("ลบฟีเจอร์", main()));
      const { tasks } = api["GET /tasks"] as { tasks: Task[] };
      api["GET /tasks"] = { tasks: [...tasks, { ...(tasks[0] as Task), id: "t9" }] };
      await confirm("ลบฟีเจอร์");
      expect(deleted("/features/f1")).toEqual({ version: "3", tasks: "2" });
      expect(alertText()).toContain("เปลี่ยนไป");
      api["DELETE /features/f1"] = { deleted: true };
      await click(button("ลบฟีเจอร์", main()));
      expect(question().textContent).toContain("งานทั้งหมด 3 งาน");
      await confirm("ลบฟีเจอร์");
      expect(deleted("/features/f1")).toEqual({ version: "3", tasks: "3" });
    });

    it("deletes an API plan, and says that its evidence goes with it", async () => {
      api["DELETE /api-plans/a1"] = { deleted: true };
      await signIn("api");
      await click(button("ลบแผน API", main()));
      expect(question().textContent).toContain("GET /v1/me");
      expect(question().textContent).toContain("หลักฐานความพร้อมของแผนนี้จะถูกลบไปด้วย");
      expect(calls("DELETE /api-plans/a1")).toBe(0);
      await confirm("ลบแผน API");
      expect(calls("DELETE /api-plans/a1")).toBe(1);
      expect(deleted("/api-plans/a1")).toEqual({ version: "2" });
    });

    const openMyWork = async () => {
      const mine = { taskId: "t1", title: "Task t1", status: "todo", weight: 1 };
      api["GET /my-work"] = {
        ...(api["GET /my-work"] as object),
        tasks: [{ ...mine, countedInTotal: true }],
      };
      await signIn("my-work");
    };

    it("corrects a task on the page of its owner", async () => {
      await openMyWork();
      await click(main().querySelector<HTMLElement>('[aria-label="แก้ไขงาน Task t1"]') ?? undefined);
      await fill("#edit-t1-title", "Other");
      await submit();
      expect(patched("/projects/p1/tasks/t1")).toEqual({ version: 1, title: "Other" });
      expect(form()).toBeNull();
    });

    it("names the subtasks that go with a task, and what a refusal means", async () => {
      await openMyWork();
      for (const [status, text] of [
        [404, "ถูกลบไปก่อนแล้ว"],
        [403, "ไม่มีสิทธิ์ลบ"],
        [500, "ลบงานไม่สำเร็จ"],
      ] as const) {
        api["DELETE /tasks/t1"] = () => Response.json({ error: "x" }, { status });
        await click(button("ลบงาน", main()));
        expect(question().textContent).toContain("งานย่อย 1 งาน");
        await confirm("ลบงาน");
        expect(document.body.textContent).toContain(text);
        expect(deleted("/tasks/t1")).toEqual({ version: "1", tasks: "1" });
      }
    });

    it("says when the API does not answer a deletion, and can try again", async () => {
      api["DELETE /features/f1"] = () => Promise.reject(new TypeError("offline"));
      await openFeature();
      await click(button("ลบฟีเจอร์", main()));
      await confirm("ลบฟีเจอร์");
      expect(alertText()).toContain("เชื่อมต่อ API ไม่สำเร็จ");
      expect(button("ลบฟีเจอร์", main())?.disabled).toBe(false);
      api["DELETE /features/f1"] = { deleted: true };
      await click(button("ลบฟีเจอร์", main()));
      await confirm("ลบฟีเจอร์");
      expect(document.body.textContent).toContain('ลบฟีเจอร์ "Sign-in" แล้ว');
    });

    it("gives a viewer no button to correct or delete", async () => {
      api["GET /projects"] = { projects: [{ ...PROJECT, role: "viewer" }] };
      api["GET /projects/p1"] = { project: { ...PROJECT, role: "viewer" } };
      for (const tab of ["overview", "my-work", "api"] as const) {
        await signIn(tab);
        if (tab === "overview") await click(button("Sign-in", main()));
        expect(main().querySelector("form"), tab).toBeNull();
        const labels = [...main().querySelectorAll("button")].map((item) => item.textContent);
        expect(
          labels.filter((label) => /แก้ไข|ลบ/.test(label ?? "")),
          tab,
        ).toEqual([]);
        await resetShell();
      }
    });
  });

  it("adds a person by email, and shows them in the list", async () => {
    const team = api["GET /team/admin"] as { members: object[] };
    api["POST /team/members"] = () => {
      const added = { userId: "u9", displayName: "pim", role: "viewer", status: "active" };
      api["GET /team/admin"] = {
        ...team,
        members: [...team.members, { ...added, email: "pim@example.com" }],
      };
      return Response.json({ member: {} }, { status: 201 });
    };
    await signIn("team");
    await click(button("เพิ่มสมาชิก", main()));
    expect(form()?.textContent).toContain("ไม่ส่งอีเมลเชิญ");
    expect(main().querySelector<HTMLInputElement>("#member-email")?.inputMode).toBe("email");
    expect(main().querySelector<HTMLSelectElement>("#member-role")?.value).toBe("member");
    await fill("#member-email", "pim@example.com");
    await fill("#member-role", "viewer");
    await submit();
    expect(sent("/projects/p1/team/members")).toEqual({ email: "pim@example.com", role: "viewer" });
    expect(document.body.textContent).toContain("เพิ่มสมาชิกแล้ว");
    expect(main().textContent).toContain("pim@example.com");
    expect(form()).toBeNull();
  });

  it("says why a person was not added, and keeps the email", async () => {
    await signIn("team");
    await click(button("เพิ่มสมาชิก", main()));
    // With the type email the browser stops the form with its own message, which may be in another
    // language.
    expect(main().querySelector<HTMLInputElement>("#member-email")?.type).toBe("text");
    await fill("#member-email", "dev@");
    expect(main().querySelector("form")?.checkValidity()).toBe(true);
    api["POST /team/members"] = () => Response.json({ error: "x" }, { status: 400 });
    await submit();
    expect(sent("/projects/p1/team/members")).toEqual({ email: "dev@", role: "member" });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("อีเมลนี้ไม่ถูกต้อง");
    await fill("#member-email", "dev@example.com");
    for (const [status, reason] of [
      [400, "อีเมลนี้ไม่ถูกต้อง"],
      [403, "ไม่มีสิทธิ์เพิ่มสมาชิก"],
      [409, "เฉพาะคนที่คุณมีสิทธิ์เปลี่ยน"],
    ] as const) {
      api["POST /team/members"] = () => Response.json({ error: "x" }, { status });
      await submit();
      expect(document.querySelector("[role=alert]")?.textContent).toContain(reason);
      expect(main().querySelector<HTMLInputElement>("#member-email")?.value).toBe(
        "dev@example.com",
      );
    }
  });

  it("lets a member or a viewer add nobody", async () => {
    api["GET /team/admin"] = () => Response.json({ error: "Forbidden" }, { status: 403 });
    for (const role of ["member", "viewer"]) {
      api["GET /projects/p1"] = { project: { ...PROJECT, role } };
      await signIn("team");
      expect(main().textContent, role).toContain("บัญชีนี้ไม่มีสิทธิ์จัดการทีม");
      expect(main().querySelector("[data-add-button], form"), role).toBeNull();
      await resetShell();
    }
  });

  it("offers no form to a member, even when the API sends the list of the team", async () => {
    const project = { ...PROJECT, role: "member" };
    api["GET /projects"] = { projects: [project] };
    api["GET /projects/p1"] = { project };
    await signIn("team");
    expect(main().textContent).toContain("สมาชิกโครงการ (");
    expect(main().querySelector("[data-add-button], form")).toBeNull();
  });

  it("offers the owner role to owners only", async () => {
    for (const role of ["owner", "maintainer"]) {
      const project = { ...PROJECT, role };
      api["GET /projects"] = { projects: [project] };
      api["GET /projects/p1"] = { project };
      await signIn("team");
      await click(button("เพิ่มสมาชิก", main()));
      const everyone = ["maintainer", "member", "viewer"];
      const expected = role === "owner" ? ["owner", ...everyone] : everyone;
      expect(options("#member-role")).toEqual(expected);
      expect(options("select[aria-label='เปลี่ยนบทบาทของ Dev']")).toEqual(expected);
      await resetShell();
    }
  });

  it("adds a task under a main task of the chosen feature only", async () => {
    api["GET /progress"] = {
      ...(api["GET /progress"] as object),
      features: [FEATURE, { ...FEATURE, featureId: "f2", title: "Billing" }],
    };
    api["POST /tasks"] = { task: {} };
    await signIn();
    await click(button("เพิ่มงาน", main()));
    await fill("#task-title", "Write tests");
    await fill("#task-featureId", "f1");
    expect(options("#task-parentTaskId")).toEqual(["ไม่มี เป็นงานหลัก", "Task t1"]);
    await fill("#task-parentTaskId", "t1");
    await fill("#task-featureId", "f2");
    expect(main().querySelector<HTMLSelectElement>("#task-parentTaskId")?.value).toBe("");
    await fill("#task-featureId", "f1");
    await fill("#task-parentTaskId", "t1");
    await fill("#task-weight", "3");
    await submit();
    expect(sent("/tasks")).toEqual({
      title: "Write tests",
      featureId: "f1",
      parentTaskId: "t1",
      ownerId: null,
      weight: 3,
    });
  });

  it("does not take the focus from a reader who has gone on with something else", async () => {
    let finish = () => {};
    api["POST /features"] = () =>
      new Promise<Response>((resolve) => {
        finish = () => resolve(Response.json({ feature: {} }, { status: 201 }));
      });
    await signIn();
    await click(button("เพิ่มฟีเจอร์", main()));
    await fill("#feature-title", "Billing");
    await submit();
    const scope = main().querySelector<HTMLElement>("#progress-scope");
    await act(async () => scope?.focus());
    await act(async () => finish());
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(scope);
  });

  it("gives a task from my work to the reader, and needs a feature first", async () => {
    api["POST /tasks"] = { task: {} };
    await signIn("my-work");
    await click(button("เพิ่มงาน", main()));
    expect(main().querySelector("#my-task-ownerId")).toBeNull();
    await fill("#my-task-title", "Mine");
    await submit();
    expect(sent("/tasks")).toMatchObject({ featureId: "f1", ownerId: "u1" });

    await resetShell();
    api["GET /progress"] = { ...(api["GET /progress"] as object), features: [] };
    await signIn("my-work");
    expect(button("เพิ่มงาน", main())).toBeUndefined();
    expect(main().textContent).toContain("ต้องมีฟีเจอร์ก่อน");
  });

  it("adds the first API plan and explains a duplicate", async () => {
    api["POST /api-plans"] = () => Response.json({ error: "exists" }, { status: 409 });
    await signIn("api");
    expect(main().textContent).toContain("ยังไม่มีแผน API");
    await click(button("เพิ่มแผน API", main()));
    await fill("#api-plan-method", "POST");
    await fill("#api-plan-path", "v1/payments");
    await submit();
    expect(calls("POST /api-plans")).toBe(0);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("/");
    await fill("#api-plan-path", "/v1/payments");
    await fill("#api-plan-environment", "staging");
    await submit();
    expect(sent("/api-plans")).toEqual({
      method: "POST",
      path: "/v1/payments",
      environment: "staging",
      featureId: null,
      ownerId: null,
    });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("มีแผน API");
  });

  it("adds a typed document, and a new revision that keeps the document's title", async () => {
    api["POST /documents/revisions"] = { revision: {} };
    await signIn("knowledge");
    await click(button("เพิ่มเอกสาร", main()));
    await fill("#document-title", "สรุป");
    await fill("#document-content", "เนื้อหา");
    await submit();
    expect(sent("/documents/revisions")).toEqual({
      title: "สรุป",
      filename: "document.md",
      mimeType: "text/markdown",
      content: "เนื้อหา",
    });
    await click(button("เพิ่มเอกสาร", main()));
    await fill("#document-documentId", "doc1");
    expect(main().querySelector("#document-title")).toBeNull();
    await fill("#document-content", "Rotate it twice.");
    await submit();
    expect(sent("/documents/revisions")).toEqual({
      documentId: "doc1",
      title: "Auth notes",
      filename: "auth.md",
      mimeType: "text/markdown",
      content: "Rotate it twice.",
    });
  });

  it("stores the typed text of a PDF's new revision as text", async () => {
    api["GET /documents/revisions"] = {
      revisions: [{ ...DOC, filename: "auth.v2.pdf", mimeType: "application/pdf" }],
    };
    api["POST /documents/revisions"] = { revision: {} };
    await signIn("knowledge");
    await click(button("เพิ่มเอกสาร", main()));
    await fill("#document-documentId", "doc1");
    await fill("#document-content", "Rotate it twice.");
    await submit();
    expect(sent("/documents/revisions")).toMatchObject({
      documentId: "doc1",
      filename: "auth.v2.txt",
      mimeType: "text/plain",
    });
  });

  it("refuses typed text that is too large, counted in bytes", async () => {
    await signIn("knowledge");
    await click(button("เพิ่มเอกสาร", main()));
    await fill("#document-title", "Long");
    await fill("#document-content", "ก".repeat(200_000));
    await submit();
    expect(calls("POST /documents/revisions")).toBe(0);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("512");
  });

  it("reads a chosen file, and refuses one that it cannot store as text", async () => {
    api["POST /documents/revisions"] = { revision: {} };
    await signIn("knowledge");
    await click(button("เพิ่มเอกสาร", main()));
    const choose = async (file: File) => {
      const input = main().querySelector<HTMLInputElement>("#document-file");
      if (!input) throw new Error("no file field");
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await act(async () => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    };
    const content = () => main().querySelector<HTMLTextAreaElement>("#document-content")?.value;
    // A browser reports no change when the same file is chosen again, unless the field was emptied.
    const emptied = vi.fn();
    const field = main().querySelector<HTMLInputElement>("#document-file") ?? undefined;
    if (field) Object.defineProperty(field, "value", { set: emptied, configurable: true });
    await click(field);
    expect(emptied).toHaveBeenCalledWith("");
    const alert = () => document.querySelector("[role=alert]")?.textContent;
    await choose(new File(["%PDF"], "plan.pdf"));
    expect(alert()).toContain(".md");
    await choose(new File([new Uint8Array([0xa1, 0xd2, 0xc3])], "old-thai.txt"));
    expect(alert()).toContain("UTF-8");
    await choose(new File(["a\0b"], "binary.txt"));
    expect(alert()).toContain("UTF-8");
    await choose(new File(["a".repeat(512 * 1024 + 1)], "over.txt"));
    expect(alert()).toContain("512");
    await choose(new File(["ก".repeat(200_000)], "big.txt"));
    expect(alert()).toContain("512");
    expect(content()).toBe("");
    await choose(new File(["a".repeat(512 * 1024)], "limit.txt"));
    expect(content()).toHaveLength(512 * 1024);
    await submit();
    expect(sent("/documents/revisions").filename).toBe("limit.txt");
    await click(button("เพิ่มเอกสาร", main()));
    await choose(new File(['{"a":1}'], "config.JSON"));
    expect(content()).toBe('{"a":1}');
    expect(main().querySelector<HTMLInputElement>("#document-title")?.value).toBe("config");
    await submit();
    expect(sent("/documents/revisions")).toEqual({
      title: "config",
      filename: "config.JSON",
      mimeType: "application/json",
      content: '{"a":1}',
    });
  });

  it("uses the file that was chosen last, also when an earlier one is read later", async () => {
    await signIn("knowledge");
    await click(button("เพิ่มเอกสาร", main()));
    const input = main().querySelector<HTMLInputElement>("#document-file");
    if (!input) throw new Error("no file field");
    const finish: Record<string, () => void> = {};
    for (const name of ["first", "second"]) {
      const file = new File(["x"], `${name}.md`);
      file.text = () =>
        new Promise((resolve) => {
          finish[name] = () => resolve(`text of ${name}`);
        });
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    }
    await act(async () => finish.second?.());
    await act(async () => finish.first?.());
    expect(main().querySelector<HTMLTextAreaElement>("#document-content")?.value).toBe(
      "text of second",
    );
    expect(main().querySelector("#document-file-hint")?.textContent).toContain("second.md");
  });

  it("offers the newest revision of each document, in whatever order they arrive", async () => {
    api["GET /documents/revisions"] = {
      revisions: [
        { ...DOC, id: "a1", documentId: "a", title: "A", revisionNumber: 1 },
        { ...DOC, id: "a2", documentId: "a", title: "A", revisionNumber: 2 },
        { ...DOC, id: "b2", documentId: "b", title: "B", revisionNumber: 2 },
        { ...DOC, id: "b1", documentId: "b", title: "B", revisionNumber: 1 },
      ],
    };
    await signIn("knowledge");
    await click(button("เพิ่มเอกสาร", main()));
    const options = main().querySelectorAll("#document-documentId option");
    expect([...options].slice(1).map((option) => option.textContent)).toEqual([
      "A (ตอนนี้รุ่น 2)",
      "B (ตอนนี้รุ่น 2)",
    ]);
  });

  it("keeps what the reader does while a file is still being read", async () => {
    await signIn("knowledge");
    const choose = async () => {
      const input = main().querySelector<HTMLInputElement>("#document-file");
      if (!input) throw new Error("no file field");
      let finish: (text: string) => void = () => {};
      const file = new File(["x"], "plan.md");
      file.text = () => new Promise((resolve) => (finish = resolve));
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
      return () => act(async () => finish("from the file"));
    };
    await click(button("เพิ่มเอกสาร", main()));
    const finishFirst = await choose();
    await fill("#document-title", "My own title");
    await finishFirst();
    expect(main().querySelector<HTMLInputElement>("#document-title")?.value).toBe("My own title");
    expect(main().querySelector<HTMLTextAreaElement>("#document-content")?.value).toBe(
      "from the file",
    );
    const finishSecond = await choose();
    await click(button("ยกเลิก", main()));
    await finishSecond();
    expect(main().querySelector("[data-add-form]")).toBeNull();
  });

  it("drafts a decision with its evidence under a key that no decision has", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-26T09:00:00.000Z"));
    api["POST /decisions"] = { decision: {} };
    await signIn("knowledge");
    await click(button("เสนอมติ", main()));
    await fill("#decision-title", "ใช้ Signed Webhook");
    await fill("#decision-decision", "Sign every webhook");
    await fill("#decision-rationale", "Proves the sender");
    await fill("#decision-alternatives", "Polling\n\n mTLS ");
    await tick("kyron://doc1/1");
    await submit();
    const first = sent("/decisions");
    expect(first).toMatchObject({
      title: "ใช้ Signed Webhook",
      decision: "Sign every webhook",
      rationale: "Proves the sender",
      alternatives: ["Polling", "mTLS"],
      sourceLocators: ["kyron://doc1/1"],
    });
    expect(first.decisionKey).toMatch(/^signed-webhook-[a-z0-9-]+$/);
    await click(button("เสนอมติ", main()));
    await fill("#decision-title", "ใช้ Signed Webhook");
    await fill("#decision-decision", "Sign every webhook");
    await fill("#decision-rationale", "In the same millisecond");
    await submit();
    expect(sent("/decisions").rationale).toBe("In the same millisecond");
    expect(sent("/decisions").decisionKey).not.toBe(first.decisionKey);
  });

  it("keeps the evidence of a draft that still opens, with or without another one", async () => {
    const [cited, gone, added] = [1, 2, 3].map(
      (number) => `kyron://projects/p1/documents/doc${number}/revisions/1`,
    );
    api["GET /documents/revisions"] = {
      revisions: [
        { ...DOC, sourceLocator: cited },
        { ...DOC, id: "rev3", documentId: "doc3", sourceLocator: added },
      ],
    };
    api["GET /decisions"] = {
      decisions: [
        {
          id: "d1",
          projectId: "p1",
          decisionKey: "webhook",
          revisionNumber: 1,
          title: "Webhook",
          decision: "Sign it",
          rationale: "Proof",
          alternatives: [],
          sourceLocators: [cited, gone, "https://example.com/pr/1"],
          status: "draft",
          reviewerId: null,
          effectiveAt: null,
          createdAt: "2026-12-22T09:00:00.000Z",
        },
      ],
    };
    api["POST /confirm"] = { decision: {} };
    await signIn("knowledge");
    await fill("#evidence-d1", added ?? "");
    await click(button("ยืนยันมติพร้อมแนบหลักฐาน", main()));
    expect(sent("/confirm").sourceLocators).toEqual([cited, "https://example.com/pr/1", added]);
    await fill("#evidence-d1", "");
    await click(button("ยืนยันมติพร้อมแนบหลักฐาน", main()));
    expect(sent("/confirm").sourceLocators).toEqual([cited, "https://example.com/pr/1"]);
    // A project without documents can still have a decision with other evidence.
    api["GET /documents/revisions"] = { revisions: [] };
    await resetShell();
    await signIn("knowledge");
    expect(main().querySelector("#evidence-d1")).toBeNull();
    await click(button("ยืนยันมติพร้อมแนบหลักฐาน", main()));
    expect(sent("/confirm").sourceLocators).toEqual(["https://example.com/pr/1"]);
  });

  it("records a finished meeting with the people who may take part", async () => {
    const team = api["GET /team/admin"] as { members: object[] };
    api["GET /team/admin"] = {
      ...team,
      members: [
        ...team.members,
        {
          userId: "u3",
          email: "v@example.com",
          displayName: "V",
          role: "viewer",
          status: "active",
        },
        {
          userId: "u4",
          email: "x@example.com",
          displayName: "X",
          role: "member",
          status: "revoked",
        },
      ],
    };
    api["POST /meetings"] = { meeting: {} };
    await signIn("meetings");
    await click(button("บันทึกประชุม", main()));
    const people = [...main().querySelectorAll<HTMLInputElement>("form input[type=checkbox]")];
    expect(people.map((item) => item.value).filter((value) => value !== "on")).toEqual(["u2"]);
    await fill("#meeting-title", "Retro");
    await fill("#meeting-purpose", "Learn");
    await submit();
    expect(calls("POST /meetings")).toBe(0);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("ผู้เข้าร่วม");
    await tick("u2");
    await fill("#meeting-retentionDays", "180");
    await submit();
    expect(sent("/meetings")).toMatchObject({
      title: "Retro",
      purpose: "Learn",
      retentionDays: 180,
      sourceKind: "manual_import",
      expectedParticipantIds: ["u2"],
    });
  });

  it("writes minutes for one meeting", async () => {
    api["POST /meetings/m1/minutes"] = { minutes: {} };
    await signIn("meetings");
    expect(main().textContent).toContain("ผู้เข้าร่วม 1 คน, ไม่ได้บันทึกเสียง");
    expect(main().textContent).not.toContain("ยินยอมแล้ว");
    await click(button("เขียนรายงาน", main()));
    await fill("#minutes-m1-summary", "We agreed.");
    await submit();
    expect(sent("/meetings/m1/minutes")).toEqual({ summary: "We agreed." });
    const written = {
      id: "x1",
      status: "draft",
      revisionNumber: 1,
      summary: "We agreed.",
      proposals: [],
    };
    api["GET /meetings"] = { history: [{ ...MEETING, minutes: [written] }] };
    await click(button("รีเฟรชข้อมูล"));
    expect(button("เขียนรายงาน", main())).toBeUndefined();
    expect(button("เขียนรายงานรุ่นใหม่", main())).toBeDefined();
  });

  it("offers no form to a viewer", async () => {
    api["GET /projects/p1"] = { project: { ...PROJECT, role: "viewer" } };
    for (const tab of ["overview", "my-work", "api", "knowledge", "meetings"] as const) {
      await signIn(tab);
      expect(main().querySelector("[data-add-button]"), tab).toBeNull();
      await resetShell();
    }
  });

  it("keeps a draft while the reader looks elsewhere, but not for the next account", async () => {
    api["GET /projects"] = { projects: [PROJECT, { ...PROJECT, id: "p2", name: "Beacon" }] };
    api["GET /projects/p2"] = { project: { ...PROJECT, id: "p2", name: "Beacon" } };
    const openProject = (id: string) =>
      act(async () => {
        const select = document.querySelector<HTMLSelectElement>("aside select");
        if (!select) throw new Error("no project list");
        select.value = id;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    const typed = () => main().querySelector<HTMLInputElement>("#feature-title")?.value;
    await signIn();
    await click(button("เพิ่มฟีเจอร์", main()));
    await fill("#feature-title", "Billing");
    await click(button("งานของฉัน"));
    await click(button("ภาพรวมและงาน"));
    expect(typed()).toBe("Billing");
    await openProject("p2");
    expect(typed()).toBeUndefined();
    await openProject("p1");
    expect(typed()).toBe("Billing");
    await click(button("ออกจากระบบ"));
    await signIn();
    expect(typed()).toBeUndefined();
  });

  it("keeps the text that was typed after the save was sent", async () => {
    let release = () => {};
    api["POST /features"] = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({}));
      });
    await signIn();
    await click(button("เพิ่มฟีเจอร์", main()));
    await fill("#feature-title", "Billing");
    await submit();
    await submit();
    expect(calls("POST /features")).toBe(1);
    await fill("#feature-title", "Reports");
    await act(async () => release());
    expect(main().querySelector<HTMLInputElement>("#feature-title")?.value).toBe("Reports");
  });
});

describe("leaving a project", () => {
  const CODE = { code: "ABCDE12345", expiresAt: "2026-12-25T09:10:00.000Z" };
  const OTHER = { ...PROJECT, id: "p2", slug: "beacon", name: "Beacon" };
  const openProject = (id: string) =>
    act(async () => {
      const select = document.querySelector<HTMLSelectElement>("aside select");
      if (!select) throw new Error("no project list");
      select.value = id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const openOther = () => openProject("p2");
  /** Holds the reply to one request until the returned function is called. An Error fails it. */
  const hold = (key: string, body: unknown) => {
    let release = () => {};
    api[key] = () =>
      new Promise<Response>((resolve, reject) => {
        release = () => {
          if (body instanceof Error) reject(body);
          else resolve(body instanceof Response ? body : Response.json(body));
        };
      });
    return () => act(async () => release());
  };
  beforeEach(() => {
    api["GET /projects"] = { projects: [PROJECT, OTHER] };
    api["GET /projects/p2"] = { project: OTHER };
    api["GET /github/repositories"] = {
      repositories: [{ id: "b1", repositoryId: "77", fullName: "atlas/web" }],
    };
  });

  it("does not load the project again when a change finishes after sign-out", async () => {
    for (const [tab, key, label] of [
      ["scheduling", "POST /respond", "ตอบรับ"],
      ["github", "POST /sync", "ซิงก์ตอนนี้"],
    ] as const) {
      const release = hold(key, {});
      await signIn(tab);
      await click(button(label, main()));
      const loads = calls("GET /progress");
      await click(button("ออกจากระบบ"));
      await release();
      expect(calls("GET /progress"), tab).toBe(loads);
      await resetShell();
    }
  });

  it("stays on the new project, without a message, when a change ends in the old one", async () => {
    for (const reply of [{}, new Error("offline")]) {
      const release = hold("POST /sync", reply);
      await signIn("github");
      await click(button("ซิงก์ตอนนี้", main()));
      await openOther();
      const before = document.body.textContent;
      await release();
      expect(document.querySelector<HTMLSelectElement>("aside select")?.value).toBe("p2");
      expect(document.body.textContent).toBe(before);
      await resetShell();
    }
  });

  it("gives the buttons back after a new sign-in and in another project", async () => {
    hold("POST /sync", {});
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    expect(button("ซิงก์ตอนนี้", main())?.disabled).toBe(true);
    await openOther();
    expect(button("ซิงก์ตอนนี้", main())?.disabled).toBe(false);

    await click(button("ซิงก์ตอนนี้", main()));
    await click(button("ออกจากระบบ"));
    await signIn("github");
    expect(button("ซิงก์ตอนนี้", main())?.disabled).toBe(false);
  });

  const answer = { status: "answered", answer: "LATE" };
  const questions = [
    { tab: "kyron", key: "POST /kyron/ask", label: "ถาม KYRON", reply: answer },
    {
      tab: "knowledge",
      key: "GET /documents/search",
      label: "ค้นหาเอกสาร",
      reply: { hits: [], searchMode: "lexical", embeddingVersion: "LATE" },
    },
    {
      tab: "meetings",
      key: "POST /meetings/suggest",
      label: "ส่งข้อความทดสอบ",
      reply: { silent: false, confirmedFacts: [], suggestions: [{ label: "idea", idea: "LATE" }] },
    },
  ] as const;

  it("sends a change once when the reader saves elsewhere and comes back", async () => {
    hold("POST /sync", {});
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    await openOther();
    await click(button("ซิงก์ตอนนี้", main()));
    expect(calls("POST /sync")).toBe(2);
    await openProject("p1");
    expect(button("ซิงก์ตอนนี้", main())?.disabled).toBe(true);
    await click(button("ซิงก์ตอนนี้", main()));
    expect(calls("POST /sync")).toBe(2);
  });

  it("does not let an old change free or lock a newer one in another project", async () => {
    const releases: (() => void)[] = [];
    api["POST /sync"] = () =>
      new Promise<Response>((resolve) => releases.push(() => resolve(Response.json({}))));
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    await openOther();
    await click(button("ซิงก์ตอนนี้", main()));
    await act(async () => releases[0]?.());
    expect(calls("POST /sync")).toBe(2);
    expect(main().querySelectorAll("button .animate-spin")).toHaveLength(1);
    await act(async () => releases[1]?.());
    expect(main().querySelector("button .animate-spin")).toBeNull();
    expect(button("ซิงก์ตอนนี้", main())?.disabled).toBe(false);
  });

  it.each([
    { tab: "github", key: "POST /sync", label: "ซิงก์ตอนนี้", saved: "ซิงก์ GitHub แล้ว" },
    { tab: "scheduling", key: "POST /respond", label: "ตอบรับ", saved: "บันทึกคำตอบแล้ว" },
  ] as const)("shows the result of $key once the reader is back in its project", async (change) => {
    const release = hold(change.key, {});
    await signIn(change.tab);
    await click(button(change.label, main()));
    await openOther();
    await openProject("p1");
    expect(button(change.label, main())?.disabled).toBe(true);
    expect(document.body.textContent).not.toContain(change.saved);
    const loads = calls("GET /progress");
    await release();
    // Without the reload the page would keep the data from before the change.
    expect(document.body.textContent).toContain(change.saved);
    expect(calls("GET /progress")).toBe(loads + 1);
    expect(document.querySelector<HTMLSelectElement>("aside select")?.value).toBe("p1");
  });

  it("asks for one Discord code, whichever project is open", async () => {
    const release = hold("POST /identities/discord/code", CODE);
    await signIn("onboarding");
    await click(button("ขอรหัสเชื่อม Discord", main()));
    await openOther();
    expect(button("ขอรหัสเชื่อม Discord", main())?.disabled).toBe(true);
    await click(button("ขอรหัสเชื่อม Discord", main()));
    expect(calls("POST /identities/discord/code")).toBe(1);
    await release();
    expect(main().textContent).toContain(CODE.code);
    expect(button("ขอรหัสเชื่อม Discord", main())?.disabled).toBe(false);
  });

  it("drops a change that ends after access was removed", async () => {
    const endChange = hold("POST /sync", {});
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    expect(calls("POST /sync")).toBe(1);
    api["GET /progress"] = () => new Response(null, { status: 403 });
    await click(button("รีเฟรชข้อมูล", main()));
    const before = document.body.textContent;
    const loads = calls("GET /projects/p1");
    await endChange();
    expect(calls("GET /projects/p1")).toBe(loads);
    expect(document.body.textContent).toBe(before);
  });

  it("takes a message about the project off the screen when access was removed", async () => {
    api["POST /sync"] = () => Response.json({ error: "x" }, { status: 400 });
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    expect(document.body.textContent).toContain("ซิงก์ GitHub ไม่สำเร็จ");
    api["GET /progress"] = () => new Response(null, { status: 403 });
    await click(button("รีเฟรชข้อมูล", main()));
    expect(main().textContent).toContain("ไม่มีสิทธิ์");
    expect(document.body.textContent).not.toContain("ซิงก์ GitHub ไม่สำเร็จ");
  });

  it("takes the message off the screen when the project cannot be loaded again", async () => {
    const release = hold("POST /sync", {});
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    api["GET /projects/p1"] = () => new Response(null, { status: 403 });
    await release();
    expect(main().textContent).toContain("ไม่มีสิทธิ์");
    expect(document.querySelector("[aria-label=ปิดข้อความ]")).toBeNull();
  });

  it("keeps the open project working when another one is refused late", async () => {
    api["POST /sync"] = {};
    const release = hold("GET /projects/p2", new Response(null, { status: 403 }));
    await signIn("github");
    await openOther();
    await openProject("p1");
    await release();
    await click(button("ซิงก์ตอนนี้", main()));
    expect(document.querySelector("[aria-label=ปิดข้อความ]")).not.toBeNull();
  });

  it("closes a question about the project when access was removed", async () => {
    await signIn("team");
    await click(button("เพิกถอนสิทธิ์"));
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Dev");
    api["GET /progress"] = () => new Response(null, { status: 403 });
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(main().textContent).toContain("ไม่มีสิทธิ์");
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("goes back to the first GitHub page when a change ends", async () => {
    api["GET /github/activity"] = { items: [ACTIVITY], total: 40, freshness: FRESH };
    const release = hold("POST /sync", {});
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    await click(button("ความเคลื่อนไหว GitHub"));
    await click(button("ถัดไป", main()));
    expect(main().textContent).toContain("หน้า 2 จาก 2");
    await release();
    expect(lastUrl("/github/activity")).toContain("page=1&");
    expect(main().textContent).toContain("หน้า 1 จาก 2");
  });

  it("names the project that is open in the address", async () => {
    await signIn();
    expect(window.location.search).toContain("project=p1");
    await openOther();
    expect(window.location.search).toContain("project=p2");
  });

  it("stays on the page that was opened while a change was being saved", async () => {
    const release = hold("POST /sync", {});
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    await click(button("ถาม KYRON"));
    expect(window.location.search).toContain("tab=kyron");
    await release();
    expect(window.location.search).toContain("tab=kyron");
  });

  it.each([
    { tab: "github", key: "POST /sync", label: "ซิงก์ตอนนี้" },
    { tab: "scheduling", key: "POST /respond", label: "ตอบรับ" },
  ] as const)("keeps the scope that was chosen while $key was running", async (change) => {
    const release = hold(change.key, {});
    await signIn(change.tab);
    await click(button(change.label, main()));
    await click(button("ภาพรวมและงาน"));
    await fill("#progress-scope", "top_level_only");
    const loads = calls("GET /progress");
    await release();
    expect(calls("GET /progress")).toBe(loads + 1);
    expect(lastUrl("/progress")).toContain("scope=top_level_only");
    expect(main().querySelector<HTMLSelectElement>("#progress-scope")?.value).toBe(
      "top_level_only",
    );
  });

  it("takes a message off the screen when another project opens", async () => {
    api["POST /sync"] = () => new Response(null, { status: 500 });
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    expect(document.body.textContent).toContain("ซิงก์ GitHub ไม่สำเร็จ");
    await openOther();
    expect(document.body.textContent).not.toContain("ซิงก์ GitHub ไม่สำเร็จ");
  });

  it.each([
    { tab: "github", key: "POST /sync", label: "ซิงก์ตอนนี้" },
    { tab: "onboarding", key: "POST /identities/discord/code", label: "ขอรหัสเชื่อม Discord" },
  ] as const)("shows no message for $key after sign-out", async ({ tab, key, label }) => {
    const release = hold(key, {});
    await signIn(tab);
    await click(button(label, main()));
    await click(button("ออกจากระบบ"));
    const before = document.body.textContent;
    await release();
    expect(document.body.textContent).toBe(before);
  });

  it("still tells the result of a change to the account, which belongs to no project", async () => {
    const release = hold("POST /identities/discord/code", new Response(null, { status: 503 }));
    await signIn("onboarding");
    await click(button("ขอรหัสเชื่อม Discord", main()));
    await openOther();
    await release();
    expect(document.body.textContent).toContain("ยังไม่ได้ตั้งค่า Discord bot");
  });

  it.each(questions)("shows the reply to $key in the project that asked", async (question) => {
    const release = hold(question.key, question.reply);
    await signIn(question.tab);
    await click(button(question.label, main()));
    await release();
    expect(main().textContent).toContain("LATE");
  });

  it.each(questions)("sends one $key when the button is tapped twice", async (question) => {
    const release = hold(question.key, question.reply);
    await signIn(question.tab);
    const ask = button(question.label, main());
    await act(async () => {
      ask?.click();
      ask?.click();
    });
    expect(calls(question.key)).toBe(1);
    await release();
    expect(main().textContent).toContain("LATE");
  });

  it.each(questions)("drops a late reply to $key after sign-out", async (question) => {
    for (const reply of [question.reply, new Error("offline")]) {
      const release = hold(question.key, reply);
      await signIn(question.tab);
      await click(button(question.label, main()));
      await click(button("ออกจากระบบ"));
      const before = document.body.textContent;
      await release();
      expect(document.body.textContent).toBe(before);
    }
  });

  it.each(questions)("drops a late reply to $key in another project", async (question) => {
    for (const reply of [question.reply, new Error("offline")]) {
      const release = hold(question.key, reply);
      await signIn(question.tab);
      await click(button(question.label, main()));
      await openOther();
      expect(button(question.label, main())?.disabled).toBe(false);
      const before = document.body.textContent;
      await release();
      expect(document.body.textContent).toBe(before);
      await resetShell();
    }
  });

  it.each(questions)(
    "drops a late reply to $key after leaving and coming back",
    async (question) => {
      const release = hold(question.key, question.reply);
      await signIn(question.tab);
      await click(button(question.label, main()));
      await openOther();
      await openProject("p1");
      expect(main().querySelector("button .animate-spin")).toBeNull();
      expect(button(question.label, main())?.disabled).toBe(false);
      await release();
      expect(main().textContent).not.toContain("LATE");
    },
  );

  it.each(questions)("keeps waiting for the newer $key when an old one ends", async (question) => {
    const releaseOld = hold(question.key, question.reply);
    await signIn(question.tab);
    await click(button(question.label, main()));
    await openOther();
    const releaseNew = hold(question.key, question.reply);
    await click(button(question.label, main()));
    await releaseOld();
    expect(main().querySelector("button .animate-spin")).not.toBeNull();
    expect(main().textContent).not.toContain("LATE");
    await releaseNew();
    expect(main().querySelector("button .animate-spin")).toBeNull();
    expect(main().textContent).toContain("LATE");
  });
});

describe("changing the page", () => {
  const value = (selector: string) => main().querySelector<HTMLInputElement>(selector)?.value;
  const leaveAndReturn = async (title: string) => {
    await click(button("ภาพรวมและงาน"));
    await click(button(title));
  };

  it("counts the parts of a found document from one", async () => {
    const hit = {
      passageId: "ps1",
      title: "Webhook notes",
      revisionNumber: 2,
      passageIndex: 0,
      snippet: "Signed",
      hybridScore: 1,
      embeddingVersion: "v1",
      sourceLocator: "doc:notes",
      passageLocator: "doc:notes#p=0",
    };
    api["GET /documents/search"] = { hits: [hit], searchMode: "lexical", embeddingVersion: "v1" };
    await signIn("knowledge");
    await fill("#document-search", "webhook");
    await click(button("ค้นหาเอกสาร", main()));
    expect(main().textContent).toContain("รุ่น 2 ส่วนที่ 1");
  });

  it("keeps the search, its hits and the chosen evidence", async () => {
    api["GET /documents/search"] = { hits: [], searchMode: "lexical", embeddingVersion: "KEPT" };
    api["GET /documents/revisions"] = {
      revisions: [
        {
          id: "doc1",
          title: "Webhook notes",
          filename: "notes.md",
          sha256: "0123456789abcdef",
          sourceLocator: "doc:notes",
          revisionNumber: 1,
          content: "Notes",
        },
      ],
    };
    api["GET /decisions"] = {
      decisions: [
        {
          id: "d1",
          decisionKey: "sync-transport",
          title: "Sync transport",
          status: "draft",
          revisionNumber: 1,
          decision: "Use webhooks",
          rationale: "Faster",
          alternatives: [],
          sourceLocators: [],
          reviewerId: null,
          effectiveAt: null,
        },
      ],
    };
    await signIn("knowledge");
    await fill("#document-search", "polling");
    await fill("#evidence-d1", "doc:notes");
    await click(button("ค้นหาเอกสาร", main()));
    expect(main().textContent).toContain("KEPT");
    await leaveAndReturn("คลังความรู้และมติ");
    expect(value("#document-search")).toBe("polling");
    expect(value("#evidence-d1")).toBe("doc:notes");
    expect(main().textContent).toContain("KEPT");
  });

  it("keeps the KYRON question, its date and the answer", async () => {
    api["POST /kyron/ask"] = { status: "answered", answer: "KEPT" };
    await signIn("kyron");
    await fill("#kyron-question", "PR 7?");
    await fill("#kyron-as-of", "2026-12-01T00:00:00.000Z");
    await click(button("ถาม KYRON", main()));
    expect(main().textContent).toContain("KEPT");
    await leaveAndReturn("ถาม KYRON");
    expect(value("#kyron-question")).toBe("PR 7?");
    expect(value("#kyron-as-of")).toBe("2026-12-01T00:00:00.000Z");
    expect(main().textContent).toContain("KEPT");
  });

  it("keeps the meeting message, the mention and the suggestion", async () => {
    api["POST /meetings/suggest"] = {
      silent: false,
      confirmedFacts: [],
      suggestions: [{ label: "idea", idea: "KEPT" }],
    };
    const mention = () => main().querySelector<HTMLInputElement>("input[type=checkbox]");
    await signIn("meetings");
    await fill("#meeting-message", "Add a queue?");
    await act(async () => mention()?.click());
    await click(button("ส่งข้อความทดสอบ", main()));
    expect(main().textContent).toContain("KEPT");
    await leaveAndReturn("การประชุมและรายงาน");
    expect(value("#meeting-message")).toBe("Add a queue?");
    expect(mention()?.checked).toBe(false);
    expect(main().textContent).toContain("KEPT");
  });
});

describe("signing out", () => {
  it("drops a project list that arrives afterwards", async () => {
    let release = () => {};
    api["GET /projects"] = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({ projects: [PROJECT] }));
      });
    await signIn();
    await click(button("ออกจากระบบ"));
    await act(async () => release());
    expect(calls("GET /projects/p1")).toBe(0);
    expect(main().textContent).not.toContain("Atlas");
  });
});

describe("KYRON answers", () => {
  it("are gone from the screen after sign-out", async () => {
    api["POST /kyron/ask"] = { status: "answered", answer: "PR 101 is merged" };
    await signIn("kyron");
    await act(async () => {
      main()
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(main().textContent).toContain("PR 101 is merged");
    await click(button("ออกจากระบบ"));
    expect(main().textContent).not.toContain("PR 101 is merged");
  });
});

describe("staying signed in", () => {
  const expired = () => new Response(null, { status: 401 });

  it("keeps the sign-in when the page is loaded again, until the reader signs out", async () => {
    await signIn("api");
    await reloadPage("api");
    expect(main().querySelector("#login-email")).toBeNull();
    expect(main().textContent).toContain("ยังไม่มีแผน API");
    expect(document.body.textContent).toContain("lead@example.com");
    expect(calls("POST /auth/session")).toBe(1);
    await click(button("ออกจากระบบ"));
    await reloadPage();
    expect(main().querySelector("#login-email")).not.toBeNull();
  });

  it.each(["GET /projects", "GET /projects/p1", "GET /progress"])(
    "asks for a new sign-in when the old one is over (%s)",
    async (key) => {
      await signIn();
      api[key] = expired;
      await reloadPage();
      expect(main().querySelector("#login-email")).not.toBeNull();
      expect(main().querySelector("[role=alert]")?.textContent).toContain("เซสชันหมดอายุ");
      expect(document.body.textContent).not.toContain("ไม่มีสิทธิ์");
      await reloadPage();
      expect(main().textContent).not.toContain("เซสชันหมดอายุ");
    },
  );

  const signInUntil = async (exp: number) => {
    vi.useFakeTimers();
    const body = btoa(JSON.stringify({ sub: "u1", exp }));
    api["POST /auth/session"] = {
      token: `${body}.signature`,
      user: { id: "u1", displayName: "Lead", email: "lead@example.com" },
    };
    await signIn();
  };

  it("closes an open page when the sign-in ends, without waiting for a click", async () => {
    await signInUntil(Date.now() + 3_600_000);
    await act(() => vi.advanceTimersByTimeAsync(3_590_000));
    expect(main().querySelector("h1")?.textContent).toBe("Atlas");
    api["GET /projects"] = expired;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(main().textContent).not.toContain("Sign-in work");
    expect(main().querySelector("[role=alert]")?.textContent).toContain("เซสชันหมดอายุ");
  });

  it("believes the server, not a computer whose clock is fast", async () => {
    await signInUntil(Date.now() - 3_600_000);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(main().querySelector("h1")?.textContent).toBe("Atlas");
    api["GET /projects"] = expired;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(main().querySelector("[role=alert]")?.textContent).toContain("เซสชันหมดอายุ");
  });

  it("closes an ended sign-in too when the server cannot be asked", async () => {
    await signInUntil(Date.now() + 3_600_000);
    api["GET /projects"] = () => Promise.reject(new TypeError("Failed to fetch"));
    await act(() => vi.advanceTimersByTimeAsync(3_610_000));
    expect(main().textContent).not.toContain("Sign-in work");
    expect(main().querySelector("[role=alert]")?.textContent).toContain("เซสชันหมดอายุ");
  });

  it("gives the typed text back to the same account only", async () => {
    const typed = () => main().querySelector<HTMLInputElement>("#feature-title")?.value;
    for (const next of ["u1", "u2"]) {
      await signIn();
      await click(button("เพิ่มฟีเจอร์", main()));
      await fill("#feature-title", "Billing");
      api["POST /features"] = expired;
      const form = main().querySelector("form[data-add-form]");
      await act(async () => {
        form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(main().textContent).toContain("เซสชันหมดอายุ");
      api["POST /auth/session"] = { token: "t2", user: { id: next, displayName: "A", email: "a" } };
      await signIn();
      expect(main().textContent).not.toContain("เซสชันหมดอายุ");
      expect(typed()).toBe(next === "u1" ? "Billing" : undefined);
      await resetShell();
    }
  });
});

describe("signing in through Supabase", () => {
  const SUPABASE = { url: "https://auth.test", publishableKey: "public-key" };
  const ALL_ON = {
    external: { google: true, azure: true, github: true, discord: true, email: true, slack: true },
    disable_signup: false,
    mailer_autoconfirm: false,
  };
  const problem = (error_code: string, status = 400) => Response.json({ error_code }, { status });
  const assign = vi.fn();
  beforeEach(() => {
    assign.mockClear();
    vi.spyOn(window.location, "assign").mockImplementation(assign);
  });
  const submit = () =>
    act(async () => {
      const form = main().querySelector("form");
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

  it("sends the password to Supabase only, and its token to KYRON", async () => {
    api["POST /auth/v1/token"] = { access_token: "supabase-token" };
    api["POST /auth/supabase/session"] = api["POST /auth/session"];
    await openShell("overview", null, SUPABASE);
    expect(main().textContent).not.toContain("ตัวอย่าง");
    expect(main().querySelector<HTMLInputElement>("#login-email")?.value).toBe("");
    await fill("#login-email", "owner@example.com");
    await fill("#login-password", "a long password");
    await submit();
    expect(main().querySelector("h1")?.textContent).toBe("Atlas");
    const sent = vi.mocked(fetch).mock.calls;
    const withPassword = sent.filter(([, init]) => String(init?.body).includes("a long password"));
    expect(withPassword.map(([url]) => new URL(String(url)).origin)).toEqual(["https://auth.test"]);
    const session = sent.find(([url]) => String(url).endsWith("/auth/supabase/session"));
    expect(session?.[1]?.headers).toMatchObject({ authorization: "Bearer supabase-token" });
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("a long password");
    expect(calls("POST /auth/session")).toBe(0);
  });

  it("says which part of the sign-in failed", async () => {
    await openShell("overview", null, SUPABASE);
    await fill("#login-email", "owner@example.com");
    await fill("#login-password", "wrong");
    for (const [token, session, text] of [
      [() => new Response(null, { status: 400 }), {}, "อีเมลหรือรหัสผ่านไม่ถูกต้อง"],
      [() => new Response(null, { status: 429 }), {}, "บ่อยเกินไป"],
      [() => new Response(null, { status: 503 }), {}, "ระบบเข้าสู่ระบบขัดข้อง"],
      [() => problem("email_not_confirmed"), {}, "ยังไม่ได้ยืนยันอีเมลนี้"],
      [{ access_token: "x" }, () => new Response(null, { status: 401 }), "KYRON ไม่รับ"],
      [{ access_token: "x" }, () => new Response(null, { status: 500 }), "เข้าสู่ระบบไม่สำเร็จ"],
      [() => Promise.reject(new TypeError("offline")), {}, "เชื่อมต่อ"],
    ] as const) {
      api["POST /auth/v1/token"] = token;
      api["POST /auth/supabase/session"] = session;
      await submit();
      expect(main().querySelector("#login-error")?.textContent).toContain(text);
    }
  });

  it("shows nothing but the sign-in until an account is open", async () => {
    await openShell("onboarding", null, SUPABASE);
    expect(document.querySelector("nav")).toBeNull();
    expect(main().querySelectorAll("section")).toHaveLength(1);
    api["POST /auth/v1/token"] = { access_token: "supabase-token" };
    api["POST /auth/supabase/session"] = api["POST /auth/session"];
    await submit();
    expect(document.querySelector("nav")).not.toBeNull();
    expect(document.activeElement).toBe(main());
    await click(button("ออกจากระบบ"));
    expect(document.querySelector("nav")).toBeNull();
    expect(main().querySelector("#login-email")).not.toBeNull();
  });

  it("offers only what is turned on in Supabase", async () => {
    const labels = () =>
      [...main().querySelectorAll("button")].map((item) => item.textContent?.trim());
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    expect(labels()).toEqual(["เข้าสู่ระบบ", "Google", "Microsoft", "GitHub", "Discord", "สมัครบัญชี"]);
    for (const [settings, expected] of [
      [{ ...ALL_ON, external: { github: true, email: true } }, ["เข้าสู่ระบบ", "GitHub", "สมัครบัญชี"]],
      [{ ...ALL_ON, external: { google: true } }, ["Google"]],
      [{ ...ALL_ON, external: { email: true }, disable_signup: true }, ["เข้าสู่ระบบ"]],
      [{ ...ALL_ON, external: { email: true }, mailer_autoconfirm: true }, ["เข้าสู่ระบบ"]],
      [() => new Response(null, { status: 500 }), ["เข้าสู่ระบบ", "ลองใหม่"]],
    ] as const) {
      await resetShell();
      api["GET /auth/v1/settings"] = settings;
      await openShell("overview", null, SUPABASE);
      expect(labels()).toEqual(expected);
    }
  });

  it("goes to the provider with a secret that stays in this tab", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    window.history.replaceState(null, "", "/?tab=team");
    await click(button("Google", main()));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const url = new URL(String(assign.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe("https://auth.test/auth/v1/authorize");
    const sent = Object.fromEntries(url.searchParams);
    expect(sent).toMatchObject({
      provider: "google",
      redirect_to: `${window.location.origin}/oauth/supabase/callback`,
      code_challenge_method: "s256",
      prompt: "select_account",
    });
    const { verifier, returnTo } = JSON.parse(sessionStorage.getItem("kyron.sign-in") ?? "{}");
    expect(returnTo).toBe("/?tab=team");
    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(url.href).not.toContain(verifier);
    expect(sent.code_challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));

    await click(button("Microsoft", main()));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(new URL(String(assign.mock.calls[1]?.[0])).searchParams.get("scopes")).toBe("email");
    expect(JSON.parse(sessionStorage.getItem("kyron.sign-in") ?? "{}").verifier).not.toBe(verifier);
    // In the Windows app the page stays, so it must say where to go on.
    expect(main().textContent).toContain("ทำต่อในเบราว์เซอร์");
  });

  it("starts one attempt when a provider is pressed twice", async () => {
    let finishHash = (_: ArrayBuffer) => {};
    const digest = vi.fn(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishHash = resolve;
        }),
    );
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(7),
      randomUUID: () => "id",
      subtle: { digest },
    });
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    await click(button("Google", main()));
    await click(button("GitHub", main()));
    expect(digest).toHaveBeenCalledOnce();
    await act(async () => finishHash(new ArrayBuffer(32)));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    // Where the page stays, another attempt is possible.
    expect(button("GitHub", main())?.disabled).toBe(false);
  });

  it("gives Supabase the secret itself where the browser cannot hash", async () => {
    // As on a test server in a private network, which has no HTTPS.
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(7),
      randomUUID: () => "id",
    });
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    await click(button("Google", main()));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const { searchParams } = new URL(String(assign.mock.calls[0]?.[0]));
    const { verifier } = JSON.parse(sessionStorage.getItem("kyron.sign-in") ?? "{}");
    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(searchParams.get("code_challenge_method")).toBe("plain");
    expect(searchParams.get("code_challenge")).toBe(verifier);
  });

  it("goes to no provider when the browser keeps nothing for this tab", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    const storage = window.sessionStorage;
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    await click(button("Google", main()));
    await vi.waitFor(() =>
      expect(main().querySelector("#login-error")?.textContent).toContain("เก็บข้อมูลชั่วคราว"),
    );
    vi.stubGlobal("sessionStorage", storage);
    expect(assign).not.toHaveBeenCalled();
  });

  const sent = (path: string) =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => new URL(String(url)).pathname === path)
      .map(([url, init]) => ({
        url: new URL(String(url)),
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body)),
      }));

  it("registers with name, email, and password and sends a PKCE confirmation link", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    api["POST /auth/v1/signup"] = { id: "u-new", email: "new@example.com" };
    await openShell("overview", null, SUPABASE);
    await click(button("สมัครบัญชี", main()));
    expect(document.activeElement?.id).toBe("login-name");

    await fill("#login-name", " Somchai ");
    await fill("#login-email", "new@example.com");
    await fill("#login-password", "a long password");
    await submit();

    const [signup] = sent("/auth/v1/signup");
    expect(signup?.url.searchParams.get("redirect_to")).toBe(
      `${window.location.origin}/oauth/supabase/callback`,
    );
    expect(signup?.headers).toMatchObject({ apikey: "public-key" });
    expect(signup?.body).toMatchObject({
      email: "new@example.com",
      password: "a long password",
      data: { full_name: "Somchai" },
      code_challenge_method: "s256",
    });
    expect(signup?.body.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(main().textContent).toContain("ส่งลิงก์ยืนยันไปที่ new@example.com แล้ว");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("a long password");
    const stored = JSON.parse(sessionStorage.getItem("kyron.sign-in") ?? "{}") as {
      verifier?: string;
    };
    expect(signup?.body.code_challenge).toBe(
      createHash("sha256")
        .update(stored.verifier ?? "")
        .digest("base64url"),
    );

    await submit();
    expect(document.activeElement?.id).toBe("login-email");
    expect(calls("POST /auth/v1/signup")).toBe(1);
    expect(calls("POST /auth/v1/resend")).toBe(0);
  });

  it("resends the confirmation email with fresh PKCE and returns to sign-in on request", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    api["POST /auth/v1/signup"] = { id: "u-new", email: "new@example.com" };
    api["POST /auth/v1/resend"] = {};
    await openShell("overview", null, SUPABASE);
    await click(button("สมัครบัญชี", main()));
    await fill("#login-name", "Somchai");
    await fill("#login-email", "new@example.com");
    await fill("#login-password", "a long password");
    await submit();

    const firstAttempt = sessionStorage.getItem("kyron.sign-in");
    await click(button("ส่งอีเมลยืนยันอีกครั้ง", main()));
    const [resend] = sent("/auth/v1/resend");
    expect(resend?.url.searchParams.get("redirect_to")).toBe(
      `${window.location.origin}/oauth/supabase/callback`,
    );
    expect(resend?.body).toMatchObject({
      type: "signup",
      email: "new@example.com",
      code_challenge_method: "s256",
    });
    const secondAttempt = sessionStorage.getItem("kyron.sign-in");
    expect(secondAttempt).not.toBeNull();
    expect(secondAttempt).not.toBe(firstAttempt);
    const secondVerifier = (JSON.parse(secondAttempt ?? "{}") as { verifier?: string }).verifier;
    expect(resend?.body.code_challenge).toBe(
      createHash("sha256")
        .update(secondVerifier ?? "")
        .digest("base64url"),
    );
    expect(main().textContent).toContain("ส่งอีเมลยืนยันใหม่แล้ว");

    api["POST /auth/v1/resend"] = () => problem("over_email_send_rate_limit", 429);
    await click(button("ส่งอีเมลยืนยันอีกครั้ง", main()));
    expect(main().querySelector("#login-error")?.textContent).toContain("ส่งอีเมลบ่อยเกินไป");
    expect(sessionStorage.getItem("kyron.sign-in")).toBe(secondAttempt);

    const storage = window.sessionStorage;
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    await click(button("ส่งอีเมลยืนยันอีกครั้ง", main()));
    expect(main().querySelector("#login-error")?.textContent).toContain("เก็บข้อมูลชั่วคราว");
    expect(calls("POST /auth/v1/resend")).toBe(2);
    vi.stubGlobal("sessionStorage", storage);

    await click(button("เปลี่ยนอีเมล", main()));
    expect(document.activeElement?.id).toBe("login-name");
    expect(main().querySelector<HTMLInputElement>("#login-email")?.value).toBe("new@example.com");
    expect(main().querySelector<HTMLInputElement>("#login-password")?.value).toBe("");

    await click(button("เข้าสู่ระบบ", main()));
    expect(document.activeElement?.id).toBe("login-email");
    expect(main().querySelector("#login-name")).toBeNull();
  });

  it("refuses registration when browser storage is blocked so no non-PKCE link is issued", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    await click(button("สมัครบัญชี", main()));
    await fill("#login-name", "Somchai");
    await fill("#login-email", "new@example.com");
    await fill("#login-password", "a long password");
    const storage = window.sessionStorage;
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    await submit();
    expect(main().querySelector("#login-error")?.textContent).toContain("เก็บข้อมูลชั่วคราว");
    expect(calls("POST /auth/v1/signup")).toBe(0);
    vi.stubGlobal("sessionStorage", storage);
  });

  it("stays on the registration form and clears PKCE attempt when signup fails", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    await openShell("overview", null, SUPABASE);
    await click(button("สมัครบัญชี", main()));
    await fill("#login-name", "Somchai");
    await fill("#login-email", "new@example.com");
    await fill("#login-password", "a long password");
    for (const [code, text] of [
      ["signup_disabled", "ปิดรับสมัคร"],
      ["email_address_invalid", "ตรวจตัวสะกด"],
      ["user_already_exists", "มีบัญชีที่ใช้อีเมลนี้อยู่แล้ว"],
      ["weak_password", "เดาง่าย"],
      ["over_email_send_rate_limit", "ส่งอีเมลบ่อยเกินไป"],
      ["something_new", "สมัครบัญชีไม่สำเร็จ"],
      ["constructor", "สมัครบัญชีไม่สำเร็จ"],
    ] as const) {
      api["POST /auth/v1/signup"] = () => problem(code, 422);
      await submit();
      expect(main().querySelector("#login-error")?.textContent).toContain(text);
      expect(main().querySelector("#login-name")).not.toBeNull();
      expect(sessionStorage.getItem("kyron.sign-in")).toBeNull();
    }
  });

  it("says so when the other ways to sign in are unknown, and asks again", async () => {
    api["GET /auth/v1/settings"] = () => new Response(null, { status: 500 });
    await openShell("overview", null, SUPABASE);
    expect(main().textContent).toContain("ตรวจวิธีเข้าสู่ระบบอื่นไม่สำเร็จ");
    api["GET /auth/v1/settings"] = ALL_ON;
    await click(button("ลองใหม่", main()));
    expect(main().textContent).not.toContain("ตรวจวิธีเข้าสู่ระบบอื่นไม่สำเร็จ");
    expect(button("Google", main())).toBeDefined();
  });

  it("forgets a provider sign-in once the person signs in another way, or out", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    api["POST /auth/v1/token"] = { access_token: "supabase-token" };
    api["POST /auth/supabase/session"] = api["POST /auth/session"];
    await openShell("overview", null, SUPABASE);
    await click(button("GitHub", main()));
    await vi.waitFor(() => expect(sessionStorage.getItem("kyron.sign-in")).not.toBeNull());
    sessionStorage.setItem("kyron.drafts", '{"userId":"u1","formDrafts":{}}');
    await submit();
    expect(sessionStorage.getItem("kyron.sign-in")).toBeNull();
    expect(sessionStorage.getItem("kyron.drafts")).toBeNull();

    sessionStorage.setItem("kyron.sign-in", '{"verifier":"v","returnTo":"/"}');
    sessionStorage.setItem("kyron.drafts", '{"userId":"u1","formDrafts":{}}');
    await click(button("ออกจากระบบ"));
    expect(sessionStorage.getItem("kyron.sign-in")).toBeNull();
    expect(sessionStorage.getItem("kyron.drafts")).toBeNull();
  });

  it("brings the forms back after a sign-in on another page", async () => {
    api["GET /auth/v1/settings"] = ALL_ON;
    keepSession({ token: "t", userId: "u1", userLabel: "Lead" });
    await openShell("overview", null, SUPABASE);
    await click(button("เพิ่มฟีเจอร์", main()));
    await fill("#feature-title", "Half written");
    api["GET /projects/p1"] = () => new Response(null, { status: 401 });
    api["GET /progress"] = () => new Response(null, { status: 401 });
    await click(button("รีเฟรชข้อมูล"));
    expect(main().textContent).toContain("เซสชันหมดอายุ");
    await click(button("GitHub", main()));
    await vi.waitFor(() => expect(assign).toHaveBeenCalled());

    // The answer page keeps the new session and opens this page again.
    api["GET /projects/p1"] = { project: PROJECT };
    api["GET /progress"] = {
      projectId: "p1",
      scope: "all_tasks",
      completedTasks: 0,
      totalTasks: 0,
      progressPercent: null,
      uncertainties: [],
      freshness: FRESH,
      features: [],
    };
    keepSession({ token: "t2", userId: "u1", userLabel: "Lead" });
    await reloadPage();
    expect(main().querySelector<HTMLInputElement>("#feature-title")?.value).toBe("Half written");
    expect(sessionStorage.getItem("kyron.drafts")).toBeNull();
  });

  it("tells a new account how to get into a project", async () => {
    api["GET /projects"] = { projects: [] };
    await signIn();
    expect(main().textContent).toContain("lead@example.com");
    expect(main().textContent).toContain("หน้าจัดการทีม");
  });
});

describe("real connections", () => {
  const row = (name: string) =>
    [...main().querySelectorAll("li")].find(
      (item) => item.querySelector("h2")?.textContent === name,
    ) as HTMLElement;
  const MODES = {
    assistant: "live",
    discordBot: "online",
    github: "live",
    googleCalendar: "live",
    temporaryData: false,
  };
  const CALENDAR = {
    id: "c1",
    provider: "google_calendar",
    accountEmail: "lead@example.com",
    scopes: ["a", "b"],
    status: "connected",
  };
  const REPO = { id: "b1", repositoryId: "77", fullName: "atlas/web" };

  it("shows what is really connected, not a switch", async () => {
    await signIn("integrations");
    expect(row("GitHub").textContent).toContain("ยังไม่ได้ผูก repository");
    expect(row("Discord").textContent).toContain("ยังไม่ได้ผูกห้อง");
    expect(row("Google Calendar").textContent).toContain("ยังไม่ได้เชื่อมต่อ");
    expect(button("เชื่อมต่อ", main())).toBeUndefined();
    await resetShell();

    api["GET /github/repositories"] = { repositories: [REPO] };
    api["GET /discord/channels"] = {
      channels: [{ guildId: "g1", channelId: "c1", channelName: "atlas-dev" }],
    };
    api["GET /calendar/google/status"] = { connection: CALENDAR };
    await signIn("integrations");
    for (const name of ["GitHub", "Discord", "Google Calendar"]) {
      expect(row(name).textContent, name).toContain("เชื่อมต่อแล้ว");
    }
    await resetShell();

    api["GET /connections"] = {
      ...MODES,
      discordBot: "offline",
      github: "sample",
      googleCalendar: "sample",
      temporaryData: true,
    };
    await signIn("integrations");
    expect(row("GitHub").textContent).toContain("ข้อมูลตัวอย่าง");
    expect(row("Google Calendar").textContent).toContain("ข้อมูลตัวอย่าง");
    expect(row("Discord").textContent).toContain("บอตออฟไลน์");
    expect(main().textContent).toContain("ข้อมูลจะหายเมื่อปิดเซิร์ฟเวอร์");
  });

  it("offers no setup for a service that the server does not have", async () => {
    api["GET /connections"] = { ...MODES, discordBot: "off", github: "off", googleCalendar: "off" };
    await signIn("integrations");
    for (const name of ["GitHub", "Discord", "Google Calendar"]) {
      expect(row(name).textContent, name).toContain("เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า");
      expect(button("ตั้งค่า", row(name)), name).toBeUndefined();
    }
    await resetShell();
    api["GET /connections"] = () => new Response(null, { status: 500 });
    await signIn("integrations");
    expect(row("GitHub").textContent).toContain("ตรวจสถานะไม่สำเร็จ");
  });

  const openRepositories = async () => {
    await signIn("integrations");
    await click(button("ตั้งค่า", row("GitHub")));
    await click(button("ผูก repository", main()));
  };
  const submitForm = () =>
    act(async () => {
      main()
        .querySelector("form[data-add-form]")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  const choices = () => [...main().querySelectorAll<HTMLInputElement>("input[type=radio]")];

  it("finds a repository in the list, connects it and reads it at once", async () => {
    api["GET /repositories/available"] = { repositories: ["atlas/api", "atlas/web", "beta/docs"] };
    api["POST /github/repositories"] = { repository: REPO };
    api["POST /repositories/77/sync"] = { status: "fresh", syncedItems: 3 };
    api["GET /github/repositories"] = { repositories: [{ ...REPO, fullName: "atlas/api" }] };
    await openRepositories();
    expect(document.activeElement?.id).toBe("github-repo-search");
    expect(choices().map(({ value }) => value)).toEqual(["atlas/api", "atlas/web", "beta/docs"]);
    expect(choices()[0]?.disabled).toBe(true);
    expect(choices()[0]?.closest("label")?.textContent).toContain("ผูกแล้ว");

    await submitForm();
    expect(document.body.textContent).toContain("กรุณาเลือก repository");
    expect(calls("POST /github/repositories")).toBe(0);

    await fill("#github-repo-search", " WEB ");
    expect(choices().map(({ value }) => value)).toEqual(["atlas/web"]);
    await click(choices()[0]);
    await fill("#github-repo-search", "docs");
    expect(choices().map(({ value }) => value)).toEqual(["atlas/web", "beta/docs"]);
    expect(choices()[0]?.checked).toBe(true);

    api["GET /github/repositories"] = { repositories: [REPO] };
    await submitForm();
    const bind = vi
      .mocked(fetch)
      .mock.calls.find(
        ([url, init]) => init?.method === "POST" && String(url).endsWith("/github/repositories"),
      );
    expect(JSON.parse(String(bind?.[1]?.body))).toEqual({ fullName: "atlas/web" });
    expect(calls("POST /repositories/77/sync")).toBe(1);
    expect(row("GitHub").textContent).toContain("เชื่อมต่อแล้ว");
  });

  it("says why there is no repository to choose, and loads the list again", async () => {
    api["GET /repositories/available"] = () => new Response(null, { status: 502 });
    await openRepositories();
    expect(main().querySelector("[role=alert]")?.textContent).toContain("โหลดรายการ");
    api["GET /repositories/available"] = { repositories: [] };
    await click(button("โหลดรายการใหม่", main()));
    expect(main().textContent).toContain("ยังไม่มี repository ที่ KYRON อ่านได้");
    api["GET /repositories/available"] = { repositories: ["atlas/web"] };
    await click(button("โหลดรายการใหม่", main()));
    expect(choices()).toHaveLength(1);
    await fill("#github-repo-search", "nothing");
    expect(main().textContent).toContain("ไม่พบ repository");
  });

  it("sends the reader to Google, and to no other address", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    await signIn("integrations");
    await click(button("ตั้งค่า", row("Google Calendar")));
    expect(main().querySelector("input[type=password]")).toBeNull();
    api["POST /calendar/google/start"] = { url: "https://evil.test/o/oauth2/v2/auth" };
    await click(button("เชื่อมด้วยบัญชี Google", main()));
    expect(assign).not.toHaveBeenCalled();
    const url = "https://accounts.google.com/o/oauth2/v2/auth?state=s";
    api["POST /calendar/google/start"] = { url };
    await click(button("เชื่อมด้วยบัญชี Google", main()));
    expect(assign).toHaveBeenCalledExactlyOnceWith(url);
    expect(readOpenProject()).toBe("p1");
    assign.mockRestore();
  });

  it("clears the calendar's status once it is revoked", async () => {
    api["GET /calendar/google/status"] = { connection: CALENDAR };
    api["POST /calendar/google/revoke"] = { revoked: true, revokedAtGoogle: false };
    await signIn("integrations");
    await click(button("ตั้งค่า", row("Google Calendar")));
    api["GET /calendar/google/status"] = { connection: { ...CALENDAR, status: "revoked" } };
    await click(button("เลิกเชื่อมปฏิทิน", main()));
    expect(row("Google Calendar").textContent).toContain("การเชื่อมต่อสิ้นสุดแล้ว");
    expect(button("เชื่อมด้วยบัญชี Google", main())).toBeDefined();
    expect(document.body.textContent).toContain("myaccount.google.com");
  });

  it("asks to connect again only when the permission is really gone", async () => {
    api["GET /calendar/google/status"] = { connection: CALENDAR };
    await signIn("integrations");
    await click(button("ตั้งค่า", row("Google Calendar")));
    for (const [status, text] of [
      [502, "ถ้ายังไม่สำเร็จ ให้กดเลิกเชื่อมปฏิทินแล้วเชื่อมใหม่"],
      [403, "กรุณาเชื่อมใหม่"],
    ] as const) {
      api["GET /calendar/google/read-check"] = () => new Response(null, { status });
      await click(button("ตรวจสิทธิ์", main()));
      expect(document.body.textContent).toContain(text);
    }
  });

  it("says when KYRON answers without the real AI", async () => {
    await signIn("kyron");
    expect(main().textContent).not.toContain("คำตอบตัวอย่าง");
    await resetShell();
    api["GET /connections"] = { ...MODES, assistant: "sample" };
    await signIn("kyron");
    expect(main().textContent).toContain("คำตอบตัวอย่าง");
  });
});

describe("linked accounts", () => {
  it("lists them and removes one after a confirmation", async () => {
    api["GET /identities"] = {
      identities: [{ provider: "discord", externalId: "42", verified: true }],
    };
    api["DELETE /identities/discord/42"] = { unlinked: true };
    await signIn("onboarding");
    expect(main().querySelector("#link-provider")).toBeNull();
    expect(main().textContent).toContain("ยืนยันแล้ว");
    await click(button("เลิกเชื่อม", main()));
    expect(calls("DELETE /identities/discord/42")).toBe(0);
    api["GET /identities"] = { identities: [] };
    await click(button("เลิกเชื่อม", document.querySelector("dialog[open]") ?? undefined));
    expect(calls("DELETE /identities/discord/42")).toBe(1);
    expect(main().textContent).toContain("ยังไม่มีบัญชีที่เชื่อม");
  });
});

describe("meeting times", () => {
  const HOUR = 3_600_000;
  const local = (ms: number) => {
    const at = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
    return at.toISOString().slice(0, 16);
  };
  const submit = () =>
    act(async () => {
      main()
        .querySelector("form[data-add-form]")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  const body = (path: string) => {
    const call = vi
      .mocked(fetch)
      .mock.calls.findLast(([url, init]) => init?.method === "POST" && String(url).endsWith(path));
    return call && JSON.parse(String(call[1]?.body));
  };

  it("refuses a time that has passed, and an answer date after the start", async () => {
    await signIn("scheduling");
    await click(button("สร้างคำขอนัดหมาย", main()));
    await fill("#schedule-title", "Review");
    await click(main().querySelector<HTMLElement>("input[type=checkbox][value=u2]") ?? undefined);
    for (const [field, at, text] of [
      ["start", Date.now() - HOUR, "เวลาเริ่มต้องอยู่ในอนาคต"],
      ["end", Date.now() + HOUR, "เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่ม"],
      ["expires", Date.now() - HOUR, "เวลาหมดเขตตอบต้องอยู่ในอนาคต"],
      ["expires", Date.now() + 30 * 24 * HOUR, "เวลาหมดเขตตอบต้องไม่เกินเวลาเริ่ม"],
    ] as const) {
      const input = main().querySelector<HTMLInputElement>(`#schedule-${field}`);
      const before = input?.value ?? "";
      await fill(`#schedule-${field}`, local(at));
      await submit();
      expect(document.body.textContent).toContain(text);
      await fill(`#schedule-${field}`, before);
    }
    expect(calls("POST /scheduling/requests")).toBe(0);
  });

  it("sends the request to the inbox and to Discord, and keeps the form on another page", async () => {
    api["POST /scheduling/requests"] = { request: { id: "r9" } };
    api["POST /r9/deliver"] = {};
    await signIn("scheduling");
    await click(button("สร้างคำขอนัดหมาย", main()));
    await fill("#schedule-title", "Review");
    await click(button("ภาพรวมและงาน"));
    await click(button("นัดหมายและแจ้งเตือน"));
    expect(main().querySelector<HTMLInputElement>("#schedule-title")?.value).toBe("Review");
    await click(main().querySelector<HTMLElement>("input[type=checkbox][value=u2]") ?? undefined);
    await submit();
    const sent = body("/scheduling/requests");
    expect(sent).toMatchObject({ title: "Review", participantIds: ["u2"] });
    expect(sent.expiresAt).toBe(sent.slotStart);
    expect(body("/r9/deliver")).toEqual({ channels: ["web_inbox", "discord_card"] });
    expect(main().querySelector("form[data-add-form]")).toBeNull();
  });

  it("says so when the request was saved but not sent", async () => {
    api["POST /scheduling/requests"] = { request: { id: "r9" } };
    api["POST /r9/deliver"] = () => new Response(null, { status: 500 });
    await signIn("scheduling");
    await click(button("สร้างคำขอนัดหมาย", main()));
    await fill("#schedule-title", "Review");
    await click(main().querySelector<HTMLElement>("input[type=checkbox][value=u2]") ?? undefined);
    await submit();
    expect(document.body.textContent).toContain("ยังส่งการแจ้งเตือนไม่สำเร็จ");
  });

  it("lets the organizer or a manager offer another time", async () => {
    const future = new Date(Date.now() + 48 * HOUR).toISOString();
    const show = (request: object, role = "owner") => {
      api["GET /projects/p1"] = { project: { ...PROJECT, role } };
      api["GET /scheduling/requests"] = {
        requests: [{ id: "r1", ...SLOT, expiresAt: future, ...request }],
      };
    };
    const offer = () => button("เสนอเวลาใหม่", main());
    for (const [request, role, offered] of [
      [{ status: "discuss" }, "owner", true],
      [{ status: "declined" }, "owner", true],
      [{ status: "conflict" }, "owner", true],
      [{ status: "expired" }, "owner", true],
      [{ status: "pending", expiresAt: "2026-01-01T00:00:00.000Z" }, "owner", true],
      [{ status: "discuss", organizerId: "u1" }, "member", true],
      [{ status: "discuss" }, "member", false],
      [{ status: "pending" }, "owner", false],
      [{ status: "booked", expiresAt: "2026-01-01T00:00:00.000Z" }, "owner", false],
    ] as const) {
      show(request, role);
      await signIn("scheduling");
      expect(offer() !== undefined, JSON.stringify({ request, role })).toBe(offered);
      await resetShell();
    }

    show({ status: "discuss", version: 3 });
    api["POST /r1/reschedule"] = { request: { id: "r1" } };
    api["POST /r1/deliver"] = {};
    await signIn("scheduling");
    await click(offer());
    await submit();
    expect(body("/r1/reschedule")).toMatchObject({ expectedVersion: 3 });
    expect(calls("POST /r1/deliver")).toBe(1);
  });

  it("explains why a booking did not work, and what to do next", async () => {
    const future = new Date(Date.now() + 48 * 3_600_000).toISOString();
    api["GET /scheduling/requests"] = {
      requests: [{ id: "r1", ...SLOT, status: "approved", expiresAt: future }],
    };
    await signIn("scheduling");
    for (const [status, reply, ...texts] of [
      [409, { outcome: "conflict", conflictingParticipants: ["u2"] }, "Dev ไม่ว่าง", "เสนอเวลาใหม่"],
      [409, { outcome: "conflict", conflictingParticipants: [] }, "ถูกลบ", "เสนอเวลาใหม่"],
      [
        409,
        { outcome: "calendar_unavailable", unreadableParticipants: ["u1", "u2"] },
        "คุณ, Dev",
        "กดปุ่มเดิมอีกครั้ง",
      ],
      [502, { error: "uncertain" }, "บัญชี Google เดิม", "กดปุ่มเดิมอีกครั้ง"],
      [409, { error: "Somebody left" }, "ไม่ได้จองนัดใหม่", "ถามผู้จัด"],
      [403, { error: "Not connected" }, "Not connected"],
    ] as const) {
      api["POST /r1/book"] = () => Response.json(reply, { status });
      await click(button("ตรวจเวลาซ้ำและจองนัด", main()));
      const alert = document.querySelector("[role=alert]")?.textContent;
      for (const text of texts) expect(alert).toContain(text);
    }
  });

  it("can still look for a lost booking after the last day to answer", async () => {
    const past = "2026-01-01T00:00:00.000Z";
    const look = () => button("ตรวจว่ามีนัดในปฏิทินแล้วหรือไม่", main());
    for (const [request, role, offered] of [
      [{ status: "approved" }, "owner", true],
      [{ status: "approved", organizerId: "u1" }, "member", true],
      [{ status: "approved" }, "member", false],
      [{ status: "approved", expiresAt: "2999-01-01T00:00:00.000Z" }, "owner", false],
      [{ status: "pending" }, "owner", false],
      [{ status: "expired" }, "owner", false],
    ] as const) {
      api["GET /projects/p1"] = { project: { ...PROJECT, role } };
      api["GET /scheduling/requests"] = {
        requests: [{ id: "r1", ...SLOT, expiresAt: past, ...request }],
      };
      await signIn("scheduling");
      expect(look() !== undefined, JSON.stringify({ request, role })).toBe(offered);
      await resetShell();
    }

    const show = (request: object) => {
      api["GET /projects/p1"] = { project: PROJECT };
      api["GET /scheduling/requests"] = {
        requests: [{ id: "r1", ...SLOT, expiresAt: past, ...request }],
      };
    };
    show({ status: "approved" });
    await signIn("scheduling");
    expect(button("เสนอเวลาใหม่", main())).toBeDefined();
    // The clock of this computer can be fast, and then the server still books.
    expect(main().textContent).toContain("ปุ่มนี้จะจองนัดให้เลย");
    api["POST /r1/book"] = () =>
      Response.json({ error: "Scheduling request has expired" }, { status: 409 });
    await click(look());
    const alert = document.querySelector("[role=alert]")?.textContent;
    for (const text of ["ไม่ได้จองนัดใหม่", "หมดเวลา", "เสนอเวลาใหม่", "ถามผู้จัด"]) {
      expect(alert).toContain(text);
    }
    expect(alert).not.toContain("expired");

    api["POST /r1/book"] = () => {
      show({ status: "booked", externalEventId: "event-1" });
      return Response.json({ outcome: "reconciled", externalEventId: "event-1" });
    };
    await click(look());
    expect(document.body.textContent).toContain("จองนัดสำเร็จ (event-1)");
    expect(main().textContent).toContain("จองแล้ว");
    expect(look()).toBeUndefined();
  });

  it("says that a refused new time may mean the meeting is booked already", async () => {
    api["GET /scheduling/requests"] = {
      requests: [{ id: "r1", ...SLOT, status: "conflict", expiresAt: "2026-01-01T00:00:00.000Z" }],
    };
    api["POST /r1/reschedule"] = () => Response.json({ error: "booked" }, { status: 409 });
    await signIn("scheduling");
    await click(button("เสนอเวลาใหม่", main()));
    await submit();
    const alert = document.querySelector("[role=alert]")?.textContent;
    for (const text of ["จองไว้แล้ว", "ยังรอคำตอบ", "รีเฟรช", "ออกจากโครงการ"])
      expect(alert).toContain(text);
  });

  it("does not count a request as waiting after the last day to answer", async () => {
    const past = { requestId: "r1", ...SLOT, needsAction: true, deliveries: [] };
    api["GET /inbox/scheduling"] = {
      items: [{ ...past, expiresAt: "2026-01-01T00:00:00.000Z" }],
    };
    await signIn("overview");
    expect(main().textContent).not.toContain("นัดหมายรอ");
  });

  it("does not ask for an answer after the last day to answer", async () => {
    api["GET /scheduling/requests"] = {
      requests: [{ id: "r1", ...SLOT, expiresAt: "2026-01-01T00:00:00.000Z" }],
    };
    await signIn("scheduling");
    expect(button("ตอบรับ", main())).toBeUndefined();
    expect(main().textContent).toContain("หมดเวลาตอบ");
  });
});

describe("buttons that need a role", () => {
  const as = (role: string) => {
    api["GET /projects/p1"] = { project: { ...PROJECT, role } };
  };

  it("lets only managers sync and revoke a repository", async () => {
    api["GET /github/repositories"] = {
      repositories: [{ id: "b1", repositoryId: "77", fullName: "atlas/web" }],
    };
    as("member");
    await signIn("github");
    expect(main().textContent).toContain("atlas/web");
    expect(button("เพิกถอนสิทธิ์", main())).toBeUndefined();
    expect(button("ซิงก์ตอนนี้", main())).toBeUndefined();
    await resetShell();
    as("owner");
    api["POST /repositories/77/sync"] = {
      status: "stale",
      cursors: [{ kind: "pr", lastError: "GitHubAccessRemoved" }],
    };
    await signIn("github");
    await click(button("ซิงก์ตอนนี้", main()));
    expect(document.body.textContent).toContain("KYRON อ่าน repository นี้ไม่ได้แล้ว");
  });

  it("lets a viewer read tasks and minutes without changing them", async () => {
    const minutes = (id: string, status: string) => ({
      id,
      status,
      revisionNumber: 1,
      summary: `Minutes ${id}`,
      proposals: [],
    });
    api["GET /meetings"] = {
      history: [
        {
          meeting: { id: "m1", title: "Kickoff", expectedParticipantIds: [], consentedUserIds: [] },
          sourceLabel: "manual_import",
          tracks: [],
          transcriptSegments: [],
          minutes: [minutes("x1", "draft"), minutes("x2", "published")],
        },
      ],
    };
    for (const [role, allowed] of [
      ["member", true],
      ["viewer", false],
    ] as const) {
      as(role);
      await signIn("meetings");
      expect(main().textContent).toContain("Minutes x1");
      expect(button("เผยแพร่เข้าการค้นหา", main()) !== undefined).toBe(allowed);
      expect(button("ถอนรายงาน", main()) !== undefined).toBe(allowed);
      await resetShell();
    }
  });

  it("lets a viewer read a task without changing its status", async () => {
    const TASK = {
      id: "t1",
      projectId: "p1",
      featureId: "f1",
      parentTaskId: null,
      title: "Write tests",
      ownerId: "u1",
      status: "todo",
      weight: 1,
      version: 1,
    };
    api["GET /tasks"] = { tasks: [TASK] };
    api["GET /my-work"] = {
      tasks: [{ taskId: "t1", title: TASK.title, status: "todo", weight: 1, featureId: "f1" }],
      progressPercent: 0,
      completedWeight: 0,
      totalWeight: 1,
      countedTaskCount: 1,
      excludedParentCount: 0,
    };
    for (const [role, allowed] of [
      ["member", true],
      ["viewer", false],
    ] as const) {
      as(role);
      await signIn("my-work");
      expect(main().textContent).toContain("Write tests");
      expect(main().textContent?.includes("อัปเดตสถานะงาน"), role).toBe(allowed);
      await resetShell();
    }
  });
});

describe("API examples", () => {
  const PLAN = {
    id: "a1",
    projectId: "p1",
    featureId: "f1",
    method: "GET",
    path: "/v1/orders",
    environment: "staging",
    ownerId: "u1",
    readiness: "ready",
    version: 1,
  };
  beforeEach(() => {
    api["GET /api-plans"] = { plans: [PLAN] };
  });

  it("copies with the browser's clipboard", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    document.execCommand = vi.fn(() => false);
    await signIn("api");
    button("คัดลอกโค้ด", main())?.focus();
    await click(button("คัดลอกโค้ด", main()));
    expect(writeText).toHaveBeenCalledWith(main().querySelector("pre")?.textContent);
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("คัดลอกตัวอย่างโค้ดแล้ว");
    expect(document.activeElement).toBe(button("คัดลอกโค้ด", main()));
  });

  it("copies on a page without the clipboard", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    let copied = "";
    document.execCommand = vi.fn(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    await signIn("api");
    button("คัดลอกโค้ด", main())?.focus();
    await click(button("คัดลอกโค้ด", main()));
    expect(document.activeElement).toBe(button("คัดลอกโค้ด", main()));
    expect(copied).toContain("/v1/orders");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.body.textContent).toContain("คัดลอกตัวอย่างโค้ดแล้ว");
  });

  it("says when the browser did not copy", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const refuse = () => {
      throw new Error("not allowed");
    };
    for (const copy of [() => false, refuse]) {
      document.execCommand = vi.fn(copy);
      await signIn("api");
      await click(button("คัดลอกโค้ด", main()));
      expect(document.querySelector("textarea")).toBeNull();
      expect(document.querySelector("[role=alert]")?.textContent).toContain("คัดลอกไม่สำเร็จ");
      expect(document.body.textContent).not.toContain("คัดลอกตัวอย่างโค้ดแล้ว");
      await resetShell();
    }
  });

  it("quotes a path so that a shell or a script reads it as text", async () => {
    const path = "/v1/items?$top=5&q=$(id)'\"";
    api["GET /api-plans"] = { plans: [{ ...PLAN, path }] };
    await signIn("api");
    const base = "https://your-api.example.com";
    expect(main().querySelector("pre")?.textContent).toContain(
      `curl -X GET '${base}/v1/items?$top=5&q=$(id)'\\''"' \\`,
    );
    await click(button("TypeScript fetch", main()));
    expect(main().querySelector("pre")?.textContent).toContain(
      `fetch(${JSON.stringify(base + path)}, {`,
    );
  });

  it("calls a web address only", async () => {
    await signIn("api");
    for (const [address, allowed] of [
      ["shop", false],
      ["ftp://shop.test", false],
      ["javascript:alert(1)", false],
      ["https://shop.test?a=1", false],
      ["https://shop.test/#top", false],
      ["https://shop.test?", false],
      ["https://shop.test/#", false],
      ["https://user:pass@shop.test", false],
      ["http://shop.test", true],
    ] as const) {
      await fill("#api-base-url", address);
      expect(button("ทดลองเรียก API", main())?.disabled, address).toBe(!allowed);
    }
  });

  it("calls the team's own address, without the KYRON sign-in", async () => {
    api["GET /v1/orders"] = { orders: [] };
    await signIn("api");
    expect(button("ทดลองเรียก API", main())?.disabled).toBe(true);
    expect(main().querySelector("pre")?.textContent).not.toContain("api.test");
    await fill("#api-base-url", "https://shop.test/");
    expect(main().querySelector("pre")?.textContent).toContain("https://shop.test/v1/orders");
    await click(button("ทดลองเรียก API", main()));
    const call = vi.mocked(fetch).mock.calls.at(-1);
    expect(String(call?.[0])).toBe("https://shop.test/v1/orders");
    expect(JSON.stringify(call?.[1] ?? {}).toLowerCase()).not.toContain("authorization");
    expect(call?.[1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    expect(main().textContent).toContain("HTTP 200");
    await fill("#api-base-url", "https://other.test");
    expect(main().textContent, "the result of another address").not.toContain("HTTP 200");
  });

  it("shows a reply that is not JSON as it is, and explains a call that failed", async () => {
    api["GET /v1/orders"] = () => new Response("<h1>Not here</h1>", { status: 404 });
    await signIn("api");
    await fill("#api-base-url", "https://shop.test");
    await click(button("ทดลองเรียก API", main()));
    expect(main().textContent).toContain("HTTP 404");
    expect(main().textContent).toContain("<h1>Not here</h1>");
    api["GET /v1/orders"] = () => Promise.reject(new TypeError("Failed to fetch"));
    await click(button("ทดลองเรียก API", main()));
    expect(document.querySelector("[role=alert]")?.textContent).toContain("(CORS)");
    expect(main().textContent).not.toContain("HTTP 404");
    expect(button("ทดลองเรียก API", main())?.disabled).toBe(false);
  });

  it("shows a request with a body, and the shape of each reply", async () => {
    const plan = (id: string, method: string, path: string) => ({ ...PLAN, id, method, path });
    api["GET /api-plans"] = {
      plans: [
        plan("a1", "POST", "/v1/orders"),
        plan("a2", "POST", "/auth/session"),
        plan("a3", "GET", "/v1/projects"),
      ],
    };
    await signIn("api");
    const code = () => main().querySelector("pre")?.textContent ?? "";
    expect(code()).toContain(`-H "Content-Type: application/json" \\\n`);
    expect(code()).toContain(`-d '{"projectId":"p1","environment":"staging"}'`);
    await click(button("TypeScript fetch", main()));
    expect(code()).toContain('"content-type": "application/json"');
    expect(code()).toMatch(/body: JSON\.stringify\(\{\s+"projectId": "p1"/);
    await click(button("โครง Response (สมมติ)", main()));
    expect(JSON.parse(code())).toEqual({
      ok: true,
      endpoint: "POST /v1/orders",
      environment: "staging",
      version: 1,
    });
    await click(button("POST /auth/session", main()));
    expect(JSON.parse(code())).toHaveProperty("token");
    await click(button("GET /v1/projects", main()));
    expect(JSON.parse(code()).projects).toHaveLength(1);
    await click(button("TypeScript fetch", main()));
    expect(code()).not.toContain("body:");
  });

  it("drops the result of a trial when the plan gets another method", async () => {
    api["GET /v1/orders"] = { orders: [] };
    await signIn("api");
    await fill("#api-base-url", "https://shop.test");
    await click(button("ทดลองเรียก API", main()));
    expect(main().textContent).toContain("HTTP 200");
    api["GET /api-plans"] = { plans: [{ ...PLAN, method: "POST", version: 2 }] };
    await click(button("รีเฟรชข้อมูล"));
    expect(main().textContent).not.toContain("HTTP 200");
  });

  it("drops the result of a trial when the plan gets another path", async () => {
    api["GET /v1/orders"] = { orders: [] };
    await signIn("api");
    await fill("#api-base-url", "https://shop.test");
    await click(button("ทดลองเรียก API", main()));
    expect(main().textContent).toContain("HTTP 200");
    api["GET /api-plans"] = { plans: [{ ...PLAN, path: "/v2/orders", version: 2 }] };
    await click(button("รีเฟรชข้อมูล"));
    expect(main().textContent).toContain("/v2/orders");
    expect(main().textContent).not.toContain("HTTP 200");
  });

  it("shows the result of a trial only at the path that was called", async () => {
    api["GET /api-plans"] = { plans: [PLAN, { ...PLAN, id: "a2", path: "/v1/users" }] };
    let answer = () => {};
    api["GET /v1/orders"] = () =>
      new Promise<Response>((resolve) => {
        answer = () => resolve(Response.json({ orders: [] }));
      });
    await signIn("api");
    await fill("#api-base-url", "https://shop.test");
    await click(button("ทดลองเรียก API", main()));
    await click(button("GET /v1/users", main()));
    await act(async () => answer());
    expect(main().textContent).not.toContain("HTTP 200");
  });

  it("lists the evidence of the plan's own environment, or says that it did not load", async () => {
    const evidence = (environment: string) => ({
      id: environment,
      projectId: "p1",
      apiPlanId: "a1",
      environment,
      stage: "verified",
      sourceType: "ci",
      sourceRef: `run-${environment}`,
      notes: "",
      observedAt: "2026-12-22T09:00:00.000Z",
    });
    const report = (environment: string) => ({ evidence: [evidence(environment)] });
    api["GET /readiness"] = {
      targetEnvironment: "staging",
      byEnvironment: { staging: report("staging"), production: report("production") },
    };
    await signIn("api");
    expect(main().textContent).toContain("run-staging");
    expect(main().textContent).not.toContain("run-production");
    await resetShell();
    api["GET /readiness"] = () => new Response(null, { status: 500 });
    await signIn("api");
    expect(main().textContent).toContain("โหลดหลักฐานไม่สำเร็จ");
    expect(main().textContent).not.toContain("ยังไม่มีหลักฐาน");
  });

  it("never shows the evidence of one plan at another", async () => {
    api["GET /api-plans"] = { plans: [PLAN, { ...PLAN, id: "a2", path: "/v1/users" }] };
    const report = (sourceRef: string) =>
      Response.json({
        targetEnvironment: "staging",
        byEnvironment: {
          staging: {
            evidence: [
              {
                id: sourceRef,
                stage: "verified",
                sourceType: "ci",
                sourceRef,
                observedAt: "2026-12-22T09:00:00.000Z",
              },
            ],
          },
        },
      });
    const wait: Record<string, () => void> = {};
    for (const id of ["a1", "a2"]) {
      api[`GET /${id}/readiness`] = () =>
        new Promise<Response>((resolve) => {
          wait[id] = () => resolve(report(`run-${id}`));
        });
    }
    await signIn("api");
    await act(async () => wait.a1?.());
    expect(main().textContent).toContain("run-a1");
    await click(button("GET /v1/users", main()));
    expect(main().textContent, "while the other plan loads").not.toContain("run-a1");
    await click(button("GET /v1/orders", main()));
    await act(async () => wait.a1?.());
    await act(async () => wait.a2?.());
    expect(main().textContent, "after a late reply").toContain("run-a1");
    expect(main().textContent).not.toContain("run-a2");
  });

  it("does not offer to call an API that would change something", async () => {
    api["GET /api-plans"] = { plans: [{ ...PLAN, method: "POST" }] };
    await signIn("api");
    expect(button("ทดลองเรียก API", main())).toBeUndefined();
  });
});

describe("the status of my task", () => {
  const TASK = { id: "t1", projectId: "p1", featureId: "f1", title: "Sign in", weight: 1 };
  const task = (version: number, status: string) => ({
    tasks: [{ ...TASK, parentTaskId: null, version, status }],
  });
  const work = (status: string) => ({
    tasks: [{ taskId: "t1", title: "Sign in", weight: 1, status, countedInTotal: true }],
    progressPercent: 0,
    completedWeight: 0,
    totalWeight: 1,
    countedTaskCount: 1,
    excludedParentCount: 0,
  });

  it("is sent with the version that the reader saw, and the page then shows it", async () => {
    api["GET /tasks"] = task(1, "todo");
    api["GET /my-work"] = work("todo");
    api["PATCH /tasks/t1"] = { task: {} };
    await signIn("my-work");
    api["GET /tasks"] = task(2, "in_progress");
    await click(button("กำลังทำ", main()));
    const patch = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ version: 1, status: "in_progress" });
    expect(main().textContent).toContain("v2");
  });

  it.each([
    ["a refusal", () => Response.json({ error: "Read only" }, { status: 403 }), "(403): Read only"],
    ["a server error", () => new Response(null, { status: 500 }), "(500)"],
    ["no connection", () => Promise.reject(new Error("offline")), "เชื่อมต่อ API"],
  ])("stays as it was after %s, and the page says why", async (_name, reply, text) => {
    api["GET /tasks"] = task(1, "todo");
    api["GET /my-work"] = work("todo");
    api["PATCH /tasks/t1"] = reply;
    await signIn("my-work");
    const loads = calls("GET /my-work");
    await click(button("กำลังทำ", main()));
    expect(document.querySelector("[role=alert]")?.textContent).toContain(text);
    expect(calls("GET /my-work")).toBe(loads);
    expect(document.body.textContent).not.toContain("อัปเดตสถานะเป็น");
    expect(button("กำลังทำ", main())?.disabled).toBe(false);
  });

  it.each([
    ["is saved", () => Response.json({ task: {} })],
    ["fails", () => new Response(null, { status: 500 })],
  ])("keeps the keyboard at the buttons when it %s", async (_name, reply) => {
    api["GET /tasks"] = task(1, "todo");
    api["GET /my-work"] = work("todo");
    api["PATCH /tasks/t1"] = () => {
      // A browser takes the focus from a button that is turned off.
      (document.activeElement as HTMLElement).blur();
      return reply();
    };
    await signIn("my-work");
    button("กำลังทำ", main())?.focus();
    await click(button("กำลังทำ", main()));
    expect(document.activeElement?.contains(button("ติดขัด", main()) ?? null)).toBe(true);
    expect(document.activeElement?.getAttribute("role")).toBe("group");
  });

  it("shows the newest version when someone else changed the task first", async () => {
    api["GET /tasks"] = task(1, "todo");
    api["GET /my-work"] = work("todo");
    await signIn("my-work");
    api["PATCH /tasks/t1"] = () => new Response(null, { status: 409 });
    api["GET /tasks"] = task(2, "blocked");
    api["GET /my-work"] = work("blocked");
    await click(button("กำลังทำ", main()));
    expect(main().textContent).toContain("v2");
    expect(document.body.textContent).toContain("มีคนแก้งานนี้ไปก่อนแล้ว");
  });

  it("does not open another task when this one was given to someone else", async () => {
    const other = { ...TASK, id: "t2", title: "Other work", parentTaskId: null };
    const mine = work("todo").tasks[0];
    api["GET /tasks"] = {
      tasks: [...task(1, "todo").tasks, { ...other, version: 1, status: "todo" }],
    };
    api["GET /my-work"] = {
      ...work("todo"),
      tasks: [mine, { ...mine, taskId: "t2", title: "Other work" }],
    };
    await signIn("my-work");
    api["PATCH /tasks/t1"] = () => new Response(null, { status: 409 });
    api["GET /my-work"] = {
      ...work("todo"),
      tasks: [{ ...mine, taskId: "t2", title: "Other work" }],
    };
    await click(button("กำลังทำ", main()));
    expect(main().textContent).toContain("Other work");
    expect(button("กำลังทำ", main())).toBeUndefined();
    await click(button("Other work", main()));
    expect(button("กำลังทำ", main())).toBeDefined();
  });
});

describe("overview", () => {
  const decision = (id: string, status: string, day: number) => ({
    id,
    title: `Decision ${id}`,
    status,
    createdAt: `2026-12-${day}T09:00:00.000Z`,
  });

  it("puts the newest decisions that still count first", async () => {
    api["GET /decisions"] = {
      decisions: [
        decision("old", "confirmed", 10),
        decision("replaced", "superseded", 21),
        decision("new", "confirmed", 20),
        decision("draft", "draft", 15),
      ],
    };
    await signIn();
    const shown = [...(main().textContent ?? "").matchAll(/Decision (\w+?)(?=ยืนยัน|ร่าง|ถูก)/g)];
    expect(shown.map(([, id]) => id)).toEqual(["new", "draft", "old"]);
  });

  it("counts each state of the API plans, and a new plan is not confirmed yet", async () => {
    const plan = (id: string, readiness: string) => ({
      id,
      projectId: "p1",
      featureId: "f1",
      method: "GET",
      path: `/v1/${id}`,
      environment: "staging",
      ownerId: "u1",
      readiness,
      version: 1,
    });
    api["GET /api-plans"] = { plans: [plan("new", "unknown")] };
    await signIn();
    expect(main().textContent).toContain("พร้อม 0 · รอตรวจรับ 0 · ติดขัด 0 · ยังไม่ยืนยัน 1");
    expect(main().textContent).toContain("ที่ยังไม่พร้อมส่งมอบ 1 เส้นทาง");
    await resetShell();
    const states = ["ready", "pending_checks", "blocked", "blocked", "unknown"];
    api["GET /api-plans"] = { plans: states.map((state, index) => plan(`p${index}`, state)) };
    await signIn();
    expect(main().textContent).toContain("พร้อม 1 · รอตรวจรับ 1 · ติดขัด 2 · ยังไม่ยืนยัน 1");
    expect(main().textContent).toContain("ที่ยังไม่พร้อมส่งมอบ 4 เส้นทาง");
    await resetShell();
    api["GET /api-plans"] = { plans: [plan("done", "ready")] };
    await signIn();
    expect(main().textContent).not.toContain("ที่ยังไม่พร้อมส่งมอบ");
  });

  it("lists what waits for the reader, and opens the page for it", async () => {
    const list = () =>
      [...main().querySelectorAll("section")].find((item) =>
        item.querySelector("h2")?.textContent?.includes("รายการที่ควรติดตาม"),
      );
    const myTask = (id: string, status: string) => ({ taskId: id, title: id, weight: 1, status });
    api["GET /decisions"] = {
      decisions: [decision("a", "draft", 10), decision("b", "confirmed", 11)],
    };
    api["GET /my-work"] = {
      tasks: [myTask("t1", "todo"), myTask("t2", "blocked"), myTask("t3", "done")],
      progressPercent: 0,
      completedWeight: 0,
      totalWeight: 3,
      countedTaskCount: 3,
      excludedParentCount: 0,
    };
    await signIn();
    expect(list()?.querySelectorAll("li")).toHaveLength(3);
    expect(list()?.textContent).toContain("มีคำขอนัดหมายรอคุณตอบ 1 รายการ");
    expect(list()?.textContent).toContain("มีร่างมติรอยืนยัน 1 รายการ");
    expect(list()?.textContent).toContain("คุณมีงานที่ยังไม่เสร็จ 2 งาน");
    await click(button("ไปหน้าการนัดหมาย", list()));
    expect(main().querySelector("h1")?.textContent).toContain("นัดหมาย");
    await resetShell();
    api["GET /inbox/scheduling"] = { items: [] };
    api["GET /decisions"] = { decisions: [] };
    api["GET /my-work"] = { ...(api["GET /my-work"] as object), tasks: [] };
    await signIn();
    expect(list()).toBeUndefined();
  });

  it("counts a document once, and does not call GitHub synced before the first time", async () => {
    const revision = (id: string, documentId: string, revisionNumber: number) => ({
      id,
      documentId,
      revisionNumber,
      projectId: "p1",
      title: documentId,
      sourceLocator: `kyron://${id}`,
    });
    api["GET /documents/revisions"] = {
      revisions: [revision("r1", "a", 1), revision("r2", "a", 2), revision("r3", "b", 1)],
    };
    api["GET /github/activity"] = {
      items: [],
      total: 0,
      freshness: { status: "idle", isStale: false, lastSyncedAt: null },
    };
    await signIn();
    expect(main().textContent).toContain("2 เอกสาร");
    expect(main().textContent).toContain("0 repository · ยังไม่เคยซิงก์");
  });

  it("does not call another page of GitHub the latest", async () => {
    api["GET /github/activity"] = { items: [ACTIVITY], total: 40, freshness: FRESH };
    await signIn();
    expect(main().textContent).toContain("กิจกรรม GitHub ล่าสุด");
    await click(button("ความเคลื่อนไหว GitHub"));
    await click(button("ถัดไป", main()));
    await click(button("ภาพรวมและงาน"));
    expect(main().textContent).not.toContain("กิจกรรม GitHub ล่าสุด");
    expect(main().textContent).toContain("กิจกรรม GitHub หน้า 2");
  });
});
