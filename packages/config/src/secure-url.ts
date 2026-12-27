/** The web app callback path that receives Google, Microsoft, and GitHub sign-in answers. */
export const SUPABASE_CALLBACK_PATH = "/oauth/supabase/callback";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether the URL points to this computer. */
export function isLocalUrl(url: URL): boolean {
  return LOCAL_HOSTS.has(url.hostname);
}

/** Allows https anywhere, and http only on this computer. */
export function isSecureUrl(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && isLocalUrl(url));
}

/** Whether the URL has only a scheme, host and port: no path, query, fragment or sign-in. */
export function isBareUrl(url: URL): boolean {
  return url.href === `${url.origin}/`;
}
