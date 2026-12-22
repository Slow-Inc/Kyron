import { ConfigError, parseWebConfig } from "@kyron/config";
import { type SeededWorkspace, SeededWorkspaceSchema } from "@kyron/contracts";

export type SeededWorkspaceResult =
  | { ok: true; workspace: SeededWorkspace }
  | { ok: false; kind: "config" | "unreachable" | "invalid_payload"; message: string };

export async function loadSeededWorkspace(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<SeededWorkspaceResult> {
  let apiBaseUrl: string;
  try {
    apiBaseUrl = parseWebConfig(env).API_BASE_URL;
  } catch (error) {
    if (error instanceof ConfigError) {
      return { ok: false, kind: "config", message: error.message };
    }
    return { ok: false, kind: "config", message: "Invalid web configuration." };
  }

  let response: Response;
  try {
    const endpoint = new URL("/api/v1/workspace/seed", apiBaseUrl);
    response = await fetchImpl(endpoint, { cache: "no-store" });
  } catch {
    return {
      ok: false,
      kind: "unreachable",
      message: "ไม่สามารถเชื่อมต่อ KYRON API ได้ กรุณาเริ่มเซิร์ฟเวอร์ด้วย `bun run dev:api`",
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      kind: "unreachable",
      message: `KYRON API ตอบกลับสถานะ HTTP ${response.status}`,
    };
  }

  try {
    const json: unknown = await response.json();
    const workspace = SeededWorkspaceSchema.parse(json);
    return { ok: true, workspace };
  } catch {
    return {
      ok: false,
      kind: "invalid_payload",
      message: "ข้อมูลจาก KYRON API ไม่ตรงตามสัญญาข้อมูล (SeededWorkspaceSchema)",
    };
  }
}
