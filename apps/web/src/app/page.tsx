import { parseWebConfig } from "@kyron/config";
import { PROVIDER_CATALOG } from "@kyron/contracts";
import { WorkspaceShell } from "../components/workspace-shell";
import type { WorkspaceTab } from "../lib/project-switcher";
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
  try {
    apiBaseUrl = parseWebConfig(process.env).API_BASE_URL;
  } catch {
    // Error is already surfaced safely via initialSeed.
  }

  const initialTab: WorkspaceTab = VALID_TABS.includes(params.tab as WorkspaceTab)
    ? (params.tab as WorkspaceTab)
    : "overview";

  return (
    <WorkspaceShell
      apiBaseUrl={apiBaseUrl}
      providers={PROVIDER_CATALOG}
      initialSeed={result}
      initialTab={initialTab}
      initialProjectId={params.project ?? null}
    />
  );
}
