import {
  ALLOWED_GOOGLE_CALENDAR_SCOPES,
  type Connections,
  type DiscordChannelBinding,
  type GitHubRepoBinding,
  type ProviderId,
} from "@kyron/contracts";
import { useState } from "react";
import { syncRepository } from "../../lib/github-sync";
import { keepOpenProject } from "../../lib/session";
import { AddForm } from "../add-form";
import { DiscordLink } from "../discord-link";
import { ClockIcon } from "../icons";
import { RepositoryPicker } from "../repository-picker";
import { CAPABILITY_LABELS } from "../statuses";
import {
  Button,
  EmptyState,
  Notice,
  PanelList,
  SectionTitle,
  StatusBadge,
  type StatusMeta,
  Tag,
} from "../ui";
import { useAccountData } from "../use-account-data";
import type { PageProps } from "../use-workspace";

interface CalendarStatus {
  accountEmail: string;
  status: string;
}

const CONNECTED: StatusMeta = { label: "เชื่อมต่อแล้ว", tone: "success" };
const SAMPLE: StatusMeta = { label: "ข้อมูลตัวอย่าง", tone: "warning" };
const NOT_SET_UP: StatusMeta = { label: "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า", tone: "neutral" };
const CHECKING: StatusMeta = { label: "กำลังตรวจสถานะ", tone: "neutral", icon: ClockIcon };
const UNKNOWN: StatusMeta = { label: "ตรวจสถานะไม่สำเร็จ", tone: "danger" };
const COMING_SOON: StatusMeta = { label: "ยังไม่เปิดให้ใช้", tone: "neutral", icon: ClockIcon };

export function IntegrationsPage({ workspace }: PageProps) {
  const { token, activeProject, providers, views } = workspace;
  const [openSetup, setOpenSetup] = useState<ProviderId | null>(null);
  const connections = useAccountData<Connections>({ workspace }, "/api/v1/connections");
  const calendar = useAccountData<{ connection: CalendarStatus | null }>(
    { workspace },
    "/api/v1/calendar/google/status",
  );
  const modes = connections.data;
  const connection = calendar.data?.connection;
  const myCalendar = connection?.status === "connected" ? connection : null;

  /** What is true now: the server's own setup, and what this project or account has added to it. */
  const statusOf = (provider: ProviderId): StatusMeta => {
    if (connections.failed) return UNKNOWN;
    if (!modes) return CHECKING;
    if (provider === "github") {
      if (modes.github === "off") return NOT_SET_UP;
      if (!views) return CHECKING;
      if (views.githubRepositories.length === 0) {
        return { label: "ยังไม่ได้ผูก repository", tone: "action" };
      }
      return modes.github === "sample" ? SAMPLE : CONNECTED;
    }
    if (provider === "discord") {
      if (modes.discordBot === "off") return NOT_SET_UP;
      if (modes.discordBot === "offline") return { label: "บอตออฟไลน์", tone: "danger" };
      if (!views) return CHECKING;
      if (views.discordChannels === null) return UNKNOWN;
      if (views.discordChannels.length === 0) return { label: "ยังไม่ได้ผูกห้อง", tone: "action" };
      return CONNECTED;
    }
    if (modes.googleCalendar === "off") return NOT_SET_UP;
    if (calendar.failed) return UNKNOWN;
    if (!calendar.data) return CHECKING;
    if (!myCalendar) {
      // Either the reader ended it here, or Google did.
      return { label: connection ? "การเชื่อมต่อสิ้นสุดแล้ว" : "ยังไม่ได้เชื่อมต่อ", tone: "action" };
    }
    return modes.googleCalendar === "sample" ? SAMPLE : CONNECTED;
  };
  const canSetUp = (provider: ProviderId) =>
    (provider === "github" && modes !== undefined && modes.github !== "off") ||
    (provider === "discord" && modes !== undefined && modes.discordBot !== "off") ||
    (provider === "google_calendar" && modes !== undefined && modes.googleCalendar !== "off");

  return (
    <div className="space-y-6">
      {modes?.temporaryData && (
        <Notice tone="warning" title="เซิร์ฟเวอร์นี้เก็บข้อมูลไว้ชั่วคราว">
          ข้อมูลจะหายเมื่อปิดเซิร์ฟเวอร์ อย่าเพิ่งใส่ข้อมูลที่ทีมต้องใช้จริง
        </Notice>
      )}
      <PanelList>
        {providers.map((entry) => {
          const { provider, label } = entry;
          const comingSoon = entry.adapterStatus === "coming_soon";
          const isOpen = openSetup === provider;
          const setupId = `setup-${provider}`;
          return (
            <li key={provider} className="space-y-4 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <div className="min-w-0 flex-1 basis-64 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <h2 className="text-base font-semibold">{label}</h2>
                    {(comingSoon || token) && (
                      <StatusBadge meta={comingSoon ? COMING_SOON : statusOf(provider)} />
                    )}
                    {provider === "google_calendar" && myCalendar && (
                      <Tag>{myCalendar.accountEmail}</Tag>
                    )}
                  </div>
                  <p className="text-muted">
                    {entry.supportedCapabilities
                      .map((capability) => CAPABILITY_LABELS[capability])
                      .join(", ")}
                  </p>
                </div>
                {!comingSoon && !token && <p className="text-muted">เข้าสู่ระบบเพื่อดูสถานะและตั้งค่า</p>}
                {!comingSoon && token && canSetUp(provider) && (
                  <Button
                    aria-label={`${isOpen ? "ซ่อนการตั้งค่า" : "ตั้งค่า"} ${label}`}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? setupId : undefined}
                    onClick={() => setOpenSetup(isOpen ? null : provider)}
                    className="w-full sm:w-auto"
                  >
                    {isOpen ? "ซ่อนการตั้งค่า" : "ตั้งค่า"}
                  </Button>
                )}
              </div>
              {isOpen && modes && (
                <div
                  id={setupId}
                  className="space-y-4 rounded-control border border-line bg-sunken/50 p-4"
                >
                  {provider === "github" && (
                    <GitHubSetup workspace={workspace} isSample={modes.github === "sample"} />
                  )}
                  {provider === "google_calendar" && (
                    <CalendarSetup
                      workspace={workspace}
                      isSample={modes.googleCalendar === "sample"}
                      connectedEmail={myCalendar?.accountEmail ?? null}
                      onChange={calendar.reload}
                    />
                  )}
                  {provider === "discord" && <DiscordSetup workspace={workspace} />}
                </div>
              )}
            </li>
          );
        })}
      </PanelList>
      {activeProject && views && (
        <DiscordChannels workspace={workspace} channels={views.discordChannels} />
      )}
    </div>
  );
}

function GitHubSetup({ workspace, isSample }: PageProps & { isSample: boolean }) {
  const { activeProject, isManager, views, request } = workspace;
  const repositories = views?.githubRepositories ?? [];

  const readNow = async (saved: unknown) => {
    const { repository } = saved as { repository?: GitHubRepoBinding };
    if (!activeProject || !repository) return undefined;
    const problem = await syncRepository(request, activeProject.id, repository.repositoryId);
    return problem && `ผูก ${repository.fullName} แล้ว แต่ยังดึงข้อมูลไม่ได้ ${problem}`;
  };

  return (
    <>
      <div className="space-y-1">
        <h3 className="font-semibold">Repository ของโครงการนี้</h3>
        <p className="max-w-[65ch] text-muted">
          {isSample
            ? "เซิร์ฟเวอร์นี้ยังไม่ได้ต่อ GitHub จริง ผูกได้เฉพาะ repository ตัวอย่าง"
            : "KYRON อ่าน PR, issue และ commit อย่างเดียว ไม่แก้อะไรใน GitHub"}
        </p>
      </div>
      {repositories.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {repositories.map((repo) => (
            <Tag key={repo.id}>{repo.fullName}</Tag>
          ))}
        </div>
      )}
      {isManager ? (
        <AddForm
          workspace={workspace}
          name="github-repo"
          label="ผูก repository"
          saved="ผูก repository และดึงข้อมูลแล้ว"
          reasons={{
            403: "KYRON อ่าน repository นี้ไม่ได้แล้ว กรุณาโหลดรายการใหม่",
            502: "ติดต่อ GitHub ไม่สำเร็จ กรุณาลองใหม่",
          }}
          start={{ search: "", fullName: "" }}
          fields={(form) => (
            <RepositoryPicker
              key={activeProject?.id}
              workspace={workspace}
              form={form}
              connected={repositories.map((repo) => repo.fullName)}
            />
          )}
          toRequest={({ fullName }) =>
            fullName
              ? { path: "github/repositories", body: { fullName } }
              : "กรุณาเลือก repository ที่ต้องการผูก"
          }
          afterSave={readNow}
          changesProject
        />
      ) : (
        <p className="text-muted">เฉพาะ Owner และ Maintainer ผูก repository ได้</p>
      )}
    </>
  );
}

const SAMPLE_CALENDAR = {
  accountEmail: "sample-calendar@example.com",
  accessToken: "sample-calendar",
  scopes: ALLOWED_GOOGLE_CALENDAR_SCOPES,
};

function CalendarSetup({
  workspace,
  isSample,
  connectedEmail,
  onChange,
}: PageProps & { isSample: boolean; connectedEmail: string | null; onChange: () => void }) {
  const { request, runAccountAction, pendingAccountAction, showAccountMessage } = workspace;
  const succeed = (text: string) => showAccountMessage({ tone: "success", text });
  const fail = (text: string) => showAccountMessage({ tone: "danger", text });

  /** Calls the calendar API and gives the reply to `done` when it worked. */
  const change = (
    action: "start" | "connect" | "revoke" | "read-check",
    failed: string,
    done: (reply: Record<string, unknown>) => void,
    { body, reasons = {} }: { body?: unknown; reasons?: Record<number, string> } = {},
  ) => {
    const isBusy = pendingAccountAction === `calendar:${action}`;
    const run = async () => {
      try {
        const method = action === "read-check" ? "GET" : "POST";
        const res = await request(`/api/v1/calendar/google/${action}`, { method, body });
        if (res.ok) done((await res.json()) as Record<string, unknown>);
        else fail(reasons[res.status] ?? failed);
        onChange();
      } catch {
        fail("เชื่อมต่อ API ไม่สำเร็จ");
      }
    };
    return {
      busy: isBusy,
      disabled: pendingAccountAction !== undefined,
      onClick: () => void runAccountAction(`calendar:${action}`, run),
    };
  };
  const openGoogle = ({ url }: Record<string, unknown>) => {
    if (typeof url === "string" && url.startsWith("https://accounts.google.com/")) {
      keepOpenProject(workspace.activeProject?.id ?? null);
      window.location.assign(url);
    } else {
      fail("ที่อยู่สำหรับเข้าสู่ระบบ Google ไม่ถูกต้อง");
    }
  };

  return (
    <>
      <div className="space-y-1">
        <h3 className="font-semibold">ปฏิทินของคุณ</h3>
        <p className="max-w-[65ch] text-muted">
          {isSample
            ? "เซิร์ฟเวอร์นี้ยังไม่ได้ต่อ Google จริง ปฏิทินตัวอย่างใช้ลองขั้นตอนนัดหมายเท่านั้น ไม่มีนัดเข้าปฏิทินจริง"
            : "KYRON ดูได้ว่าคุณว่างเมื่อไร และเพิ่มนัดที่ทุกคนตอบรับแล้ว คุณอนุญาตที่หน้าของ Google เอง ข้อความที่พิมพ์ค้างไว้ในฟอร์มอื่นจะหายเมื่อไปหน้านั้น"}
        </p>
      </div>
      {connectedEmail ? (
        <div className="flex flex-wrap gap-3">
          <Button
            {...change(
              "read-check",
              "ตรวจสิทธิ์กับ Google ไม่สำเร็จ กรุณาลองใหม่ ถ้ายังไม่สำเร็จ ให้กดเลิกเชื่อมปฏิทินแล้วเชื่อมใหม่",
              () => succeed("KYRON ยังมีสิทธิ์ใช้ปฏิทินนี้"),
              {
                reasons: {
                  403: "KYRON ใช้ปฏิทินนี้ไม่ได้แล้ว กรุณาเชื่อมใหม่",
                  500: "KYRON มีปัญหา จึงยังตรวจสิทธิ์ไม่ได้ กรุณาลองใหม่",
                },
              },
            )}
          >
            ตรวจสิทธิ์
          </Button>
          <Button
            variant="dangerQuiet"
            {...change("revoke", "เลิกเชื่อมปฏิทินไม่สำเร็จ กรุณาลองใหม่", ({ revokedAtGoogle }) =>
              succeed(
                revokedAtGoogle === false
                  ? "ลบออกจาก KYRON แล้ว แต่แจ้ง Google ไม่สำเร็จ ลบสิทธิ์ที่ myaccount.google.com/permissions"
                  : "เลิกเชื่อมปฏิทินแล้ว",
              ),
            )}
          >
            เลิกเชื่อมปฏิทิน
          </Button>
        </div>
      ) : isSample ? (
        <Button
          variant="primary"
          {...change("connect", "เชื่อมปฏิทินตัวอย่างไม่สำเร็จ", () => succeed("เชื่อมปฏิทินตัวอย่างแล้ว"), {
            body: SAMPLE_CALENDAR,
          })}
        >
          เชื่อมปฏิทินตัวอย่าง
        </Button>
      ) : (
        <Button
          variant="primary"
          {...change("start", "เริ่มเชื่อมกับ Google ไม่สำเร็จ กรุณาลองใหม่", openGoogle)}
        >
          เชื่อมด้วยบัญชี Google
        </Button>
      )}
    </>
  );
}

function DiscordSetup({ workspace }: PageProps) {
  return (
    <>
      <div className="space-y-1">
        <h3 className="font-semibold">เชื่อมบัญชี Discord แล้วผูกห้อง</h3>
        <ol className="max-w-[65ch] list-decimal space-y-1 pl-5 text-muted">
          <li>
            ขอรหัสด้านล่าง แล้วพิมพ์ <code className="font-mono">/kyron-link</code> ใน Discord
          </li>
          <li>
            พิมพ์ <code className="font-mono">/kyron-channel connect</code> ในห้องที่ต้องการให้ KYRON ตอบ
          </li>
        </ol>
      </div>
      <DiscordLink workspace={workspace} />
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
