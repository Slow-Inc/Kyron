// @vitest-environment happy-dom
import { PROVIDER_CATALOG, STALE_ITEM } from "@kyron/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepSession } from "../lib/session";
import { finishRegistration, loadSignInOptions } from "../lib/sign-in";
import { AddForm } from "./add-form";
import { DeleteButton } from "./delete-button";
import { SignIn } from "./pages/sign-in";
import type { PageProps } from "./use-workspace";
import { WorkspaceShell } from "./workspace-shell";

const SUPABASE = { url: "https://auth.example.com", publishableKey: "sb_publishable_test" };
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function makeWorkspace(overrides: Partial<PageProps["workspace"]> = {}): PageProps["workspace"] {
  const drafts: Record<string, Record<string, string>> = {};
  return {
    activeProject: {
      id: "p1",
      workspaceId: "w1",
      slug: "atlas",
      name: "Atlas",
      summary: "",
      role: "owner",
      integrations: [],
    },
    formDrafts: drafts,
    setFormDraft: vi.fn((name: string, val: Record<string, string> | undefined) => {
      if (val === undefined) delete drafts[name];
      else drafts[name] = val;
    }),
    editFormDraft: vi.fn(),
    clearFormDraft: vi.fn(),
    request: vi.fn(),
    refresh: vi.fn(async () => true),
    reloadAfterChange: vi.fn(async () => {}),
    actionProps: (_key: string, action: () => Promise<void>) => ({
      busy: false,
      disabled: false,
      onClick: () => void action(),
    }),
    confirmProps: (_key: string, action: () => Promise<void>) => ({
      busy: false,
      disabled: false,
      onClick: () => void action(),
    }),
    succeed: vi.fn(),
    fail: vi.fn(),
    closeToast: vi.fn(),
    mainRef: { current: null },
    supabase: SUPABASE,
    drafts: {
      email: "user@example.com",
      kyronQuestion: "",
      kyronAsOf: "",
      searchQuery: "",
      evidence: {},
      meetingMessage: "",
      meetingMention: false,
      linkProvider: "discord",
      linkExternalId: "",
    },
    setDraft: vi.fn(),
    signIn: vi.fn(async () => null),
    signInWith: vi.fn(async () => null),
    signUp: vi.fn(async () => null),
    isExpired: false,
    ...overrides,
  } as unknown as PageProps["workspace"];
}

describe("#148 web review follow-ups", () => {
  it("disables mobile autocapitalize and spellcheck on email inputs in AddForm (item 5)", async () => {
    const workspace = makeWorkspace({ formDrafts: { member: { email: "" } } });
    await act(async () =>
      root.render(
        createElement(AddForm, {
          workspace,
          name: "member",
          label: "เพิ่มสมาชิก",
          start: { email: "" },
          saved: "ok",
          fields: ({ text }) => text("email", "อีเมล", { required: true, isEmail: true }),
          toRequest: ({ email }) => ({ path: "team/members", body: { email } }),
        }),
      ),
    );
    const input = document.querySelector("input#member-email") as HTMLInputElement;
    expect(input.getAttribute("autocapitalize")).toBe("none");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.inputMode).toBe("email");
  });

  it("does not claim newest values are shown when refresh fails after 409 stale edit (item 14)", async () => {
    const fail = vi.fn();
    const workspace = makeWorkspace({
      formDrafts: { "edit-t1": { openedVersion: "1", title: "New" } },
      request: vi.fn(async () => Response.json({ error: `${STALE_ITEM} task` }, { status: 409 })),
      refresh: vi.fn(async () => false),
      fail,
    });
    await act(async () =>
      root.render(
        createElement(AddForm, {
          workspace,
          name: "edit-t1",
          label: "แก้ไขงาน",
          savedVersion: 1,
          start: { title: "Old" },
          saved: "ok",
          fields: ({ text }) => text("title", "ชื่อ", { required: true }),
          toRequest: ({ title }) => ({ path: "tasks/t1", body: { title } }),
        }),
      ),
    );
    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(fail).toHaveBeenCalledWith(expect.stringContaining("โหลดค่าล่าสุดไม่สำเร็จ"));
    expect(fail).not.toHaveBeenCalledWith(expect.stringContaining("แสดงค่าล่าสุดแล้ว"));
  });

  it("does not mention tasks when deleting an API plan hits 409 (item 15)", async () => {
    const fail = vi.fn();
    const workspace = makeWorkspace({
      request: vi.fn(async () => Response.json({ error: `${STALE_ITEM} api` }, { status: 409 })),
      fail,
    });
    await act(async () =>
      root.render(
        createElement(DeleteButton, {
          workspace,
          path: "api-plans/a1",
          label: "ลบแผน API",
          title: "GET /v1/me",
          seen: { version: 1 },
        }),
      ),
    );
    const btn = document.querySelector("button") as HTMLButtonElement;
    await act(async () => btn.click());
    expect(fail).toHaveBeenCalledWith(expect.stringContaining("GET /v1/me"));
    expect(fail).not.toHaveBeenCalledWith(expect.stringContaining("งานที่จะถูกลบไปด้วย"));
  });

  it("sends nothing when an edit form cannot read its initial values (item 16)", async () => {
    const request = vi.fn();
    const fail = vi.fn();
    const workspace = makeWorkspace({
      formDrafts: { "edit-a1": { openedVersion: "1", path: "/v1/ok" } },
      request,
      fail,
    });
    await act(async () =>
      root.render(
        createElement(AddForm, {
          workspace,
          name: "edit-a1",
          label: "แก้ไขแผน API",
          savedVersion: 1,
          start: { path: "bad-path" },
          saved: "ok",
          fields: ({ text }) => text("path", "เส้นทาง", { required: true }),
          toRequest: ({ path = "" }) =>
            path.startsWith("/") ? { path: "api-plans/a1", body: { path } } : "เส้นทางไม่ถูกต้อง",
        }),
      ),
    );
    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(request).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith("เส้นทางไม่ถูกต้อง");
  });

  it("re-enables sign-in buttons and shows an error when a step throws unexpectedly (item 19)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        external: { email: true },
        disable_signup: false,
        mailer_autoconfirm: false,
      }),
    );
    const workspace = makeWorkspace({
      signIn: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    await act(async () =>
      root.render(
        createElement(SignIn, { workspace, hasSampleAccounts: false, installerUrl: null }),
      ),
    );
    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    const submit = document.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    expect(document.body.textContent).toContain("เกิดข้อผิดพลาดที่ไม่คาดคิด");
  });

  it("shows loading while Supabase sign-in options load and returns null on network error/timeout (items 20, 25)", async () => {
    let resolveFetch!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const workspace = makeWorkspace();
    await act(async () =>
      root.render(
        createElement(SignIn, { workspace, hasSampleAccounts: false, installerUrl: null }),
      ),
    );
    expect(document.body.textContent).toContain("กำลังตรวจสอบวิธีเข้าสู่ระบบ");
    await act(async () => {
      resolveFetch(
        Response.json({
          external: { email: true },
          disable_signup: true,
          mailer_autoconfirm: false,
        }),
      );
    });
    expect(document.body.textContent).not.toContain("กำลังตรวจสอบวิธีเข้าสู่ระบบ");

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
    expect(await loadSignInOptions(SUPABASE)).toBeNull();

    vi.spyOn(globalThis, "fetch").mockImplementationOnce((_url, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(new DOMException("Aborted", "TimeoutError"));
    });
    expect(await loadSignInOptions(SUPABASE, 5_000)).toBeNull();
  });

  it("does not flash the sign-in page for a user who is already signed in (item 21)", async () => {
    keepSession({ token: "tok", userId: "u1", userLabel: "Lead (lead@example.com)" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ projects: [] }));
    let sawSignIn = false;
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes("ยินดีต้อนรับ")) sawSignIn = true;
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      await act(async () =>
        root.render(
          createElement(WorkspaceShell, {
            apiBaseUrl: "http://api.test",
            installerUrl: null,
            supabase: SUPABASE,
            hasSampleAccounts: false,
            providers: PROVIDER_CATALOG,
            initialSeed: { ok: false, kind: "unreachable", message: "off" },
          }),
        ),
      );
      expect(sawSignIn).toBe(false);
      expect(document.body.textContent).not.toContain("ยินดีต้อนรับ");
    } finally {
      observer.disconnect();
    }
  });

  it("still saves the new display name when Supabase refuses same_password (item 22)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error_code: "same_password" }, { status: 422 }))
      .mockResolvedValueOnce(Response.json({ id: "supa-1" }, { status: 200 }))
      .mockResolvedValueOnce(
        Response.json({
          token: "kyron-tok",
          user: { id: "u1", email: "a@example.com", displayName: "New Name" },
        }),
      );
    const result = await finishRegistration(
      "http://api.test",
      SUPABASE,
      { accessToken: "supa-tok" },
      { name: "New Name", password: "same-password-123" },
    );
    expect(result).toEqual({
      token: "kyron-tok",
      userId: "u1",
      userLabel: "New Name (a@example.com)",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(secondBody).toEqual({ data: { full_name: "New Name" } });
  });
});
