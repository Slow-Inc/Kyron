import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { invoke } }));

/** Runs the script on a minimal copy of the setup page and returns its parts. */
async function openSetupPage(search: string, missing?: string) {
  const page = Object.assign(new EventTarget(), { close: vi.fn() });
  const form = new EventTarget();
  const input = { value: "", focus: vi.fn() };
  const error = { textContent: "" };
  const heading = { textContent: "เชื่อมต่อกับ KYRON" };
  const cancel = Object.assign(new EventTarget(), { hidden: true });
  const parts: Record<string, unknown> = {
    form,
    input,
    "[role=alert]": error,
    h1: heading,
    "button[type=button]": cancel,
  };
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === missing ? null : parts[selector]),
  });
  vi.stubGlobal("location", { search });
  await import("./setup-preload");
  page.dispatchEvent(new Event("DOMContentLoaded"));
  const submit = async (address: string) => {
    input.value = address;
    const event = new Event("submit", { cancelable: true });
    form.dispatchEvent(event);
    // Without this the form reloads the page and the address is lost.
    expect(event.defaultPrevented).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    return error.textContent;
  };
  return { page, input, error, heading, cancel, submit };
}

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("setup page", () => {
  it("shows the address that could not be opened", async () => {
    const { input, error } = await openSetupPage("?address=https%3A%2F%2Fa.example&failed=1");
    expect(input.value).toBe("https://a.example");
    expect(input.focus).toHaveBeenCalledOnce();
    expect(error.textContent).toContain("https://a.example");
  });

  it("names the address that the server redirects to", async () => {
    const { error } = await openSetupPage("?address=https://a.example&redirect=https://b.example");
    expect(error.textContent).toContain("https://b.example");
  });

  it("shows no error when the address opens", async () => {
    const { submit } = await openSetupPage("?address=");
    invoke.mockResolvedValueOnce(true);
    expect(await submit("https://a.example")).toBe("");
  });

  it("can be closed without a change only when it is a dialog", async () => {
    const pressEscape = (page: EventTarget) =>
      page.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));

    const first = await openSetupPage("?address=");
    pressEscape(first.page);
    expect(first.page.close).not.toHaveBeenCalled();
    expect(first.cancel.hidden).toBe(true);

    vi.resetModules();
    const dialog = await openSetupPage("?address=https://a.example&change=1");
    expect(dialog.heading.textContent).toBe("เปลี่ยนที่อยู่เว็บ");
    expect(dialog.cancel.hidden).toBe(false);
    dialog.cancel.dispatchEvent(new Event("click"));
    pressEscape(dialog.page);
    expect(dialog.page.close).toHaveBeenCalledTimes(2);
  });

  it("does nothing on a page without the form", async () => {
    for (const missing of ["form", "input", "[role=alert]"]) {
      vi.resetModules();
      const { input, error } = await openSetupPage("?address=https://a.example&failed=1", missing);
      expect([input.value, error.textContent], missing).toEqual(["", ""]);
    }
  });

  it("explains a refused address and a failed save", async () => {
    const { error, submit } = await openSetupPage("?address=");
    expect(error.textContent).toBe("");

    invoke.mockResolvedValueOnce(false);
    expect(await submit("http://a.example")).toContain("https://");
    expect(invoke).toHaveBeenCalledWith("connect", "http://a.example");

    invoke.mockRejectedValueOnce(new Error("disk full"));
    expect(await submit("https://a.example")).toContain("บันทึกที่อยู่ไม่ได้");
  });
});
