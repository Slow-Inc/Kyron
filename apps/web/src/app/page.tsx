import { parseWebConfig } from "@kyron/config";
import { PROVIDER_CATALOG } from "@kyron/contracts";
import { WorkspaceShell } from "../components/workspace-shell";
import { loadSeededWorkspace } from "../lib/workspace-client";

export const dynamic = "force-dynamic";

interface HomePageProps {
  searchParams: Promise<{ tab?: string; project?: string }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const result = await loadSeededWorkspace();
  let apiBaseUrl = "http://127.0.0.1:4000";
  try {
    apiBaseUrl = parseWebConfig(process.env).API_BASE_URL;
  } catch {
    // Error is already surfaced safely via initialSeed.
  }

  const initialTab =
    params.tab === "integrations" || params.tab === "onboarding" ? params.tab : "overview";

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
