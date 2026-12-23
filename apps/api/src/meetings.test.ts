import { PGlite } from "@electric-sql/pglite";
import { parseApiConfig } from "@kyron/config";
import type {
  DocumentSearchResponse,
  MeetingMinutes,
  MeetingSession,
  TranscriptSegment,
} from "@kyron/contracts";
import {
  applyMigrations,
  confirmDecisionDraft,
  createDecisionDraft,
  uploadDocumentRevision,
} from "@kyron/database";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";

async function createSeededDb() {
  const db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'slow-inc', 'Slow Inc');

    INSERT INTO users (id, email, display_name) VALUES
      ('user-host', 'host@example.com', 'Mina Host'),
      ('user-dev', 'dev@example.com', 'Arun Dev'),
      ('user-late', 'late@example.com', 'Ton LateJoin'),
      ('user-viewer', 'viewer@example.com', 'Noi Viewer'),
      ('user-other', 'other@example.com', 'Jane Other');

    INSERT INTO projects (id, workspace_id, slug, name, summary) VALUES
      ('proj-alpha', 'ws-1', 'alpha', 'Atlas Auth', 'Core auth project'),
      ('proj-beta', 'ws-1', 'beta', 'Beacon Private', 'Restricted project');

    INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role) VALUES
      ('mem-1', 'ws-1', 'proj-alpha', 'user-host', 'owner'),
      ('mem-2', 'ws-1', 'proj-alpha', 'user-dev', 'member'),
      ('mem-3', 'ws-1', 'proj-alpha', 'user-late', 'member'),
      ('mem-viewer', 'ws-1', 'proj-alpha', 'user-viewer', 'viewer'),
      ('mem-4', 'ws-1', 'proj-beta', 'user-other', 'owner');
  `);
  return db;
}

describe("Phase 5 (G5 #47-#53): Meeting consent, private tracks, bilingual transcripts, sourced minutes, publish/retract & suggestions", () => {
  it("enforces unanimous consent & revalidation, private tracks, revisioned bilingual transcripts, publish/retract search consistency, manual_import label & silent-unless-mentioned suggestions", async () => {
    const db = await createSeededDb();
    const config = parseApiConfig({
      KYRON_ENV: "test",
      KYRON_SESSION_SECRET: "test-meetings-session-secret-0123456789",
    });
    const app = buildApp(config, {
      db,
      sessionSecret: "test-meetings-secret-0123456789",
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
      const hostToken = await login("host@example.com");
      const devToken = await login("dev@example.com");
      const lateToken = await login("late@example.com");
      const viewerToken = await login("viewer@example.com");
      const otherToken = await login("other@example.com");

      // Viewer cannot create a meeting session (403).
      const viewerCreateRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings",
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: {
          title: "Unauthorized Viewer Meeting",
          purpose: "Should be rejected by RBAC/RLS",
          audience: "Atlas Auth",
          retentionDays: 30,
          stopControl: "Stop button",
          expectedParticipantIds: ["user-viewer"],
        },
      });
      expect(viewerCreateRes.statusCode).toBe(403);

      // Viewer cannot be added to expectedParticipantIds at creation (400).
      const viewerParticipantCreate = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings",
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          title: "Meeting with Viewer Participant",
          purpose: "Should reject viewer role from consent participants",
          audience: "Atlas Auth",
          retentionDays: 30,
          stopControl: "Stop button",
          expectedParticipantIds: ["user-host", "user-viewer"],
        },
      });
      expect(viewerParticipantCreate.statusCode).toBe(400);

      const refDoc = await uploadDocumentRevision(db, "user-host", "proj-alpha", {
        title: "Webhook RFC",
        filename: "webhook-rfc.md",
        mimeType: "text/markdown",
        content: "Proposal to adopt signed webhooks.",
      });

      // --- P5-01 (#47): Consent disclosure + unanimous consent + join/withdraw/reconnect revalidation ---
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings",
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          title: "Architecture Weekly",
          purpose: "Review webhook migration and capture sourced minutes",
          audience: "Atlas Auth project members only",
          retentionDays: 30,
          stopControl: "Click Stop Recording or leave channel to revoke immediately",
          expectedParticipantIds: ["user-host", "user-dev"],
        },
      });
      expect(createRes.statusCode).toBe(201);
      const { meeting: mtg } = createRes.json() as { meeting: MeetingSession };
      expect(mtg.captureState).toBe("awaiting_consent");

      // Cannot finalize tracks before unanimous consent (409).
      const prematureTracks = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/tracks/finalize`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          tracks: [
            { speakerUserId: "user-host", startOffsetMs: 0, endOffsetMs: 5000, gapBeforeMs: 0 },
          ],
        },
      });
      expect(prematureTracks.statusCode).toBe(409);

      // Cannot ingest live transcript segments before unanimous consent (409).
      const prematureTranscript = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/transcript`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          segments: [
            {
              segmentKey: "seg-premature",
              language: "en",
              speakerUserId: "user-host",
              speakerUncertain: false,
              startOffsetMs: 0,
              endOffsetMs: 1000,
              text: "Should be blocked",
              idempotencyKey: "premature-1",
            },
          ],
        },
      });
      expect(prematureTranscript.statusCode).toBe(409);

      // Non-participant viewer cannot grant consent (403).
      const nonParticipantGrant = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { eventType: "grant" },
      });
      expect(nonParticipantGrant.statusCode).toBe(403);

      // Host + Dev grant consent concurrently in round 1 -> FOR UPDATE guarantees unanimous capturing.
      const [hostGrant1, devGrant1] = await Promise.all([
        app.inject({
          method: "POST",
          url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
          headers: { authorization: `Bearer ${hostToken}` },
          payload: { eventType: "grant" },
        }),
        app.inject({
          method: "POST",
          url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
          headers: { authorization: `Bearer ${devToken}` },
          payload: { eventType: "grant" },
        }),
      ]);
      expect(hostGrant1.statusCode).toBe(200);
      expect(devGrant1.statusCode).toBe(200);
      const grantStates = [
        (hostGrant1.json() as { meeting: MeetingSession }).meeting.captureState,
        (devGrant1.json() as { meeting: MeetingSession }).meeting.captureState,
      ];
      expect(grantStates).toContain("capturing");

      // member_joined without targetUserId is rejected (400).
      const missingTargetJoin = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: { eventType: "member_joined" },
      });
      expect(missingTargetJoin.statusCode).toBe(400);

      // member_joined with a viewer targetUserId is rejected (400).
      const viewerTargetJoin = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: { eventType: "member_joined", targetUserId: "user-viewer" },
      });
      expect(viewerTargetJoin.statusCode).toBe(400);

      // New member joins -> IMMEDIATELY blocks capture and advances to round 2 pending revalidation!
      const joinEvent = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: { eventType: "member_joined", targetUserId: "user-late" },
      });
      const blockedMtg = (joinEvent.json() as { meeting: MeetingSession }).meeting;
      expect(blockedMtg.captureState).toBe("blocked_revalidation");
      expect(blockedMtg.consentRound).toBe(2);

      // Transcript ingestion is also blocked during blocked_revalidation (409).
      const blockedTranscript = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/transcript`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          segments: [
            {
              segmentKey: "seg-blocked",
              language: "en",
              speakerUserId: "user-host",
              speakerUncertain: false,
              startOffsetMs: 0,
              endOffsetMs: 1000,
              text: "Blocked during revalidation",
              idempotencyKey: "blocked-1",
            },
          ],
        },
      });
      expect(blockedTranscript.statusCode).toBe(409);

      // All 3 participants grant consent for round 2 -> capturing restored.
      for (const tok of [hostToken, devToken, lateToken]) {
        await app.inject({
          method: "POST",
          url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
          headers: { authorization: `Bearer ${tok}` },
          payload: { eventType: "grant" },
        });
      }

      // Participant withdraw pauses capture & requires revalidation in round 3.
      const withdrawRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { eventType: "withdraw" },
      });
      expect(withdrawRes.statusCode).toBe(200);
      expect((withdrawRes.json() as { meeting: MeetingSession }).meeting.captureState).toBe(
        "blocked_revalidation",
      );
      expect((withdrawRes.json() as { meeting: MeetingSession }).meeting.consentRound).toBe(3);

      // Participant reconnect also keeps capture blocked & increments to round 4.
      const reconnectRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { eventType: "reconnected" },
      });
      expect(reconnectRes.statusCode).toBe(200);
      expect((reconnectRes.json() as { meeting: MeetingSession }).meeting.captureState).toBe(
        "blocked_revalidation",
      );
      expect((reconnectRes.json() as { meeting: MeetingSession }).meeting.consentRound).toBe(4);

      // All 3 participants grant consent for round 4 -> capturing restored.
      for (const tok of [hostToken, devToken, lateToken]) {
        await app.inject({
          method: "POST",
          url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
          headers: { authorization: `Bearer ${tok}` },
          payload: { eventType: "grant" },
        });
      }

      // Participant refuse blocks capture & increments to round 5.
      const refuseRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
        headers: { authorization: `Bearer ${lateToken}` },
        payload: { eventType: "refuse", reason: "Not ready to record yet" },
      });
      expect(refuseRes.statusCode).toBe(200);
      expect((refuseRes.json() as { meeting: MeetingSession }).meeting.captureState).toBe(
        "blocked_revalidation",
      );
      expect((refuseRes.json() as { meeting: MeetingSession }).meeting.consentRound).toBe(5);

      // All 3 participants grant consent for round 5 -> capturing restored.
      for (const tok of [hostToken, devToken, lateToken]) {
        await app.inject({
          method: "POST",
          url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/consent`,
          headers: { authorization: `Bearer ${tok}` },
          payload: { eventType: "grant" },
        });
      }

      // --- P5-02 (#48): Finalize private tracks (rejects unconsented speaker buffer, aligns offsets/gaps) ---
      const badSpeakerTrack = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/tracks/finalize`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          tracks: [
            { speakerUserId: "user-other", startOffsetMs: 0, endOffsetMs: 1000, gapBeforeMs: 0 },
          ],
        },
      });
      expect(badSpeakerTrack.statusCode).toBe(403);

      const finalizeRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/tracks/finalize`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          tracks: [
            { speakerUserId: "user-host", startOffsetMs: 0, endOffsetMs: 12000, gapBeforeMs: 0 },
            {
              speakerUserId: "user-dev",
              startOffsetMs: 14500,
              endOffsetMs: 28000,
              gapBeforeMs: 2500,
            },
          ],
        },
      });
      expect(finalizeRes.statusCode).toBe(200);

      // --- P5-03 (#49): Bilingual Thai/English transcript ingestion (idempotent retry) & revisioned correction ---
      // Reject non-participant speaker attribution (400).
      const badSpeakerSeg = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/transcript`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          segments: [
            {
              segmentKey: "seg-bad-speaker",
              language: "en",
              speakerUserId: "user-other",
              speakerUncertain: false,
              startOffsetMs: 0,
              endOffsetMs: 1000,
              text: "Outsider speaker",
              idempotencyKey: "bad-speaker-1",
            },
          ],
        },
      });
      expect(badSpeakerSeg.statusCode).toBe(400);

      const segPayload = {
        segments: [
          {
            segmentKey: "seg-1",
            language: "th",
            speakerUserId: "user-host",
            speakerUncertain: false,
            startOffsetMs: 0,
            endOffsetMs: 12000,
            text: "เราควรเปลี่ยนไปใช้ signed webhook ในสัปดาห์หน้า",
            idempotencyKey: "stt-req-1-seg-1",
          },
          {
            segmentKey: "seg-2",
            language: "en",
            speakerUserId: null,
            speakerUncertain: true,
            startOffsetMs: 14500,
            endOffsetMs: 28000,
            text: "Agreed, keep polling fallback during rollout.",
            idempotencyKey: "stt-req-1-seg-2",
          },
        ],
      };
      const ingest1 = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/transcript`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: segPayload,
      });
      expect(ingest1.statusCode).toBe(201);
      const { segments: segs1 } = ingest1.json() as { segments: TranscriptSegment[] };
      expect(segs1).toHaveLength(2);
      expect(segs1[1]?.speakerUncertain).toBe(true);

      // Retrying ingestion with same idempotencyKey returns existing segments without duplicates!
      const ingestRetry = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/transcript`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: segPayload,
      });
      expect(ingestRetry.statusCode).toBe(201);
      expect((ingestRetry.json() as { segments: TranscriptSegment[] }).segments[0]?.id).toBe(
        segs1[0]?.id,
      );

      // Reviewer corrects Thai segment -> creates revision 2 preserving rev 1 & original time offsets.
      const corrRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/transcript`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          segmentKey: "seg-1",
          text: "เราควรเปลี่ยนไปใช้ HMAC-SHA256 signed webhook ในสัปดาห์หน้า",
        },
      });
      expect(corrRes.statusCode).toBe(200);
      const corrected = (corrRes.json() as { segment: TranscriptSegment }).segment;
      expect(corrected.revisionNumber).toBe(2);
      expect(corrected.startOffsetMs).toBe(0);
      expect(corrected.endOffsetMs).toBe(12000);

      // --- P5-04 (#50): Draft sourced minutes (cited proposal -> draft decision; uncited stays uncited) ---
      // Reject proposal carrying an unauthorized / unknown sourceLocator (400).
      const badPropLocatorRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/minutes`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          summary: "Should fail because proposal cites foreign locator",
          linkedDocumentLocators: [refDoc.sourceLocator],
          linkedSegmentIds: [segs1[0]?.id ?? ""],
          proposals: [
            {
              decisionKey: "forged-source-proposal",
              title: "Forged citation",
              proposal: "Cite unauthorized doc",
              rationale: "Should be rejected",
              sourceLocators: ["kyron://projects/proj-beta/documents/doc-secret/revisions/1"],
            },
          ],
        },
      });
      expect(badPropLocatorRes.statusCode).toBe(400);

      const draftMinRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/minutes`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          summary: "สรุปประชุม: อนุมัติแนวทาง UNIQUE_MINUTES_PHRASE_ALPHA พร้อม fallback",
          linkedDocumentLocators: [refDoc.sourceLocator],
          linkedSegmentIds: [segs1[0]?.id ?? ""],
          proposals: [
            {
              decisionKey: "meeting-webhook-rollout",
              title: "Rollout signed webhooks",
              proposal: "Enable signed webhooks next week",
              rationale: "Reduces sync lag",
              sourceLocators: [refDoc.sourceLocator],
            },
            {
              decisionKey: "uncited-idea",
              title: "Uncited brainstorm",
              proposal: "Rewrite everything in Rust",
              rationale: "Spontaneous idea with no source",
              sourceLocators: [],
            },
          ],
        },
      });
      expect(draftMinRes.statusCode).toBe(201);
      const { minutes: draftMin } = draftMinRes.json() as { minutes: MeetingMinutes };
      expect(draftMin.proposals[0]?.status).toBe("draft_decision_created");
      expect(draftMin.proposals[0]?.draftDecisionId).toBeTruthy();
      expect(draftMin.proposals[1]?.status).toBe("uncited_proposal");
      expect(draftMin.proposals[1]?.draftDecisionId).toBeNull();

      // --- P5-05 (#51): Publish -> searchable under project RLS; Retract -> disappears immediately ---
      // Reviewer other than the signed-in user is rejected (400).
      const badReviewerRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${draftMin.id}/review`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: { action: "publish", reviewerId: "user-other" },
      });
      expect(badReviewerRes.statusCode).toBe(400);

      const publishRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${draftMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "publish", reviewerId: "user-dev" },
      });
      expect(publishRes.statusCode).toBe(200);
      expect((publishRes.json() as { minutes: MeetingMinutes }).minutes.status).toBe("published");

      // Double-publish of already-published minutes is rejected (409).
      const doublePublishRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${draftMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "publish", reviewerId: "user-dev" },
      });
      expect(doublePublishRes.statusCode).toBe(409);

      const searchPublished = (
        await app.inject({
          method: "GET",
          url: "/api/v1/projects/proj-alpha/documents/search?q=UNIQUE_MINUTES_PHRASE_ALPHA",
          headers: { authorization: `Bearer ${devToken}` },
        })
      ).json() as DocumentSearchResponse;
      expect(searchPublished.hits.length).toBeGreaterThanOrEqual(1);

      // Cross-project user cannot search published minutes (403).
      const crossSearch = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/documents/search?q=UNIQUE_MINUTES_PHRASE_ALPHA",
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(crossSearch.statusCode).toBe(403);

      // Retract minutes -> IMMEDIATELY disappears from search!
      const retractRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${draftMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "retract", reviewerId: "user-dev" },
      });
      expect(retractRes.statusCode).toBe(200);
      expect((retractRes.json() as { minutes: MeetingMinutes }).minutes.status).toBe("retracted");

      const searchAfterRetract = (
        await app.inject({
          method: "GET",
          url: "/api/v1/projects/proj-alpha/documents/search?q=UNIQUE_MINUTES_PHRASE_ALPHA",
          headers: { authorization: `Bearer ${devToken}` },
        })
      ).json() as DocumentSearchResponse;
      expect(searchAfterRetract.hits).toHaveLength(0);

      // Expired draft cannot be published (409), and a draft can be rejected (200).
      const expiredDraftRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/minutes`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          summary: "Expired draft summary",
          linkedDocumentLocators: [refDoc.sourceLocator],
          linkedSegmentIds: [segs1[0]?.id ?? ""],
          proposals: [],
          expiresAt: "2020-01-01T00:00:00.000Z",
        },
      });
      expect(expiredDraftRes.statusCode).toBe(201);
      const expiredMin = (expiredDraftRes.json() as { minutes: MeetingMinutes }).minutes;
      const pubExpired = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${expiredMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "publish", reviewerId: "user-dev" },
      });
      expect(pubExpired.statusCode).toBe(409);

      const rejectDraft = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${expiredMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "reject", reviewerId: "user-dev" },
      });
      expect(rejectDraft.statusCode).toBe(200);
      expect((rejectDraft.json() as { minutes: MeetingMinutes }).minutes.status).toBe("rejected");

      // Publish -> expire removes published minutes from search immediately.
      const expDraftRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/${mtg.id}/minutes`,
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          summary: "สรุปสำหรับทดสอบ expire UNIQUE_EXPIRE_PHRASE_BETA",
          linkedDocumentLocators: [refDoc.sourceLocator],
          linkedSegmentIds: [segs1[0]?.id ?? ""],
          proposals: [],
        },
      });
      const expMin = (expDraftRes.json() as { minutes: MeetingMinutes }).minutes;
      await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${expMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "publish", reviewerId: "user-dev" },
      });
      const expireRes = await app.inject({
        method: "POST",
        url: `/api/v1/projects/proj-alpha/meetings/minutes/${expMin.id}/review`,
        headers: { authorization: `Bearer ${devToken}` },
        payload: { action: "expire", reviewerId: "user-dev" },
      });
      expect(expireRes.statusCode).toBe(200);
      expect((expireRes.json() as { minutes: MeetingMinutes }).minutes.status).toBe("expired");
      const searchAfterExpire = (
        await app.inject({
          method: "GET",
          url: "/api/v1/projects/proj-alpha/documents/search?q=UNIQUE_EXPIRE_PHRASE_BETA",
          headers: { authorization: `Bearer ${devToken}` },
        })
      ).json() as DocumentSearchResponse;
      expect(searchAfterExpire.hits).toHaveLength(0);

      // --- P5-06a (#52): Manual import carries visible manual_import label in meeting history ---
      await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings",
        headers: { authorization: `Bearer ${hostToken}` },
        payload: {
          title: "Imported Customer Sync",
          purpose: "Archive manually uploaded meeting notes",
          audience: "Atlas Auth members",
          retentionDays: 90,
          stopControl: "Manual import (no live capture)",
          sourceKind: "manual_import",
          expectedParticipantIds: ["user-host"],
        },
      });
      const historyRes = await app.inject({
        method: "GET",
        url: "/api/v1/projects/proj-alpha/meetings",
        headers: { authorization: `Bearer ${devToken}` },
      });
      expect(historyRes.statusCode).toBe(200);
      const { history } = historyRes.json() as {
        history: Array<{
          sourceLabel: string;
          meeting: MeetingSession;
          transcriptSegments: TranscriptSegment[];
        }>;
      };
      expect(history.some((h) => h.sourceLabel === "manual_import")).toBe(true);
      expect(history.some((h) => h.sourceLabel === "live_capture")).toBe(true);
      const liveEntry = history.find((h) => h.meeting.id === mtg.id);
      expect(liveEntry?.transcriptSegments).toHaveLength(2);
      expect(
        liveEntry?.transcriptSegments.find((s) => s.segmentKey === "seg-1")?.revisionNumber,
      ).toBe(2);

      // --- P5-06b (#53): Silent unless explicitly mentioned; separates suggestions from confirmed facts ---
      // Outsider gets 403 even when botMentioned is false.
      const outsiderSuggest = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings/suggest",
        headers: { authorization: `Bearer ${otherToken}` },
        payload: { message: "Outsider probe", botMentioned: false },
      });
      expect(outsiderSuggest.statusCode).toBe(403);
      const silentRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings/suggest",
        headers: { authorization: `Bearer ${devToken}` },
        payload: { message: "Normal team chat without bot mention", botMentioned: false },
      });
      expect(silentRes.statusCode).toBe(200);
      expect(silentRes.json()).toEqual({ silent: true });

      // Seed a confirmed decision so confirmedFacts separation is verified against suggestions.
      const confirmedDraft = await createDecisionDraft(db, "user-host", "proj-alpha", {
        decisionKey: "webhook-signing",
        title: "Use HMAC-SHA256 webhooks",
        decision: "Require HMAC-SHA256 signatures on all webhooks",
        rationale: "Prevents forged webhook payloads",
        alternatives: ["Shared static token"],
        sourceLocators: [refDoc.sourceLocator],
      });
      await confirmDecisionDraft(db, "user-host", "proj-alpha", confirmedDraft.id, {
        reviewerId: "user-host",
        effectiveAt: "2026-10-01T00:00:00.000Z",
      });

      const mentionRes = await app.inject({
        method: "POST",
        url: "/api/v1/projects/proj-alpha/meetings/suggest",
        headers: { authorization: `Bearer ${devToken}` },
        payload: { message: "Should we add a dead-letter queue?", botMentioned: true },
      });
      expect(mentionRes.statusCode).toBe(200);
      const mentionBody = mentionRes.json() as {
        silent: boolean;
        suggestions: Array<{ kind: string; label: string }>;
        confirmedFacts: Array<{ kind: string; citationId: string }>;
      };
      expect(mentionBody.silent).toBe(false);
      expect(mentionBody.confirmedFacts.length).toBeGreaterThanOrEqual(1);
      expect(mentionBody.confirmedFacts[0]?.kind).toBe("confirmed_fact");
      expect(mentionBody.confirmedFacts[0]?.citationId).toContain("decision:webhook-signing:r1");
      expect(mentionBody.suggestions[0]?.kind).toBe("suggestion");
      expect(mentionBody.suggestions[0]?.label).toContain("unconfirmed");
    } finally {
      await app.close();
      await db.close();
    }
  });
});
