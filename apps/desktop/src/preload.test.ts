import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { invoke } }));

/** Runs the script on a minimal copy of the setup page and returns its parts. */
async function openSetupPage(search: string, missing?: string) {
  const page = new EventTarget();
  const form = new EventTarget();
  const input = { value: "" };
  const error = { textContent: "" };
  const parts: Record<string, unknown> = { form, input, "[role=alert]": error };
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === missing ? null : parts[selector]),
  });
  vi.stubGlobal("location", { search });
  await import("./preload");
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
  return { input, error, submit };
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
