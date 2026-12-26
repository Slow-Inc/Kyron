import type { LinkedIdentity } from "@kyron/contracts";
import { DiscordLink } from "../discord-link";
import { Button, EmptyState, Notice, PanelList, SectionTitle, StatusBadge } from "../ui";
import { useAccountData } from "../use-account-data";
import type { PageProps } from "../use-workspace";

export function OnboardingPage({ workspace }: PageProps) {
  return (
    <div className="max-w-xl space-y-8">
      <section className="space-y-4">
        <SectionTitle hint="KYRON จะให้รหัสที่ใช้ได้ครั้งเดียว ส่งรหัสนี้ให้ KYRON bot ใน Discord เพื่อยืนยันว่าเป็นบัญชีของคุณ">
          เชื่อมบัญชี Discord
        </SectionTitle>
        <DiscordLink workspace={workspace} />
      </section>
      {workspace.token && <LinkedAccounts workspace={workspace} />}
    </div>
  );
}

function LinkedAccounts({ workspace }: PageProps) {
  const { providerLabel, request, showAccountMessage, runAccountAction, askToConfirm } = workspace;
  const { pendingAccountAction } = workspace;
  const { data, failed, reload } = useAccountData<{ identities: LinkedIdentity[] }>(
    { workspace },
    "/api/v1/identities",
  );
  const identities = data?.identities;

  const unlink = async ({ provider, externalId }: LinkedIdentity) => {
    try {
      const path = `/api/v1/identities/${provider}/${encodeURIComponent(externalId)}`;
      const res = await request(path, { method: "DELETE" });
      showAccountMessage(
        res.ok
          ? { tone: "success", text: `เลิกเชื่อม ${providerLabel(provider)} แล้ว` }
          : { tone: "danger", text: "เลิกเชื่อมบัญชีไม่สำเร็จ กรุณาลองใหม่" },
      );
      reload();
    } catch {
      showAccountMessage({ tone: "danger", text: "เชื่อมต่อ API ไม่สำเร็จ" });
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>บัญชีที่เชื่อมแล้ว</SectionTitle>
        <Button variant="quiet" onClick={reload}>
          ตรวจอีกครั้ง
        </Button>
      </div>
      {failed && (
        <Notice tone="danger" title="โหลดรายชื่อบัญชีไม่สำเร็จ">
          กดตรวจอีกครั้งเพื่อลองใหม่
        </Notice>
      )}
      {identities?.length === 0 && (
        <EmptyState title="ยังไม่มีบัญชีที่เชื่อม">หลังส่งรหัสใน Discord แล้ว กดตรวจอีกครั้ง บัญชีจะขึ้นที่นี่</EmptyState>
      )}
      {identities && identities.length > 0 && (
        <PanelList>
          {identities.map((identity) => {
            const { provider, externalId, verified } = identity;
            const label = providerLabel(provider);
            const key = `unlink:${provider}:${externalId}`;
            return (
              <li
                key={key}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 text-sm"
              >
                <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <p className="font-medium">{label}</p>
                    <StatusBadge
                      meta={
                        verified
                          ? { label: "ยืนยันแล้ว", tone: "success" }
                          : { label: "ยังไม่ยืนยัน", tone: "warning" }
                      }
                    />
                  </div>
                  <p className="font-mono text-xs text-muted">{externalId}</p>
                </div>
                <Button
                  variant="dangerQuiet"
                  aria-label={`เลิกเชื่อม ${label} ${externalId}`}
                  busy={pendingAccountAction === key}
                  disabled={pendingAccountAction !== undefined}
                  onClick={() =>
                    askToConfirm({
                      title: "เลิกเชื่อมบัญชี",
                      body: `บัญชี ${label} นี้จะถาม KYRON ในชื่อของคุณไม่ได้อีก จนกว่าจะเชื่อมใหม่`,
                      confirmLabel: "เลิกเชื่อม",
                      onConfirm: () => void runAccountAction(key, () => unlink(identity)),
                    })
                  }
                >
                  เลิกเชื่อม
                </Button>
              </li>
            );
          })}
        </PanelList>
      )}
    </section>
  );
}
