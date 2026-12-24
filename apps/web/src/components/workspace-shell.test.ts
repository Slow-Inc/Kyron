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
const click = (target: HTMLElement | undefined) => act(async () => target?.click());

async function signIn(tab: WorkspaceTab = "overview") {
  const shell = createElement(WorkspaceShell, {
    apiBaseUrl: "http://api.test",
    installerUrl: null,
    providers: PROVIDER_CATALOG,
    initialSeed: { ok: false, kind: "unreachable", message: "API is not running" },
    initialTab: tab,
  });
  await act(async () => root.render(shell));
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
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

  it("asks before it removes a member", async () => {
    api["POST /revoke"] = {};
    await signIn("team");
    await click(button("เพิกถอนสิทธิ์"));
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    expect(dialog?.textContent).toContain("Dev");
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

describe("leaving a project", () => {
  const OTHER = { ...PROJECT, id: "p2", slug: "beacon", name: "Beacon" };
  const openOther = () =>
    act(async () => {
      const select = document.querySelector<HTMLSelectElement>("aside select");
      if (!select) throw new Error("no project list");
      select.value = "p2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  /** Holds the reply to one request until the returned function is called. An Error fails it. */
  const hold = (key: string, body: unknown) => {
    let release = () => {};
    api[key] = () =>
      new Promise<Response>((resolve, reject) => {
        release = () => (body instanceof Error ? reject(body) : resolve(Response.json(body)));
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
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
    }
  });

  it("stays on the new project when a change finishes in the old one", async () => {
    const release = hold("PUT /integrations", {});
    await signIn("integrations");
    await click(button("เชื่อมต่อ", main()));
    await openOther();
    await release();
    expect(document.querySelector<HTMLSelectElement>("aside select")?.value).toBe("p2");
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

  it.each(questions)("shows the reply to $key in the project that asked", async (question) => {
    const release = hold(question.key, question.reply);
    await signIn(question.tab);
    await click(button(question.label, main()));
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
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
    }
  });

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
  it("keeps the typed text and the answer", async () => {
    api["GET /documents/search"] = { hits: [], searchMode: "lexical", embeddingVersion: "KEPT" };
    await signIn("knowledge");
    const search = () => main().querySelector<HTMLInputElement>("#document-search");
    await act(async () => {
      // React ignores a value that is set on the element itself.
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ?? {};
      set?.call(search(), "polling");
      search()?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("ค้นหาเอกสาร", main()));
    expect(main().textContent).toContain("KEPT");

    await click(button("จัดการทีม"));
    expect(search()).toBeNull();
    await click(button("คลังความรู้และมติ"));
    expect(search()?.value).toBe("polling");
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
