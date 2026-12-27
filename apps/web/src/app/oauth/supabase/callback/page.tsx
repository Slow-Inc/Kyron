import { parseWebConfig } from "@kyron/config";
import { notFound } from "next/navigation";
import { ProviderAnswer } from "../../../../components/supabase-answer";

export const dynamic = "force-dynamic";

export default function SupabaseCallbackPage() {
  const config = parseWebConfig(process.env);
  if (!config.SUPABASE_URL || !config.SUPABASE_PUBLISHABLE_KEY) notFound();
  return (
    <ProviderAnswer
      apiBaseUrl={config.API_BASE_URL}
      supabase={{ url: config.SUPABASE_URL, publishableKey: config.SUPABASE_PUBLISHABLE_KEY }}
    />
  );
}
