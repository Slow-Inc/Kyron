import { isLocalUrl, isSecureUrl } from "@kyron/config/secure-url";

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:[\\/]/i;
const parseUrl = (text: string) => (URL.canParse(text) ? new URL(text) : null);

/** Returns the origin of a KYRON web address, or null when it is not safe to open. */
export function parseServerAddress(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  const hasScheme = HAS_SCHEME.test(text);
  let url = parseUrl(hasScheme ? text : `http://${text}`);
  if (url && !hasScheme && !isLocalUrl(url)) url = parseUrl(`https://${text}`);
  if (!url || url.username || url.password) return null;
  return isSecureUrl(url) ? url.origin : null;
}

/** Other schemes can start programs on the computer, so only web links leave the app. */
export function isExternalLink(url: string): boolean {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}
