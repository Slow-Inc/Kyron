import type { DiscordLinkCode } from "@kyron/contracts";
import { Button, Notice, Time } from "./ui";
import type { PageProps } from "./use-workspace";

/** Gives the reader a code that proves to KYRON which Discord account is theirs. */
export function DiscordLink({ workspace }: PageProps) {
  const { token, request, runAccountAction, pendingAccountAction, showAccountMessage } = workspace;
  const { discordLinkCode, showDiscordLinkCode } = workspace;

  const fail = (text: string) => showAccountMessage({ tone: "danger", text });
  const requestCode = async () => {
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
    <div className="space-y-4">
      <Button
        variant="primary"
        busy={pendingAccountAction === "discord-code"}
        disabled={!token}
        onClick={() => void runAccountAction("discord-code", requestCode)}
        className="w-full sm:w-auto"
      >
        {token ? "ขอรหัสเชื่อม Discord" : "เข้าสู่ระบบเพื่อเชื่อมบัญชี"}
      </Button>
      <div aria-live="polite">
        {discordLinkCode && (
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
    </div>
  );
}
