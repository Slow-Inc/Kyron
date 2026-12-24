import type { ProviderCatalogEntry } from "@kyron/contracts";
import { ClockIcon } from "../icons";
import { CAPABILITY_LABELS } from "../statuses";
import { Button, PanelList, StatusBadge } from "../ui";
import { type PageProps, readError } from "../use-workspace";

export function IntegrationsPage({ workspace }: PageProps) {
  const { token, activeProject, isManager, providers, request, reloadAfterChange } = workspace;
  const { actionProps, busy, succeed, fail } = workspace;

  const toggleConnection = async (entry: ProviderCatalogEntry) => {
    if (!token || !activeProject) return;
    const existing = activeProject.integrations.find((item) => item.provider === entry.provider);
    const nextStatus = existing?.status === "connected" ? "disconnected" : "connected";
    try {
      const res = await request(`/api/v1/projects/${activeProject.id}/integrations`, {
        method: "PUT",
        body: {
          provider: entry.provider,
          capabilities: [...entry.supportedCapabilities],
          status: nextStatus,
          config: {},
        },
      });
      if (!res.ok) {
        fail((await readError(res)) ?? "ไม่สามารถอัปเดตการเชื่อมต่อได้");
        return;
      }
      succeed(`${entry.label}: ${nextStatus === "connected" ? "เชื่อมต่อแล้ว" : "ตัดการเชื่อมต่อแล้ว"}`);
      await reloadAfterChange();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  return (
    <PanelList>
      {providers.map((entry) => {
        const connected = activeProject?.integrations.some(
          (item) => item.provider === entry.provider && item.status === "connected",
        );
        const comingSoon = entry.adapterStatus === "coming_soon";
        return (
          <li
            key={entry.provider}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 text-sm"
          >
            <div className="min-w-0 flex-1 basis-64 space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="text-base font-semibold">{entry.label}</h2>
                <StatusBadge
                  meta={
                    connected
                      ? { label: "เชื่อมต่อแล้ว", tone: "success" }
                      : comingSoon
                        ? { label: "ยังไม่เปิดให้ใช้", tone: "neutral", icon: ClockIcon }
                        : { label: "พร้อมเชื่อมต่อ", tone: "action" }
                  }
                />
              </div>
              <p className="text-muted">
                {entry.supportedCapabilities
                  .map((capability) => CAPABILITY_LABELS[capability])
                  .join(", ")}
              </p>
            </div>
            <Button
              variant={connected ? "dangerQuiet" : "secondary"}
              aria-label={
                isManager && !comingSoon
                  ? `${connected ? "ตัดการเชื่อมต่อ" : "เชื่อมต่อ"} ${entry.label}`
                  : undefined
              }
              className="w-full sm:w-52"
              {...actionProps(`provider:${entry.provider}`, () => toggleConnection(entry))}
              disabled={comingSoon || !token || !isManager || busy}
            >
              {comingSoon
                ? "รองรับในระยะถัดไป"
                : !token
                  ? "เข้าสู่ระบบเพื่อเชื่อมต่อ"
                  : !isManager
                    ? "เฉพาะ Owner และ Maintainer"
                    : connected
                      ? "ตัดการเชื่อมต่อ"
                      : "เชื่อมต่อ"}
            </Button>
          </li>
        );
      })}
    </PanelList>
  );
}
