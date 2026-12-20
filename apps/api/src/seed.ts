import { type SeededWorkspace, SeededWorkspaceSchema } from "@kyron/contracts";

const SEED_TIMESTAMP = "2026-12-14T00:00:00.000Z";

export function getSeededWorkspace(): SeededWorkspace {
  return SeededWorkspaceSchema.parse({
    workspaceId: "ws-kyron-seed",
    workspaceName: "KYRON Seeded Workspace",
    mode: "seeded",
    generatedAt: SEED_TIMESTAMP,
    projects: [
      {
        id: "proj-atlas",
        slug: "atlas",
        name: "Atlas Auth",
        summary: "ปรับระบบล็อกอินและแยกสิทธิ์ session ตามโครงการ",
        owner: "Mina",
        progressPercent: 100,
        completedTasks: 8,
        totalTasks: 8,
        readiness: "pending_checks",
        pendingChecks: ["Staging smoke test", "Security review"],
        observedAt: SEED_TIMESTAMP,
      },
      {
        id: "proj-beacon",
        slug: "beacon",
        name: "Beacon Billing API",
        summary: "อัปเดตใบเสร็จและตรวจความพร้อมก่อนขึ้น production",
        owner: "Arun",
        progressPercent: 75,
        completedTasks: 6,
        totalTasks: 8,
        readiness: "blocked",
        pendingChecks: ["Production webhook verification"],
        observedAt: SEED_TIMESTAMP,
      },
    ],
  });
}
