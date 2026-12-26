import { parseWebConfig } from "@kyron/config";
import { PROVIDER_CATALOG } from "@kyron/contracts";
import { headers } from "next/headers";
import { WorkspaceShell } from "../components/workspace-shell";
import type { WorkspaceTab } from "../lib/project-switcher";
import type { SupabaseSettings } from "../lib/sign-in";
import { loadSeededWorkspace } from "../lib/workspace-client";

export const dynamic = "force-dynamic";

interface HomePageProps {
  searchParams: Promise<{ tab?: string; project?: string }>;
}

const VALID_TABS: readonly WorkspaceTab[] = [
  "overview",
  "my-work",
  "api",
  "github",
  "knowledge",
  "meetings",
  "scheduling",
  "kyron",
  "team",
  "integrations",
  "onboarding",
];

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const result = await loadSeededWorkspace();
  let apiBaseUrl = "http://127.0.0.1:4000";
  let installerUrl: string | null = null;
  let supabase: SupabaseSettings | null = null;
  let hasSampleAccounts = false;
  try {
    const config = parseWebConfig(process.env);
    apiBaseUrl = config.API_BASE_URL;
    if (config.SUPABASE_URL && config.SUPABASE_PUBLISHABLE_KEY) {
      supabase = { url: config.SUPABASE_URL, publishableKey: config.SUPABASE_PUBLISHABLE_KEY };
    }
    hasSampleAccounts = !supabase && config.KYRON_ENV !== "production";
    const inDesktopApp = (await headers()).get("user-agent")?.includes("KyronDesktop/");
    if (!inDesktopApp) installerUrl = config.DESKTOP_DOWNLOAD_URL ?? null;
  } catch {
    // Error is already surfaced safely via initialSeed.
  }

  const initialTab: WorkspaceTab = VALID_TABS.includes(params.tab as WorkspaceTab)
    ? (params.tab as WorkspaceTab)
    : "overview";

  return (
    <WorkspaceShell
      apiBaseUrl={apiBaseUrl}
      installerUrl={installerUrl}
      supabase={supabase}
      hasSampleAccounts={hasSampleAccounts}
      providers={PROVIDER_CATALOG}
      initialSeed={result}
      initialTab={initialTab}
      initialProjectId={params.project ?? null}
    />
  );
}
