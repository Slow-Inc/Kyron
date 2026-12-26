import { parseWebConfig } from "@kyron/config";
import { GoogleAnswer } from "../../../../components/google-answer";

export const dynamic = "force-dynamic";

interface CallbackProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Google sends the reader back here with its answer. */
export default async function GoogleCallbackPage({ searchParams }: CallbackProps) {
  const { code, state } = await searchParams;
  return (
    <GoogleAnswer
      apiBaseUrl={parseWebConfig(process.env).API_BASE_URL}
      code={typeof code === "string" ? code : null}
      state={typeof state === "string" ? state : null}
    />
  );
}
