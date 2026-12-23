import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type { SchedulingInboxItem, SchedulingRequestRecord } from "@kyron/contracts";
import { applyMigrations, type CardDeliveryTransport } from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-org', 'org@example.com', 'Mina Organizer'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-org', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

describe("P6-05 (#58): Synchronized scheduling inbox status & deduplicated card delivery retries", () => {
  it("keeps inbox and scheduling status identical across transitions and recovers failed deliveries without duplicate cards", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-sched-inbox-secret-0123456789",
    });

    let failFirstDiscordSend = true;
    const sentKeys: string[] = [];
    let msgSeq = 0;

    const schedulingCardTransport: CardDeliveryTransport = {
      async sendCard({ deliveryKey, channel }) {
        if (channel === "discord_card" && failFirstDiscordSend) {
          failFirstDiscordSend = false;
          throw new Error("Discord webhook 503 transient failure");
        }
        sentKeys.push(deliveryKey);
        msgSeq += 1;
        return { externalMessageId: `card-msg-${msgSeq}` };
      },
    };

    const app = buildApp(config, {
      db,
      sessionSecret: "test-sched-inbox-secret-0123456789",
      schedulingCardTransport,
      clock: () => new Date("2026-12-20T10:00:00.000Z"),
    });

    async function login(email: string): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { email },
      });
      return (res.json() as { token: string }).token;
    }

    try {
      const orgToken = await login("org@example.com");
      const devToken = await login("dev@example.com");
      const otherToken = await login("other@example.com");

      // 1. Create a scheduling request.
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/scheduling/requests",
        headers: { authorization: `Bearer ${orgToken}` },
        payload: {
          title: "Security Review",
          slotStart: "2026-12-22T14:00:00.000Z",
          slotEnd: "2026-12-22T15:00:00.000Z",
          participantIds: ["user-dev"],
          expiresAt: "2026-12-21T18:00:00.000Z",
        },
      });
      expect(createRes.statusCode).toBe(201);
      const { request: created } = createRes.json() as { request: SchedulingRequestRecord };

      // 1b. Invalid delivery channels return 400 and non-organizer member cannot trigger /deliver (403).
      const badChannelRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${created.id}/deliver`,
        headers: { authorization: `Bearer ${orgToken}` },
        payload: { channels: ["carrier_pigeon"] },
      });
      expect(badChannelRes.statusCode).toBe(400);

      const unauthorizedDeliverRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${created.id}/deliver`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { channels: ["web_inbox"] },
      });
      expect(unauthorizedDeliverRes.statusCode).toBe(403);

      // 2. First delivery attempt: web_inbox succeeds, discord_card fails transiently.
      const attempt1 = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${created.id}/deliver`,
        headers: { authorization: `Bearer ${orgToken}` },
        payload: { channels: ["web_inbox", "discord_card"] },
      });
      expect(attempt1.statusCode).toBe(200);
      const a1Body = attempt1.json() as {
        delivered: number;
        failed: number;
        skippedAlreadyDelivered: number;
      };
      expect(a1Body.delivered).toBe(1);
      expect(a1Body.failed).toBe(1);
      expect(a1Body.skippedAlreadyDelivered).toBe(0);

      // 3. Retry delivery: recovers discord_card and suppresses duplicate web_inbox card!
      const attempt2 = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${created.id}/deliver`,
        headers: { authorization: `Bearer ${orgToken}` },
        payload: { channels: ["web_inbox", "discord_card"] },
      });
      expect(attempt2.statusCode).toBe(200);
      const a2Body = attempt2.json() as {
        delivered: number;
        failed: number;
        skippedAlreadyDelivered: number;
      };
      expect(a2Body.delivered).toBe(1);
      expect(a2Body.failed).toBe(0);
      expect(a2Body.skippedAlreadyDelivered).toBe(1);

      // 4. Third delivery call suppresses ALL duplicates (0 new sends).
      const attempt3 = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${created.id}/deliver`,
        headers: { authorization: `Bearer ${orgToken}` },
        payload: { channels: ["web_inbox", "discord_card"] },
      });
      expect(attempt3.statusCode).toBe(200);
      const a3Body = attempt3.json() as {
        delivered: number;
        failed: number;
        skippedAlreadyDelivered: number;
      };
      expect(a3Body.delivered).toBe(0);
      expect(a3Body.failed).toBe(0);
      expect(a3Body.skippedAlreadyDelivered).toBe(2);
      expect(sentKeys).toHaveLength(2);
      expect(new Set(sentKeys).size).toBe(2);

      // 5. Inbox and Scheduling page show identical 'pending' status (needsAction=true for participant).
      const [inboxPendingRes, schedPendingRes] = await Promise.all([
        app.inject({
          method: "GET",
          url: "/api/v1/inbox/scheduling",
          headers: { authorization: `Bearer ${devToken}` },
        }),
        app.inject({
          method: "GET",
          url: "/api/v1/projects/proj-alpha/scheduling/requests",
          headers: { authorization: `Bearer ${devToken}` },
        }),
      ]);
      const inboxPending = (inboxPendingRes.json() as { items: SchedulingInboxItem[] }).items[0];
      const schedPending = (schedPendingRes.json() as { requests: SchedulingRequestRecord[] })
        .requests[0];
      expect(inboxPending?.status).toBe("pending");
      expect(schedPending?.status).toBe("pending");
      expect(inboxPending?.needsAction).toBe(true);
      expect(inboxPending?.deliveries.every((d) => d.status === "delivered")).toBe(true);

      // 6. Participant accepts -> Inbox and Scheduling page immediately agree on 'approved' (v2).
      const acceptRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/scheduling/requests/${created.id}/respond`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "accept", expectedVersion: 1 },
      });
      expect(acceptRes.statusCode).toBe(200);

      const [inboxApprovedRes, schedApprovedRes] = await Promise.all([
        app.inject({
          method: "GET",
          url: "/api/v1/inbox/scheduling",
          headers: { authorization: `Bearer ${devToken}` },
        }),
        app.inject({
          method: "GET",
          url: "/api/v1/projects/proj-alpha/scheduling/requests",
          headers: { authorization: `Bearer ${devToken}` },
        }),
      ]);
      const inboxApproved = (inboxApprovedRes.json() as { items: SchedulingInboxItem[] }).items[0];
      const schedApproved = (schedApprovedRes.json() as { requests: SchedulingRequestRecord[] })
        .requests[0];
      expect(inboxApproved?.status).toBe("approved");
      expect(schedApproved?.status).toBe("approved");
      expect(inboxApproved?.version).toBe(schedApproved?.version);
      expect(inboxApproved?.needsAction).toBe(false);

      // 7. Cross-project user sees zero items from proj-alpha in their inbox, and repeated projectId returns 400.
      const otherInboxRes = await app.inject({
        method: "GET",
        url: "/api/v1/inbox/scheduling",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(otherInboxRes.statusCode).toBe(200);
      expect((otherInboxRes.json() as { items: SchedulingInboxItem[] }).items).toEqual([]);

      const repeatedInboxProj = await app.inject({
        method: "GET",
        url: "/api/v1/inbox/scheduling?projectId=a&projectId=b",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(repeatedInboxProj.statusCode).toBe(400);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
