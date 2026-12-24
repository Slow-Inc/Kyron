import type { DiscordLinkCode, ProviderId } from "@kyron/contracts";
import { Button, Field, fieldClass, Notice, Time } from "../ui";
import { type PageProps, readError } from "../use-workspace";

export function OnboardingPage({ workspace }: PageProps) {
  const { token, activeProject, providers, providerLabel, request } = workspace;
  const { runAccountAction, pendingAccountAction, showAccountMessage } = workspace;
  const { drafts, setDraft, clearLinkExternalId } = workspace;
  const { discordLinkCode, showDiscordLinkCode } = workspace;
  const { linkProvider, linkExternalId } = drafts;
  const isDiscord = linkProvider === "discord";

  const succeed = (text: string) => showAccountMessage({ tone: "success", text });
  const fail = (text: string) => showAccountMessage({ tone: "danger", text });

  const linkIdentity = async () => {
    if (!token || !linkExternalId.trim()) return;
    try {
      const res = await request("/api/v1/identities/link", {
        method: "POST",
        body: { provider: linkProvider, externalId: linkExternalId.trim() },
      });
      if (!res.ok) {
        fail((await readError(res)) ?? "เชื่อมบัญชีไม่สำเร็จ");
        return;
      }
      clearLinkExternalId(linkExternalId);
      succeed(`เชื่อมบัญชี ${providerLabel(linkProvider)} เรียบร้อยแล้ว`);
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  const requestDiscordCode = async () => {
    if (!token) return;
    try {
      const res = await request("/api/v1/identities/discord/code", { method: "POST" });
      if (!res.ok) {
        fail(
          res.status === 503
            ? "ยังไม่ได้ตั้งค่า Discord bot ของ KYRON กรุณาติดต่อผู้ดูแลระบบ"
            : "ขอรหัสไม่สำเร็จ กรุณาลองใหม่",
        );
        return;
      }
      showDiscordLinkCode((await res.json()) as DiscordLinkCode);
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void runAccountAction("link", isDiscord ? requestDiscordCode : linkIdentity);
      }}
      className="max-w-xl space-y-5"
    >
      <p className="text-sm text-muted">
        โครงการที่เลือก:{" "}
        <span className="font-medium text-text">{activeProject?.name ?? "ยังไม่ได้เลือก"}</span>
      </p>
      <Field id="link-provider" label="ผู้ให้บริการบัญชี">
        <select
          id="link-provider"
          value={linkProvider}
          onChange={(event) => setDraft({ linkProvider: event.target.value as ProviderId })}
          className={fieldClass}
        >
          {providers.map((entry) => (
            <option key={entry.provider} value={entry.provider}>
              {entry.label}
            </option>
          ))}
        </select>
      </Field>
      {isDiscord ? (
        <p className="text-sm text-muted">
          KYRON จะให้รหัสที่ใช้ได้ครั้งเดียว ส่งรหัสนี้ให้ KYRON bot ใน Discord เพื่อยืนยันว่าเป็นบัญชีของคุณ
        </p>
      ) : (
        <Field id="link-external-id" label="รหัสบัญชีภายนอก">
          <input
            id="link-external-id"
            type="text"
            value={linkExternalId}
            onChange={(event) => setDraft({ linkExternalId: event.target.value })}
            aria-describedby="link-external-id-hint"
            autoComplete="off"
            className={fieldClass}
          />
          <p id="link-external-id-hint" className="text-sm text-muted">
            เช่น ชื่อผู้ใช้หรือรหัสผู้ใช้ของบริการนั้น
          </p>
        </Field>
      )}
      <Button
        type="submit"
        variant="primary"
        busy={pendingAccountAction === "link"}
        disabled={!token || (!isDiscord && !linkExternalId.trim())}
        className="w-full sm:w-auto"
      >
        {!token ? "เข้าสู่ระบบเพื่อเชื่อมบัญชี" : isDiscord ? "ขอรหัสเชื่อม Discord" : "เชื่อมบัญชี"}
      </Button>
      <div aria-live="polite">
        {isDiscord && discordLinkCode && (
          <Notice tone="action" title="ส่งรหัสนี้ใน Discord">
            <p>
              <code className="font-mono text-base font-semibold">{discordLinkCode.code}</code>
            </p>
            <p>
              พิมพ์ <code className="font-mono">/kyron-link</code> เลือกคำสั่งของ KYRON จากรายการที่ขึ้นมา
              แล้ววางรหัสในช่อง code
            </p>
            <p>
              ใช้ได้ครั้งเดียวถึง <Time value={discordLinkCode.expiresAt} /> อย่าส่งรหัสนี้ให้คนอื่น เพราะบัญชี
              Discord ที่ใช้รหัสจะเข้าถึงข้อมูลในชื่อของคุณ
            </p>
          </Notice>
        )}
      </div>
    </form>
  );
}
