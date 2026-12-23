const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Returns the origin of a KYRON web address, or null when it is not safe to open. */
export function parseServerAddress(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text);
  const address = text.includes("://") ? text : `${isLocal ? "http" : "https"}://${text}`;
  if (!URL.canParse(address)) return null;

  const url = new URL(address);
  if (url.username || url.password) return null;
  const allowed =
    url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
  return allowed ? url.origin : null;
}

/** Other schemes can start programs on the computer, so only web links leave the app. */
export function isExternalLink(url: string): boolean {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}
