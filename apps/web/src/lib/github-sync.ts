import type { GitHubSyncCursor } from "@kyron/contracts";

const REASONS: Record<string, string> = {
  GitHubAccessRemoved:
    "KYRON อ่าน repository นี้ไม่ได้แล้ว ตรวจว่า KYRON GitHub App ยังติดตั้งอยู่ใน repository นี้",
  GitHubPermissionMissing: "KYRON GitHub App ยังไม่มีสิทธิ์อ่านข้อมูลบางส่วนของ repository นี้",
  GitHubRateLimited: "GitHub จำกัดจำนวนครั้งที่อ่านได้ กรุณาลองใหม่ภายหลัง",
};

/** Reads the repository from GitHub now. Returns the problem, or undefined when all is read. */
export async function syncRepository(
  request: (path: string, options: { method: "POST" }) => Promise<Response>,
  projectId: string,
  repositoryId: string,
): Promise<string | undefined> {
  const failed = "ซิงก์ GitHub ไม่สำเร็จ กรุณาลองใหม่";
  try {
    const path = `/api/v1/projects/${projectId}/github/repositories/${encodeURIComponent(repositoryId)}/sync`;
    const res = await request(path, { method: "POST" });
    if (!res.ok) {
      return res.status === 503 ? "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า GitHub App" : failed;
    }
    const result = (await res.json()) as { status?: string; cursors?: GitHubSyncCursor[] };
    if (result.status !== "stale") return undefined;
    const reason = result.cursors?.find((cursor) => cursor.lastError)?.lastError;
    return (reason && REASONS[reason]) || failed;
  } catch {
    return "เชื่อมต่อ API ไม่สำเร็จ";
  }
}
