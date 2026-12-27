import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SUPABASE_CALLBACK_PATH } from "@kyron/config/secure-url";

/** The page of the web app that takes the answer of Google, Microsoft or GitHub. */
const ANSWER_PATH = SUPABASE_CALLBACK_PATH;
const ANSWER_PARTS = ["code", "error", "error_code"];
/** Longer than the five minutes that Supabase gives a person, so that its refusal still arrives. */
const WAIT_MS = 10 * 60_000;

const DONE_PAGE = `<!doctype html><html lang="th"><meta charset="utf-8"><title>KYRON</title>
<meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">
<body style="font:1rem system-ui;margin:4rem auto;max-width:30rem;padding:0 1rem">
<h1 style="font-size:1.5rem">กลับไปที่แอป KYRON ได้เลย</h1><p>ปิดหน้านี้ได้</p></body></html>`;

let waiting: Server | null = null;

function stopWaiting(): void {
  waiting?.close();
  waiting = null;
}

/**
 * Whether the web app of this server is leaving for the sign-in page of a provider.
 * The desktop app only knows the KYRON web server address and not SUPABASE_URL (which may be a
 * custom auth domain configured on the web server), so it cannot compare the provider host here.
 * Security does not depend on the host check: only the tab that started sign-in holds the PKCE
 * verifier, and the callback is only accepted when `redirect_to` matches this server's callback.
 */
export function isProviderSignIn(url: string, server: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, pathname, searchParams } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") return false;
  return (
    pathname.endsWith("/auth/v1/authorize") &&
    searchParams.get("redirect_to") === `${server}${ANSWER_PATH}`
  );
}

/**
 * Lets the reader sign in with the computer's own browser, because Google refuses to do it inside
 * an app. The browser brings the answer to an address on this computer, and `open` gets the page
 * of the web app that can use it. Only that page has the secret that belongs to the answer, so an
 * answer from somebody else is worth nothing.
 */
export async function signInWithBrowser(
  url: string,
  server: string,
  openBrowser: (url: string) => void,
  open: (url: string) => void,
): Promise<void> {
  stopWaiting();
  const receiver = createServer((request, response) => {
    // Anything on this computer can ask here, also with an address that is none.
    const asked = `http://127.0.0.1${request.url}`;
    const address = URL.canParse(asked) ? new URL(asked) : null;
    const answer = new URLSearchParams();
    for (const part of ANSWER_PARTS) {
      const value = address?.searchParams.get(part);
      if (value) answer.set(part, value);
    }
    const isAnswer =
      request.method === "GET" && address?.pathname === ANSWER_PATH && answer.size > 0;
    response.writeHead(isAnswer ? 200 : 404, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      connection: "close",
    });
    response.end(isAnswer ? DONE_PAGE : undefined);
    if (!isAnswer || waiting !== receiver) return;
    stopWaiting();
    open(`${server}${ANSWER_PATH}?${answer}`);
  });
  waiting = receiver;
  await new Promise<void>((resolve, reject) => {
    receiver.once("error", reject);
    receiver.listen(0, "127.0.0.1", resolve);
  });
  // Another attempt may have begun meanwhile.
  if (waiting !== receiver) {
    receiver.close();
    return;
  }
  const timer = setTimeout(() => receiver.close(), WAIT_MS);
  receiver.once("close", () => clearTimeout(timer));
  const target = new URL(url);
  const { port } = receiver.address() as AddressInfo;
  target.searchParams.set("redirect_to", `http://127.0.0.1:${port}${ANSWER_PATH}`);
  openBrowser(target.href);
}
