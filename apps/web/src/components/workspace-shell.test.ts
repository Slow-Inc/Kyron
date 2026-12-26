// @vitest-environment happy-dom
import { PROVIDER_CATALOG } from "@kyron/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTab } from "../lib/project-switcher";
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
  root = newRoot();
}

async function openShell(tab: WorkspaceTab, installerUrl: string | null = null) {
  const shell = createElement(WorkspaceShell, {
    apiBaseUrl: "http://api.test",
    installerUrl,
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
    "GET /api-plans": { plans: [] },
    "GET /github/activity": { items: [], total: 0, freshness: FRESH },
    "GET /github/repositories": { repositories: [] },
    "GET /documents/revisions": { revisions: [] },
    "GET /decisions": { decisions: [] },
    "GET /scheduling/requests": { requests: [{ id: "r1", ...SLOT }] },
    "GET /inbox/scheduling": {
      items: [{ requestId: "r1", ...SLOT, needsAction: true, deliveries: [] }],
    },
    "GET /meetings": { history: [] },
    "GET /discord/channels": { channels: [] },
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
  vi.unstubAllGlobals();
});

describe("before sign-in", () => {
  it("leaves room for the download link only when there is one", async () => {
    const installer = "https://example.com/KYRON-Setup.exe";
    const panel = () => main().querySelector("#login-email")?.closest("form")?.parentElement;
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

describe("leaving a project", () => {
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
  });

  it("does not load the project again when a change finishes after sign-out", async () => {
    for (const [tab, key, label] of [
      ["scheduling", "POST /respond", "ตอบรับ"],
      ["integrations", "PUT /integrations", "เชื่อมต่อ"],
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
      const release = hold("PUT /integrations", reply);
      await signIn("integrations");
      await click(button("เชื่อมต่อ", main()));
      await openOther();
      const before = document.body.textContent;
      await release();
      expect(document.querySelector<HTMLSelectElement>("aside select")?.value).toBe("p2");
      expect(document.body.textContent).toBe(before);
      await resetShell();
    }
  });

  it("gives the buttons back after a new sign-in and in another project", async () => {
    hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    expect(button("เชื่อมต่อ", main())?.disabled).toBe(true);
    await openOther();
    expect(button("เชื่อมต่อ", main())?.disabled).toBe(false);

    await click(button("เชื่อมต่อ", main()));
    await click(button("ออกจากระบบ"));
    await signIn("integrations");
    expect(button("เชื่อมต่อ", main())?.disabled).toBe(false);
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
    hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    await openOther();
    await click(button("เชื่อมต่อ", main()));
    expect(calls("PUT /integrations")).toBe(2);
    await openProject("p1");
    expect(button("เชื่อมต่อ", main())?.disabled).toBe(true);
    await click(button("เชื่อมต่อ", main()));
    expect(calls("PUT /integrations")).toBe(2);
  });

  it("does not let an old change free or lock a newer one in another project", async () => {
    const releases: (() => void)[] = [];
    api["PUT /integrations"] = () =>
      new Promise<Response>((resolve) => releases.push(() => resolve(Response.json({}))));
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    await openOther();
    await click(button("เชื่อมต่อ", main()));
    await act(async () => releases[0]?.());
    expect(calls("PUT /integrations")).toBe(2);
    expect(main().querySelectorAll("button .animate-spin")).toHaveLength(1);
    await act(async () => releases[1]?.());
    expect(main().querySelector("button .animate-spin")).toBeNull();
    expect(button("เชื่อมต่อ", main())?.disabled).toBe(false);
  });

  it.each([
    { tab: "integrations", key: "PUT /integrations", label: "เชื่อมต่อ", saved: "เชื่อมต่อแล้ว" },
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

  it("links an account once, whichever project is open", async () => {
    const release = hold("POST /identities/link", {});
    await signIn("onboarding");
    await fill("#link-provider", "github");
    await fill("#link-external-id", "abc");
    await click(button("เชื่อมบัญชี", main()));
    await openOther();
    expect(button("เชื่อมบัญชี", main())?.disabled).toBe(true);
    await click(button("เชื่อมบัญชี", main()));
    expect(calls("POST /identities/link")).toBe(1);
    await release();
    expect(main().querySelector<HTMLInputElement>("#link-external-id")?.value).toBe("");
    await fill("#link-external-id", "def");
    expect(button("เชื่อมบัญชี", main())?.disabled).toBe(false);
  });

  it("drops a change that ends after access was removed", async () => {
    const endChange = hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    expect(calls("PUT /integrations")).toBe(1);
    api["GET /progress"] = () => new Response(null, { status: 403 });
    await click(button("รีเฟรชข้อมูล", main()));
    const before = document.body.textContent;
    const loads = calls("GET /projects/p1");
    await endChange();
    expect(calls("GET /projects/p1")).toBe(loads);
    expect(document.body.textContent).toBe(before);
  });

  it("takes a message about the project off the screen when access was removed", async () => {
    api["PUT /integrations"] = () => Response.json({ error: "PROJECT ERROR" }, { status: 400 });
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    expect(document.body.textContent).toContain("PROJECT ERROR");
    api["GET /progress"] = () => new Response(null, { status: 403 });
    await click(button("รีเฟรชข้อมูล", main()));
    expect(main().textContent).toContain("ไม่มีสิทธิ์");
    expect(document.body.textContent).not.toContain("PROJECT ERROR");
  });

  it("takes the message off the screen when the project cannot be loaded again", async () => {
    const release = hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    api["GET /projects/p1"] = () => new Response(null, { status: 403 });
    await release();
    expect(main().textContent).toContain("ไม่มีสิทธิ์");
    expect(document.querySelector("[aria-label=ปิดข้อความ]")).toBeNull();
  });

  it("keeps the open project working when another one is refused late", async () => {
    api["PUT /integrations"] = {};
    const release = hold("GET /projects/p2", new Response(null, { status: 403 }));
    await signIn("integrations");
    await openOther();
    await openProject("p1");
    await release();
    await click(button("เชื่อมต่อ", main()));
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

  it("keeps what the next account typed when an old link ends", async () => {
    const release = hold("POST /identities/link", {});
    await signIn("onboarding");
    await fill("#link-provider", "github");
    await fill("#link-external-id", "abc");
    await click(button("เชื่อมบัญชี", main()));
    await click(button("ออกจากระบบ"));
    api["POST /auth/session"] = {
      token: "t2",
      user: { id: "u2", displayName: "Dev", email: "dev@example.com" },
    };
    await signIn("onboarding");
    await fill("#link-external-id", "def");
    const before = document.body.textContent;
    expect(before).toContain("Dev");
    await release();
    expect(main().querySelector<HTMLInputElement>("#link-external-id")?.value).toBe("def");
    expect(document.body.textContent).toBe(before);
  });

  it("goes back to the first GitHub page when a change ends", async () => {
    api["GET /github/activity"] = { items: [ACTIVITY], total: 40, freshness: FRESH };
    const release = hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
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
    const release = hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    await click(button("ถาม KYRON"));
    expect(window.location.search).toContain("tab=kyron");
    await release();
    expect(window.location.search).toContain("tab=kyron");
  });

  it.each([
    { tab: "integrations", key: "PUT /integrations", label: "เชื่อมต่อ" },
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
    api["PUT /integrations"] = () => new Response(null, { status: 500 });
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    expect(document.body.textContent).toContain("ไม่สามารถอัปเดตการเชื่อมต่อได้");
    await openOther();
    expect(document.body.textContent).not.toContain("ไม่สามารถอัปเดตการเชื่อมต่อได้");
  });

  it.each([
    { tab: "integrations", key: "PUT /integrations", label: "เชื่อมต่อ" },
    { tab: "onboarding", key: "POST /identities/link", label: "เชื่อมบัญชี" },
  ] as const)("shows no message for $key after sign-out", async ({ tab, key, label }) => {
    const release = hold(key, {});
    await signIn(tab);
    if (tab === "onboarding") {
      await fill("#link-provider", "github");
      await fill("#link-external-id", "abc");
    }
    await click(button(label, main()));
    await click(button("ออกจากระบบ"));
    const before = document.body.textContent;
    await release();
    expect(document.body.textContent).toBe(before);
  });

  it("still tells the result of linking an account, which belongs to no project", async () => {
    const release = hold("POST /identities/link", {});
    await signIn("onboarding");
    await fill("#link-provider", "github");
    await fill("#link-external-id", "abc");
    await click(button("เชื่อมบัญชี", main()));
    await openOther();
    await release();
    expect(document.body.textContent).toContain("เรียบร้อยแล้ว");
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

  it("keeps the account that is being linked", async () => {
    await signIn("onboarding");
    await fill("#link-provider", "github");
    await fill("#link-external-id", "abc");
    await leaveAndReturn("เริ่มต้นใช้งาน");
    expect(value("#link-provider")).toBe("github");
    expect(value("#link-external-id")).toBe("abc");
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
