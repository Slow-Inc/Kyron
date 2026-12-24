import type { DiscordChannelBinding, ProviderCatalogEntry } from "@kyron/contracts";
import { ClockIcon } from "../icons";
import { CAPABILITY_LABELS } from "../statuses";
import { Button, EmptyState, Notice, PanelList, SectionTitle, StatusBadge } from "../ui";
import type { PageProps } from "../use-workspace";

export function IntegrationsPage({ workspace }: PageProps) {
  const { token, activeProject, isManager, providers, views } = workspace;
  const { saveChange, actionProps, busy } = workspace;

  const toggleConnection = async (entry: ProviderCatalogEntry) => {
    const existing = activeProject?.integrations.find((item) => item.provider === entry.provider);
    const nextStatus = existing?.status === "connected" ? "disconnected" : "connected";
    await saveChange(
      "integrations",
      {
        method: "PUT",
        body: {
          provider: entry.provider,
          capabilities: [...entry.supportedCapabilities],
          status: nextStatus,
          config: {},
        },
      },
      {
        saved: `${entry.label}: ${nextStatus === "connected" ? "เชื่อมต่อแล้ว" : "ตัดการเชื่อมต่อแล้ว"}`,
        failed: "ไม่สามารถอัปเดตการเชื่อมต่อได้",
      },
    );
  };

  return (
    <>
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
      {views && <DiscordChannels workspace={workspace} channels={views.discordChannels} />}
    </>
  );
}

function DiscordChannels({
  workspace,
  channels,
}: PageProps & { channels: DiscordChannelBinding[] | null }) {
  const { activeProject, isManager, saveChange, confirmProps } = workspace;

  const disconnect = (channel: DiscordChannelBinding) =>
    saveChange(
      `discord/channels/${channel.channelId}`,
      { method: "DELETE" },
      { saved: `เลิกผูก #${channel.channelName} แล้ว`, failed: "เลิกผูกห้องไม่สำเร็จ" },
    );

  return (
    <section className="space-y-3">
      <SectionTitle
        hint={
          <>
            ผูกห้องเพิ่มด้วยคำสั่ง <code className="font-mono">/kyron-channel connect</code> ในห้อง Discord
            นั้น ผู้ใช้คำสั่งต้องเป็น Owner หรือ Maintainer ของโครงการ และมีสิทธิ์ Manage Channels ในห้อง
          </>
        }
      >
        ห้อง Discord ของโครงการนี้
      </SectionTitle>
      {channels === null ? (
        <Notice tone="danger" title="โหลดรายชื่อห้องไม่สำเร็จ">
          กดรีเฟรชข้อมูลเพื่อลองใหม่
        </Notice>
      ) : channels.length === 0 ? (
        <EmptyState title="ยังไม่มีห้องที่ผูกกับโครงการนี้" />
      ) : (
        <PanelList>
          {channels.map((channel) => (
            <li
              key={channel.channelId}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 text-sm"
            >
              <p className="min-w-0 font-medium [overflow-wrap:anywhere]">#{channel.channelName}</p>
              {isManager && (
                <Button
                  variant="dangerQuiet"
                  aria-label={`เลิกผูก #${channel.channelName}`}
                  {...confirmProps(`channel:${channel.channelId}`, () => disconnect(channel), {
                    title: "เลิกผูกห้อง",
                    body: `ห้อง #${channel.channelName} จะไม่ผูกกับโครงการ ${activeProject?.name ?? ""} อีก จนกว่าจะผูกใหม่จาก Discord`,
                    confirmLabel: "เลิกผูก",
                  })}
                >
                  เลิกผูก
                </Button>
              )}
            </li>
          ))}
        </PanelList>
      )}
    </section>
  );
}
