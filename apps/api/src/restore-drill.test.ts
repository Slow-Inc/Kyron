import { PGlite } from "@electric-sql/pglite";
import {
  applyMigrations,
  bookApprovedSchedulingRequest,
  type CalendarBookingProvider,
  type CardDeliveryTransport,
  confirmDecisionDraft,
  connectGoogleCalendar,
  createDecisionDraft,
  createSchedulingRequest,
  deliverPendingOutbox,
  deliverPendingSchedulingCards,
  enqueueSchedulingDeliveries,
  type FreeBusyProvider,
  listDocumentRevisions,
  listProjectAuditEvents,
  listProjectDecisions,
  respondToSchedulingCard,
  UncertainBookingError,
  updateTask,
  uploadDocumentRevision,
} from "@kyron/database";
import { describe, expect, it } from "vitest";

describe("P8-03 (#65): Disposable sandbox backup/restore drill & idempotent queued-work replay", () => {
  it("restores a failed sandbox from backup and replays pending outbox, cards, and uncertain bookings without duplicates", async () => {
    const calSecret = "restore-drill-calendar-secret-0123456789";

    // External provider state that survives sandbox crash/restart.
    const outboxReceivedIds: string[] = [];
    const cardSentKeys: string[] = [];
    const remoteBookedByKey = new Map<string, string>();
    let remoteCreateCalls = 0;
    let simulateDiscordOutage = true;
    let simulateBookingTimeout = true;
    let failPostErrorLookup = false;

    const freeBusyProvider: FreeBusyProvider = {
      async getBusyIntervals() {
        return { ok: true, busy: [] };
      },
    };
    const bookingProvider: CalendarBookingProvider = {
      async findEventByBookingKey({ bookingKey }) {
        if (failPostErrorLookup) {
          failPostErrorLookup = false;
          throw new Error("Simulated transient outage during post-error lookup");
        }
        const eventId = remoteBookedByKey.get(bookingKey);
        return eventId ? { found: true, eventId } : { found: false };
      },
      async createEvent({ bookingKey }) {
        remoteCreateCalls += 1;
        const eventId = `gcal-restore-${remoteCreateCalls}`;
        remoteBookedByKey.set(bookingKey, eventId);
        if (simulateBookingTimeout) {
          simulateBookingTimeout = false;
          failPostErrorLookup = true;
          throw new Error("Simulated outage right after remote calendar create");
        }
        return { eventId };
      },
    };
    const cardTransport: CardDeliveryTransport = {
      async sendCard({ deliveryKey, channel }) {
        if (channel === "discord_card" && simulateDiscordOutage) {
          simulateDiscordOutage = false;
          throw new Error("Simulated Discord outage");
        }
        cardSentKeys.push(deliveryKey);
        return { externalMessageId: `msg-${cardSentKeys.length}` };
      },
    };

    // --- 1. Primary Sandbox (db1): commit work across domains and hit mid-flight outages ---
    const db1 = new PGlite();
    await applyMigrations(db1);
    await db1.exec(`
      INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');
      INSERT INTO users (id, email, display_name) VALUES
        ('user-lead', 'lead@example.com', 'Mina Lead'),
        ('user-dev', 'dev@example.com', 'Arun Dev');
      INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
        ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project');
      INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
        ('mem-1', 'ws-1', 'proj-alpha', 'user-lead', 'owner'),
        ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member');
      INSERT INTO features (id, workspace_id, project_id, title, owner_id, status) VALUES
        ('feat-1', 'ws-1', 'proj-alpha', 'Core Auth', 'user-lead', 'in_progress');
      INSERT INTO tasks (id, workspace_id, project_id, feature_id, title, owner_id, status) VALUES
        ('task-1', 'ws-1', 'proj-alpha', 'feat-1', 'Harden session cookie', 'user-dev', 'in_progress');
    `);

    // Commit task update (creates audit + pending outbox event).
    await updateTask(db1, "user-lead", "proj-alpha", "task-1", {
      version: 1,
      status: "done",
      weight: 5,
    });

    // Commit versioned document + confirmed decision.
    const doc = await uploadDocumentRevision(db1, "user-lead", "proj-alpha", {
      title: "Restore Spec",
      filename: "restore-v1.md",
      mimeType: "text/markdown",
      content: "Committed state must survive sandbox crash and restore.",
    });
    const draft = await createDecisionDraft(db1, "user-lead", "proj-alpha", {
      decisionKey: "backup-policy",
      title: "Backup restore drill policy",
      decision: "Run disposable restore drills before release",
      rationale: "Prove committed state survives crashes",
      alternatives: ["Manual verification only"],
      sourceLocators: [doc.sourceLocator],
    });
    await confirmDecisionDraft(db1, "user-lead", "proj-alpha", draft.id, {
      reviewerId: "user-lead",
      effectiveAt: "2026-12-20T00:00:00.000Z",
    });

    // Commit calendars + approved scheduling request + partial delivery outage + uncertain booking timeout.
    await connectGoogleCalendar(
      db1,
      "user-lead",
      {
        accountEmail: "lead@example.com",
        scopes: [
          "https://www.googleapis.com/auth/calendar.freebusy",
          "https://www.googleapis.com/auth/calendar.events",
        ],
        accessToken: "tok-lead",
      },
      calSecret,
    );
    await connectGoogleCalendar(
      db1,
      "user-dev",
      {
        accountEmail: "dev@example.com",
        scopes: ["https://www.googleapis.com/auth/calendar.freebusy"],
        accessToken: "tok-dev",
      },
      calSecret,
    );
    const sched = await createSchedulingRequest(db1, "user-lead", "proj-alpha", {
      title: "Post-Restore Sync",
      slotStart: "2026-12-23T09:00:00.000Z",
      slotEnd: "2026-12-23T10:00:00.000Z",
      participantIds: ["user-dev"],
      expiresAt: "2026-12-22T18:00:00.000Z",
    });
    await enqueueSchedulingDeliveries(db1, "user-lead", "proj-alpha", sched.id, [
      "web_inbox",
      "discord_card",
    ]);
    const preCrashDeliver = await deliverPendingSchedulingCards(
      db1,
      "user-lead",
      "proj-alpha",
      cardTransport,
      { requestId: sched.id },
    );
    expect(preCrashDeliver.delivered).toBe(1); // web_inbox succeeded
    expect(preCrashDeliver.failed).toBe(1); // discord_card failed due to outage

    // Also create a second scheduling request that remains pending v1 across the crash for card replay.
    const pendingSched = await createSchedulingRequest(db1, "user-lead", "proj-alpha", {
      title: "Restore Drill Pending Card",
      slotStart: "2026-12-23T09:00:00.000Z",
      slotEnd: "2026-12-23T10:00:00.000Z",
      participantIds: ["user-dev"],
      expiresAt: "2026-12-22T18:00:00.000Z",
    });
    await enqueueSchedulingDeliveries(db1, "user-lead", "proj-alpha", pendingSched.id, [
      "web_inbox",
      "discord_card",
    ]);
    simulateDiscordOutage = true;
    const pendingPreCrashDeliver = await deliverPendingSchedulingCards(
      db1,
      "user-lead",
      "proj-alpha",
      cardTransport,
      { requestId: pendingSched.id },
    );
    expect(pendingPreCrashDeliver.delivered).toBe(1); // web_inbox succeeded
    expect(pendingPreCrashDeliver.failed).toBe(1); // discord_card failed due to outage

    const fixedClock = () => new Date("2026-12-20T10:00:00.000Z");
    await respondToSchedulingCard(
      db1,
      "user-dev",
      "proj-alpha",
      sched.id,
      {
        action: "accept",
        expectedVersion: 1,
      },
      { now: fixedClock },
    );

    // Hit uncertain provider timeout on booking right before sandbox crash!
    await expect(
      bookApprovedSchedulingRequest(db1, "user-lead", "proj-alpha", sched.id, {
        encryptionSecret: calSecret,
        freeBusyProvider,
        bookingProvider,
        now: fixedClock,
      }),
    ).rejects.toBeInstanceOf(UncertainBookingError);
    expect(remoteCreateCalls).toBe(1);

    // --- 2. Take disposable PostgreSQL data-dir backup & destroy primary sandbox (db1) ---
    const backup = await db1.dumpDataDir("none");
    await db1.close();

    // --- 3. Restore into a fresh sandbox (db2) and verify committed state + replay queued work ---
    const db2 = new PGlite({ loadDataDir: backup });
    try {
      const audits = await listProjectAuditEvents(db2, "user-lead", "proj-alpha");
      expect(audits).toHaveLength(1);
      const docs = await listDocumentRevisions(db2, "user-lead", "proj-alpha");
      expect(docs).toHaveLength(1);
      expect(docs[0]?.sourceLocator).toBe(doc.sourceLocator);
      const decisions = await listProjectDecisions(db2, "user-lead", "proj-alpha");
      expect(decisions).toHaveLength(1);
      expect(decisions[0]?.status).toBe("confirmed");

      // Replay pending outbox -> delivers exactly once, second replay delivers 0.
      const outboxPass1 = await deliverPendingOutbox(db2, async (event) => {
        outboxReceivedIds.push(event.eventId);
      });
      expect(outboxPass1).toEqual({ delivered: 1, failed: 0 });
      const outboxPass2 = await deliverPendingOutbox(db2, async (event) => {
        outboxReceivedIds.push(event.eventId);
      });
      expect(outboxPass2).toEqual({ delivered: 0, failed: 0 });
      expect(outboxReceivedIds).toHaveLength(1);

      // Replay pending scheduling card deliveries for pendingSched -> recovers discord_card, skips web_inbox (0 duplicates).
      // Stale v1 deliveries for already-approved v2 `sched` are skipped (0 sent).
      const staleCardReplay = await deliverPendingSchedulingCards(
        db2,
        "user-lead",
        "proj-alpha",
        cardTransport,
        { requestId: sched.id },
      );
      expect(staleCardReplay.delivered).toBe(0);

      const cardReplay = await deliverPendingSchedulingCards(
        db2,
        "user-lead",
        "proj-alpha",
        cardTransport,
        { requestId: pendingSched.id },
      );
      expect(cardReplay.delivered).toBe(1);
      expect(cardReplay.failed).toBe(0);
      expect(cardReplay.skippedAlreadyDelivered).toBe(1);
      expect(cardSentKeys).toHaveLength(3);
      expect(new Set(cardSentKeys).size).toBe(3);

      // Replay uncertain booking -> reconciles by bookingKey without creating a second remote event!
      const bookingReplay = await bookApprovedSchedulingRequest(
        db2,
        "user-lead",
        "proj-alpha",
        sched.id,
        {
          encryptionSecret: calSecret,
          freeBusyProvider,
          bookingProvider,
          now: fixedClock,
        },
      );
      expect(bookingReplay.outcome).toBe("reconciled");
      if (bookingReplay.outcome === "reconciled") {
        expect(bookingReplay.externalEventId).toBe("gcal-restore-1");
        expect(bookingReplay.request.status).toBe("booked");
      }
      expect(remoteCreateCalls).toBe(1);
    } finally {
      await db2.close();
    }
  });
});
