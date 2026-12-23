/** The installer link to show, or null inside the desktop app and before one is published. */
export function desktopDownloadUrl(
  configuredUrl: string | undefined,
  userAgent: string | null,
): string | null {
  if (userAgent?.includes("KyronDesktop/")) return null;
  return configuredUrl ?? null;
}
