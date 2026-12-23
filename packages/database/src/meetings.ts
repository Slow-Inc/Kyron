import { randomUUID } from "node:crypto";
import {
  type CorrectTranscriptSegmentRequest,
  type CreateMeetingSessionRequest,
  type DraftMeetingMinutesRequest,
  type FinalizeMeetingTracksRequest,
  type IngestTranscriptSegment,
  type MeetingMinutes,
  MeetingMinutesSchema,
  type MeetingSession,
  MeetingSessionSchema,
  type MeetingTrack,
  MeetingTrackSchema,
  type RecordMeetingConsentRequest,
  type ReviewMeetingMinutesRequest,
  type TranscriptSegment,
  TranscriptSegmentSchema,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import { createDecisionDraftInTx, getConfirmedDecisionsAsOf } from "./decisions.ts";
import { revokeDocumentRevisionInTx, uploadDocumentRevisionInTx } from "./documents.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { assertActiveProjectMember, requireProjectEditor } from "./project-helpers.ts";

interface MeetingRow {
  id: string;
  workspace_id: string;
  project_id: string;
  host_user_id: string;
  title: string;
  purpose: string;
  audience: string;
  retention_days: number;
  stop_control: string;
  source_kind: string;
  expected_participant_ids: string[];
  consent_round: number;
  capture_state: string;
  block_reason: string | null;
  created_at: Date | string;
}

interface TrackRow {
  id: string;
  meeting_id: string;
  speaker_user_id: string;
  consent_round: number;
  start_offset_ms: number;
  end_offset_ms: number;
  gap_before_ms: number;
  status: string;
}

interface SegmentRow {
  id: string;
  meeting_id: string;
  segment_key: string;
  revision_number: number;
  language: string;
  speaker_user_id: string | null;
  speaker_uncertain: boolean;
  start_offset_ms: number;
  end_offset_ms: number;
  text: string;
  created_at: Date | string;
}

interface MinutesRow {
  id: string;
  meeting_id: string;
  project_id: string;
  revision_number: number;
  summary: string;
  proposals: unknown;
  linked_document_locators: string[];
  linked_segment_ids: string[];
  linked_decision_ids: string[];
  status: string;
  reviewer_id: string | null;
  published_document_revision_id: string | null;
  expires_at: Date | string | null;
  created_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

async function getConsentedUsersForRound(
  tx: SqlExecutor,
  projectId: string,
  meetingId: string,
  consentRound: number,
): Promise<string[]> {
  const res = await tx.query<{ actor_user_id: string }>(
    `SELECT DISTINCT actor_user_id
     FROM meeting_consent_events
     WHERE project_id = $1 AND meeting_id = $2 AND consent_round = $3 AND event_type = 'grant'`,
    [projectId, meetingId, consentRound],
  );
  return res.rows.map((r) => r.actor_user_id);
}

function mapMeeting(row: MeetingRow, consentedUserIds: readonly string[]): MeetingSession {
  return MeetingSessionSchema.parse({
    id: row.id,
    projectId: row.project_id,
    hostUserId: row.host_user_id,
    title: row.title,
    purpose: row.purpose,
    audience: row.audience,
    retentionDays: row.retention_days,
    stopControl: row.stop_control,
    sourceKind: row.source_kind,
    expectedParticipantIds: Array.isArray(row.expected_participant_ids)
      ? row.expected_participant_ids
      : [],
    consentRound: row.consent_round,
    captureState: row.capture_state,
    blockReason: row.block_reason,
    consentedUserIds: [...consentedUserIds],
    createdAt: toIso(row.created_at),
  });
}

function mapTrack(row: TrackRow): MeetingTrack {
  return MeetingTrackSchema.parse({
    id: row.id,
    meetingId: row.meeting_id,
    speakerUserId: row.speaker_user_id,
    consentRound: row.consent_round,
    startOffsetMs: row.start_offset_ms,
    endOffsetMs: row.end_offset_ms,
    gapBeforeMs: row.gap_before_ms,
    status: row.status,
  });
}

function mapSegment(row: SegmentRow): TranscriptSegment {
  return TranscriptSegmentSchema.parse({
    id: row.id,
    meetingId: row.meeting_id,
    segmentKey: row.segment_key,
    revisionNumber: row.revision_number,
    language: row.language,
    speakerUserId: row.speaker_user_id,
    speakerUncertain: row.speaker_uncertain,
    startOffsetMs: row.start_offset_ms,
    endOffsetMs: row.end_offset_ms,
    text: row.text,
    createdAt: toIso(row.created_at),
  });
}

function mapMinutes(row: MinutesRow): MeetingMinutes {
  return MeetingMinutesSchema.parse({
    id: row.id,
    meetingId: row.meeting_id,
    projectId: row.project_id,
    revisionNumber: row.revision_number,
    summary: row.summary,
    proposals: Array.isArray(row.proposals) ? row.proposals : [],
    linkedDocumentLocators: Array.isArray(row.linked_document_locators)
      ? row.linked_document_locators
      : [],
    linkedSegmentIds: Array.isArray(row.linked_segment_ids) ? row.linked_segment_ids : [],
    linkedDecisionIds: Array.isArray(row.linked_decision_ids) ? row.linked_decision_ids : [],
    status: row.status,
    reviewerId: row.reviewer_id,
    publishedDocumentRevisionId: row.published_document_revision_id,
    expiresAt: row.expires_at === null ? null : toIso(row.expires_at),
    createdAt: toIso(row.created_at),
  });
}

// P5-01 (#47): Create meeting session disclosing purpose, audience, retention & stop control before consent.
export async function createMeetingSession(
  db: SqlExecutor,
  hostUserId: string,
  projectId: string,
  input: CreateMeetingSessionRequest,
): Promise<MeetingSession> {
  const participants = Array.from(new Set(input.expectedParticipantIds.map((id) => id.trim())));
  if (participants.length === 0) {
    throw new ValidationError("At least one expected participant is required");
  }

  return withUserContext(db, hostUserId, async (tx) => {
    await requireProjectEditor(tx, projectId);
    const projRes = await tx.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM projects WHERE id = $1`,
      [projectId],
    );
    const project = projRes.rows[0];
    if (!project) throw new AccessDeniedError("Project not found or not accessible");

    for (const pid of participants) {
      const memRes = await tx.query<{ user_id: string; role: string }>(
        `SELECT user_id, role FROM project_memberships
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [projectId, pid],
      );
      const mem = memRes.rows[0];
      if (!mem) {
        throw new ValidationError(`Participant is not an active member of this project: ${pid}`);
      }
      if (mem.role === "viewer") {
        throw new ValidationError(
          `Viewer role cannot be an active meeting consent participant: ${pid}`,
        );
      }
    }

    const meetingId = `mtg-${randomUUID()}`;
    const initialState = input.sourceKind === "manual_import" ? "finalized" : "awaiting_consent";
    const inserted = await tx.query<MeetingRow>(
      `INSERT INTO meetings
         (id, workspace_id, project_id, host_user_id, title, purpose, audience, retention_days,
          stop_control, source_kind, expected_participant_ids, consent_round, capture_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12)
       RETURNING id, workspace_id, project_id, host_user_id, title, purpose, audience,
                 retention_days, stop_control, source_kind, expected_participant_ids,
                 consent_round, capture_state, block_reason, created_at`,
      [
        meetingId,
        project.workspace_id,
        projectId,
        hostUserId,
        input.title.trim(),
        input.purpose.trim(),
        input.audience.trim(),
        input.retentionDays,
        input.stopControl.trim(),
        input.sourceKind,
        participants,
        initialState,
      ],
    );
    const row = inserted.rows[0];
    if (!row) throw new AccessDeniedError("Unable to create meeting session");
    return mapMeeting(row, []);
  });
}

// P5-01 (#47): Consent state machine — refusal, join, withdrawal, or reconnect blocks capture pending revalidation.
export async function recordMeetingConsentEvent(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  meetingId: string,
  input: RecordMeetingConsentRequest,
): Promise<MeetingSession> {
  return withUserContext(db, actorUserId, async (tx) => {
    const mtgRes = await tx.query<MeetingRow>(
      `SELECT id, workspace_id, project_id, host_user_id, title, purpose, audience,
              retention_days, stop_control, source_kind, expected_participant_ids,
              consent_round, capture_state, block_reason, created_at
       FROM meetings
       WHERE id = $1 AND project_id = $2
       FOR UPDATE`,
      [meetingId, projectId],
    );
    const mtg = mtgRes.rows[0];
    if (!mtg) throw new AccessDeniedError("Meeting not found or not accessible");
    if (mtg.capture_state === "finalized" || mtg.capture_state === "aborted") {
      throw new ConflictError(`Meeting is already ${mtg.capture_state}`);
    }

    if (input.eventType === "member_joined" && !input.targetUserId) {
      throw new ValidationError("targetUserId is required for member_joined consent events");
    }

    const eventActor =
      input.eventType === "member_joined" && input.targetUserId ? input.targetUserId : actorUserId;

    if (input.eventType === "member_joined") {
      await requireProjectEditor(tx, projectId);
      const targetMem = await tx.query<{ role: string }>(
        `SELECT role FROM project_memberships
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [projectId, eventActor],
      );
      const targetRow = targetMem.rows[0];
      if (!targetRow) {
        throw new ValidationError(
          `Participant is not an active member of this project: ${eventActor}`,
        );
      }
      if (targetRow.role === "viewer") {
        throw new ValidationError(
          `Viewer role cannot be added as a meeting consent participant: ${eventActor}`,
        );
      }
    } else if (!mtg.expected_participant_ids.includes(actorUserId)) {
      throw new AccessDeniedError("Only expected meeting participants can record consent events");
    }

    await tx.query(
      `INSERT INTO meeting_consent_events
         (id, workspace_id, project_id, meeting_id, consent_round, actor_user_id, event_type, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        `mce-${randomUUID()}`,
        mtg.workspace_id,
        projectId,
        meetingId,
        mtg.consent_round,
        eventActor,
        input.eventType,
        input.reason?.trim() || null,
      ],
    );

    const nextParticipants = [...mtg.expected_participant_ids];
    let nextRound = mtg.consent_round;
    let nextState = mtg.capture_state;
    let nextBlockReason = mtg.block_reason;

    if (
      input.eventType === "refuse" ||
      input.eventType === "withdraw" ||
      input.eventType === "member_joined" ||
      input.eventType === "reconnected"
    ) {
      if (input.eventType === "member_joined" && !nextParticipants.includes(eventActor)) {
        nextParticipants.push(eventActor);
      }
      // Block capture immediately and advance round so fresh unanimous revalidation is required.
      nextRound = mtg.consent_round + 1;
      nextState = "blocked_revalidation";
      nextBlockReason = `Capture blocked (${input.eventType}); unanimous revalidation required for round ${nextRound}`;
    } else {
      // 'grant' event: check if ALL expected participants have granted consent in the current round.
      if (!nextParticipants.includes(actorUserId)) {
        throw new AccessDeniedError("Only expected meeting participants can grant consent");
      }
      const consented = await getConsentedUsersForRound(
        tx,
        projectId,
        meetingId,
        mtg.consent_round,
      );
      const consentedSet = new Set(consented);
      const unanimous = nextParticipants.every((pid) => consentedSet.has(pid));
      if (unanimous) {
        nextState = "capturing";
        nextBlockReason = null;
      } else {
        nextState = "awaiting_consent";
      }
    }

    const updated = await tx.query<MeetingRow>(
      `UPDATE meetings
       SET expected_participant_ids = $3,
           consent_round = $4,
           capture_state = $5,
           block_reason = $6,
           updated_at = now()
       WHERE id = $1 AND project_id = $2
       RETURNING id, workspace_id, project_id, host_user_id, title, purpose, audience,
                 retention_days, stop_control, source_kind, expected_participant_ids,
                 consent_round, capture_state, block_reason, created_at`,
      [meetingId, projectId, nextParticipants, nextRound, nextState, nextBlockReason],
    );
    const row = updated.rows[0];
    if (!row) throw new AccessDeniedError("Unable to update meeting consent state");
    const consentedNow = await getConsentedUsersForRound(
      tx,
      projectId,
      meetingId,
      row.consent_round,
    );
    return mapMeeting(row, consentedNow);
  });
}

// P5-02 (#48): Finalize private tracks — rejects if capture is not unanimously consented or speaker lacks consent.
export async function finalizePrivateMeetingTracks(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  meetingId: string,
  input: FinalizeMeetingTracksRequest,
): Promise<{ meeting: MeetingSession; tracks: MeetingTrack[] }> {
  return withUserContext(db, actorUserId, async (tx) => {
    await requireProjectEditor(tx, projectId);
    const mtgRes = await tx.query<MeetingRow>(
      `SELECT id, workspace_id, project_id, host_user_id, title, purpose, audience,
              retention_days, stop_control, source_kind, expected_participant_ids,
              consent_round, capture_state, block_reason, created_at
       FROM meetings
       WHERE id = $1 AND project_id = $2
       FOR UPDATE`,
      [meetingId, projectId],
    );
    const mtg = mtgRes.rows[0];
    if (!mtg) throw new AccessDeniedError("Meeting not found or not accessible");
    if (mtg.capture_state !== "capturing") {
      throw new ConflictError(
        `Cannot finalize tracks unless unanimous consent is active (current state: ${mtg.capture_state})`,
      );
    }

    const consented = await getConsentedUsersForRound(tx, projectId, meetingId, mtg.consent_round);
    const consentedSet = new Set(consented);

    const savedTracks: MeetingTrack[] = [];
    for (const track of input.tracks) {
      if (track.endOffsetMs <= track.startOffsetMs) {
        throw new ValidationError("Track endOffsetMs must be greater than startOffsetMs");
      }
      if (!consentedSet.has(track.speakerUserId)) {
        throw new AccessDeniedError(
          `Unapproved speaker buffer rejected (no consent in round ${mtg.consent_round}): ${track.speakerUserId}`,
        );
      }
      const inserted = await tx.query<TrackRow>(
        `INSERT INTO meeting_tracks
           (id, workspace_id, project_id, meeting_id, speaker_user_id, consent_round,
            start_offset_ms, end_offset_ms, gap_before_ms, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'finalized')
         RETURNING id, meeting_id, speaker_user_id, consent_round, start_offset_ms, end_offset_ms, gap_before_ms, status`,
        [
          `mtrk-${randomUUID()}`,
          mtg.workspace_id,
          projectId,
          meetingId,
          track.speakerUserId,
          mtg.consent_round,
          track.startOffsetMs,
          track.endOffsetMs,
          track.gapBeforeMs,
        ],
      );
      const row = inserted.rows[0];
      if (row) savedTracks.push(mapTrack(row));
    }

    const updated = await tx.query<MeetingRow>(
      `UPDATE meetings
       SET capture_state = 'finalized', updated_at = now()
       WHERE id = $1 AND project_id = $2 AND capture_state = 'capturing' AND consent_round = $3
       RETURNING id, workspace_id, project_id, host_user_id, title, purpose, audience,
                 retention_days, stop_control, source_kind, expected_participant_ids,
                 consent_round, capture_state, block_reason, created_at`,
      [meetingId, projectId, mtg.consent_round],
    );
    const updatedRow = updated.rows[0];
    if (!updatedRow) {
      throw new ConflictError("Meeting consent state changed concurrently before finalization");
    }
    return { meeting: mapMeeting(updatedRow, consented), tracks: savedTracks };
  });
}

// P5-03 (#49): Bilingual transcript ingestion (idempotent retry without duplicate text) & revisioned correction.
export async function ingestBilingualTranscriptSegments(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  meetingId: string,
  segments: readonly IngestTranscriptSegment[],
): Promise<TranscriptSegment[]> {
  return withUserContext(db, actorUserId, async (tx) => {
    await requireProjectEditor(tx, projectId);
    const mtgRes = await tx.query<{
      workspace_id: string;
      capture_state: string;
      source_kind: string;
      expected_participant_ids: string[];
    }>(
      `SELECT workspace_id, capture_state, source_kind, expected_participant_ids
       FROM meetings
       WHERE id = $1 AND project_id = $2
       FOR UPDATE`,
      [meetingId, projectId],
    );
    const mtg = mtgRes.rows[0];
    if (!mtg) throw new AccessDeniedError("Meeting not found or not accessible");

    if (
      mtg.source_kind !== "manual_import" &&
      mtg.capture_state !== "capturing" &&
      mtg.capture_state !== "finalized"
    ) {
      throw new ConflictError(
        `Transcript ingestion blocked while meeting capture_state is '${mtg.capture_state}'`,
      );
    }

    const results: TranscriptSegment[] = [];
    for (const seg of segments) {
      if (seg.endOffsetMs <= seg.startOffsetMs) {
        throw new ValidationError("Segment endOffsetMs must be greater than startOffsetMs");
      }
      if (seg.speakerUserId && !mtg.expected_participant_ids.includes(seg.speakerUserId)) {
        throw new ValidationError(
          `Speaker is not an expected participant of this meeting: ${seg.speakerUserId}`,
        );
      }
      const scopedIdemKey = `${projectId}:${meetingId}:${seg.idempotencyKey}`;
      const existing = await tx.query<SegmentRow>(
        `SELECT id, meeting_id, segment_key, revision_number, language, speaker_user_id,
                speaker_uncertain, start_offset_ms, end_offset_ms, text, created_at
         FROM meeting_transcript_segments
         WHERE idempotency_key = $1 AND meeting_id = $2 AND project_id = $3`,
        [scopedIdemKey, meetingId, projectId],
      );
      if (existing.rows[0]) {
        results.push(mapSegment(existing.rows[0]));
        continue;
      }

      try {
        const inserted = await tx.query<SegmentRow>(
          `INSERT INTO meeting_transcript_segments
             (id, workspace_id, project_id, meeting_id, segment_key, revision_number, language,
              speaker_user_id, speaker_uncertain, start_offset_ms, end_offset_ms, text, idempotency_key, created_by)
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING id, meeting_id, segment_key, revision_number, language, speaker_user_id,
                     speaker_uncertain, start_offset_ms, end_offset_ms, text, created_at`,
          [
            `mseg-${randomUUID()}`,
            mtg.workspace_id,
            projectId,
            meetingId,
            seg.segmentKey,
            seg.language,
            seg.speakerUserId ?? null,
            seg.speakerUncertain,
            seg.startOffsetMs,
            seg.endOffsetMs,
            seg.text,
            scopedIdemKey,
            actorUserId,
          ],
        );
        if (inserted.rows[0]) results.push(mapSegment(inserted.rows[0]));
      } catch (error: unknown) {
        const pgCode = (error as { code?: string } | null)?.code;
        if (pgCode === "23505") {
          throw new ConflictError("Duplicate transcript segment or idempotency key");
        }
        throw error;
      }
    }
    return results;
  });
}

export async function correctTranscriptSegment(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  meetingId: string,
  input: CorrectTranscriptSegmentRequest,
): Promise<TranscriptSegment> {
  return withUserContext(db, actorUserId, async (tx) => {
    await requireProjectEditor(tx, projectId);
    const latestRes = await tx.query<SegmentRow & { workspace_id: string }>(
      `SELECT id, workspace_id, meeting_id, segment_key, revision_number, language, speaker_user_id,
              speaker_uncertain, start_offset_ms, end_offset_ms, text, created_at
       FROM meeting_transcript_segments
       WHERE project_id = $1 AND meeting_id = $2 AND segment_key = $3
       ORDER BY revision_number DESC
       LIMIT 1`,
      [projectId, meetingId, input.segmentKey],
    );
    const prev = latestRes.rows[0];
    if (!prev) throw new AccessDeniedError("Transcript segment not found");

    if (input.speakerUserId) {
      const mtgRes = await tx.query<{ expected_participant_ids: string[] }>(
        `SELECT expected_participant_ids FROM meetings WHERE id = $1 AND project_id = $2`,
        [meetingId, projectId],
      );
      const mtg = mtgRes.rows[0];
      if (!mtg) throw new AccessDeniedError("Meeting not found or not accessible");
      if (!mtg.expected_participant_ids.includes(input.speakerUserId)) {
        throw new ValidationError(
          `Speaker is not an expected participant of this meeting: ${input.speakerUserId}`,
        );
      }
    }

    const nextRev = prev.revision_number + 1;
    try {
      const inserted = await tx.query<SegmentRow>(
        `INSERT INTO meeting_transcript_segments
           (id, workspace_id, project_id, meeting_id, segment_key, revision_number, language,
            speaker_user_id, speaker_uncertain, start_offset_ms, end_offset_ms, text, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id, meeting_id, segment_key, revision_number, language, speaker_user_id,
                   speaker_uncertain, start_offset_ms, end_offset_ms, text, created_at`,
        [
          `mseg-${randomUUID()}`,
          prev.workspace_id,
          projectId,
          meetingId,
          prev.segment_key,
          nextRev,
          input.language ?? prev.language,
          input.speakerUserId !== undefined ? input.speakerUserId : prev.speaker_user_id,
          input.speakerUncertain !== undefined ? input.speakerUncertain : prev.speaker_uncertain,
          prev.start_offset_ms,
          prev.end_offset_ms,
          input.text,
          `corr:${meetingId}:${prev.segment_key}:r${nextRev}:${randomUUID()}`,
          actorUserId,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new AccessDeniedError("Unable to store transcript correction");
      return mapSegment(row);
    } catch (error: unknown) {
      const pgCode = (error as { code?: string } | null)?.code;
      if (pgCode === "23505") {
        throw new ConflictError("Concurrent transcript correction revision conflict");
      }
      throw error;
    }
  });
}

// P5-04 (#50): Draft sourced minutes linking authorized attachments & transcript segments; uncited proposals stay unconfirmed.
export async function draftMeetingMinutes(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  meetingId: string,
  input: DraftMeetingMinutesRequest,
): Promise<MeetingMinutes> {
  return withUserContext(db, actorUserId, async (tx) => {
    await requireProjectEditor(tx, projectId);
    const mtgRes = await tx.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM meetings WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [meetingId, projectId],
    );
    const mtg = mtgRes.rows[0];
    if (!mtg) throw new AccessDeniedError("Meeting not found or not accessible");

    // Verify every linked document locator belongs to an active revision in THIS project.
    for (const loc of input.linkedDocumentLocators) {
      const docRes = await tx.query<{ id: string }>(
        `SELECT id FROM document_revisions
         WHERE project_id = $1 AND source_locator = $2 AND status = 'active'`,
        [projectId, loc],
      );
      if (docRes.rows.length === 0) {
        throw new ValidationError(`Unauthorized or missing document locator: ${loc}`);
      }
    }

    // Verify every linked transcript segment belongs to THIS meeting.
    for (const segId of input.linkedSegmentIds) {
      const segRes = await tx.query<{ id: string }>(
        `SELECT id FROM meeting_transcript_segments
         WHERE project_id = $1 AND meeting_id = $2 AND id = $3`,
        [projectId, meetingId, segId],
      );
      if (segRes.rows.length === 0) {
        throw new ValidationError(`Transcript segment not found in meeting: ${segId}`);
      }
    }

    const revRes = await tx.query<{ max_rev: number | null }>(
      `SELECT max(revision_number) AS max_rev FROM meeting_minutes WHERE meeting_id = $1`,
      [meetingId],
    );
    const nextRev = (revRes.rows[0]?.max_rev ?? 0) + 1;

    // Create draft decisions ONLY for proposals that carry authorized project sources; uncited proposals stay uncited & unconfirmed.
    const evaluatedProposals: Array<{
      decisionKey: string;
      title: string;
      proposal: string;
      rationale: string;
      sourceLocators: string[];
      status: "draft_decision_created" | "uncited_proposal";
      draftDecisionId: string | null;
    }> = [];
    const linkedDecisionIds: string[] = [];

    for (const prop of input.proposals) {
      const sources = Array.from(new Set(prop.sourceLocators.map((s) => s.trim()).filter(Boolean)));
      if (sources.length === 0) {
        evaluatedProposals.push({
          ...prop,
          sourceLocators: [],
          status: "uncited_proposal",
          draftDecisionId: null,
        });
        continue;
      }
      for (const loc of sources) {
        const docRes = await tx.query<{ id: string }>(
          `SELECT id FROM document_revisions
           WHERE project_id = $1 AND source_locator = $2 AND status = 'active'`,
          [projectId, loc],
        );
        if (docRes.rows.length === 0) {
          throw new ValidationError(`Unauthorized or missing proposal source locator: ${loc}`);
        }
      }
      const draft = await createDecisionDraftInTx(tx, actorUserId, projectId, {
        decisionKey: prop.decisionKey,
        title: prop.title,
        decision: prop.proposal,
        rationale: prop.rationale,
        alternatives: [],
        sourceLocators: sources,
      });
      linkedDecisionIds.push(draft.id);
      evaluatedProposals.push({
        ...prop,
        sourceLocators: sources,
        status: "draft_decision_created",
        draftDecisionId: draft.id,
      });
    }

    try {
      const inserted = await tx.query<MinutesRow>(
        `INSERT INTO meeting_minutes
           (id, workspace_id, project_id, meeting_id, revision_number, summary, proposals,
            linked_document_locators, linked_segment_ids, linked_decision_ids, status, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, 'draft', $11::timestamptz, $12)
         RETURNING id, meeting_id, project_id, revision_number, summary, proposals,
                   linked_document_locators, linked_segment_ids, linked_decision_ids, status,
                   reviewer_id, published_document_revision_id, expires_at, created_at`,
        [
          `mmin-${randomUUID()}`,
          mtg.workspace_id,
          projectId,
          meetingId,
          nextRev,
          input.summary,
          JSON.stringify(evaluatedProposals),
          input.linkedDocumentLocators,
          input.linkedSegmentIds,
          linkedDecisionIds,
          input.expiresAt ?? null,
          actorUserId,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new AccessDeniedError("Unable to store draft meeting minutes");
      return mapMinutes(row);
    } catch (error: unknown) {
      const pgCode = (error as { code?: string } | null)?.code;
      if (pgCode === "23505") {
        throw new ConflictError("Concurrent meeting minutes revision conflict");
      }
      throw error;
    }
  });
}

// P5-05 (#51): Publish (index into project search) or reject/retract/expire (remove from retrieval immediately).
export async function reviewMeetingMinutes(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  minutesId: string,
  input: ReviewMeetingMinutesRequest,
): Promise<MeetingMinutes> {
  return withUserContext(db, actorUserId, async (tx) => {
    await requireProjectEditor(tx, projectId);
    const res = await tx.query<MinutesRow & { meeting_title: string }>(
      `SELECT m.id, m.meeting_id, m.project_id, m.revision_number, m.summary, m.proposals,
              m.linked_document_locators, m.linked_segment_ids, m.linked_decision_ids, m.status,
              m.reviewer_id, m.published_document_revision_id, m.expires_at, m.created_at,
              g.title AS meeting_title
       FROM meeting_minutes m
       JOIN meetings g ON g.id = m.meeting_id AND g.project_id = m.project_id
       WHERE m.id = $1 AND m.project_id = $2
       FOR UPDATE OF m`,
      [minutesId, projectId],
    );
    const existing = res.rows[0];
    if (!existing) throw new AccessDeniedError("Meeting minutes not found or not accessible");

    await assertActiveProjectMember(tx, projectId, input.reviewerId, "Reviewer");

    if (input.action === "publish") {
      if (existing.status !== "draft") {
        throw new ConflictError(
          `Only draft minutes can be published (current: ${existing.status})`,
        );
      }
      if (existing.expires_at && new Date(existing.expires_at).getTime() <= Date.now()) {
        throw new ConflictError("Cannot publish expired meeting minutes");
      }
      // Publish into versioned documents + passage index atomically in the same transaction.
      const docRev = await uploadDocumentRevisionInTx(tx, actorUserId, projectId, {
        title: `Minutes: ${existing.meeting_title}`,
        filename: `minutes-${existing.meeting_id}-r${existing.revision_number}.md`,
        mimeType: "text/markdown",
        content: `# ${existing.meeting_title} (Minutes r${existing.revision_number})\n\n${existing.summary}`,
      });

      const updated = await tx.query<MinutesRow>(
        `UPDATE meeting_minutes
         SET status = 'published',
             reviewer_id = $3,
             published_document_revision_id = $4,
             updated_at = now()
         WHERE id = $1 AND project_id = $2 AND status = 'draft'
         RETURNING id, meeting_id, project_id, revision_number, summary, proposals,
                   linked_document_locators, linked_segment_ids, linked_decision_ids, status,
                   reviewer_id, published_document_revision_id, expires_at, created_at`,
        [minutesId, projectId, input.reviewerId, docRev.id],
      );
      const row = updated.rows[0];
      if (!row) throw new ConflictError("Meeting minutes were concurrently published or modified");
      return mapMinutes(row);
    }

    // Enforce legal state transitions before revoking any published revision.
    if (input.action === "reject" && existing.status !== "draft") {
      throw new ConflictError(`Only draft minutes can be rejected (current: ${existing.status})`);
    }
    if (input.action === "retract" && existing.status !== "published") {
      throw new ConflictError(
        `Only published minutes can be retracted (current: ${existing.status})`,
      );
    }
    if (
      input.action === "expire" &&
      existing.status !== "draft" &&
      existing.status !== "published"
    ) {
      throw new ConflictError(
        `Only draft or published minutes can be expired (current: ${existing.status})`,
      );
    }

    // reject / retract / expire -> revoke published document revision atomically so it disappears from retrieval!
    if (existing.published_document_revision_id) {
      await revokeDocumentRevisionInTx(tx, projectId, existing.published_document_revision_id);
    }
    const nextStatus =
      input.action === "reject" ? "rejected" : input.action === "expire" ? "expired" : "retracted";

    const updated = await tx.query<MinutesRow>(
      `UPDATE meeting_minutes
       SET status = $3,
           reviewer_id = $4,
           updated_at = now()
       WHERE id = $1 AND project_id = $2
       RETURNING id, meeting_id, project_id, revision_number, summary, proposals,
                 linked_document_locators, linked_segment_ids, linked_decision_ids, status,
                 reviewer_id, published_document_revision_id, expires_at, created_at`,
      [minutesId, projectId, nextStatus, input.reviewerId],
    );
    const row = updated.rows[0];
    if (!row) throw new AccessDeniedError("Unable to update meeting minutes status");
    return mapMinutes(row);
  });
}

// P5-06a (#52): Meeting history showing recording status, review, linked evidence & manual_import label.
export async function listProjectMeetingHistory(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<
  Array<{
    meeting: MeetingSession;
    sourceLabel: "manual_import" | "live_capture";
    tracks: MeetingTrack[];
    transcriptSegments: TranscriptSegment[];
    minutes: MeetingMinutes[];
  }>
> {
  return withUserContext(db, userId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const mtgs = await tx.query<MeetingRow>(
      `SELECT id, workspace_id, project_id, host_user_id, title, purpose, audience,
              retention_days, stop_control, source_kind, expected_participant_ids,
              consent_round, capture_state, block_reason, created_at
       FROM meetings
       WHERE project_id = $1
       ORDER BY created_at DESC, id ASC`,
      [projectId],
    );

    const out = [];
    for (const row of mtgs.rows) {
      const [consented, tracksRes, segsRes, minsRes] = await Promise.all([
        getConsentedUsersForRound(tx, projectId, row.id, row.consent_round),
        tx.query<TrackRow>(
          `SELECT id, meeting_id, speaker_user_id, consent_round, start_offset_ms, end_offset_ms, gap_before_ms, status
           FROM meeting_tracks WHERE meeting_id = $1 ORDER BY start_offset_ms ASC`,
          [row.id],
        ),
        tx.query<SegmentRow>(
          `SELECT id, meeting_id, segment_key, revision_number, language, speaker_user_id,
                  speaker_uncertain, start_offset_ms, end_offset_ms, text, created_at
           FROM (
             SELECT DISTINCT ON (segment_key)
                    id, meeting_id, segment_key, revision_number, language, speaker_user_id,
                    speaker_uncertain, start_offset_ms, end_offset_ms, text, created_at
             FROM meeting_transcript_segments
             WHERE meeting_id = $1
             ORDER BY segment_key, revision_number DESC
           ) latest
           ORDER BY start_offset_ms ASC, segment_key ASC`,
          [row.id],
        ),
        tx.query<MinutesRow>(
          `SELECT id, meeting_id, project_id, revision_number, summary, proposals,
                  linked_document_locators, linked_segment_ids, linked_decision_ids, status,
                  reviewer_id, published_document_revision_id, expires_at, created_at
           FROM meeting_minutes
           WHERE meeting_id = $1
           ORDER BY revision_number ASC`,
          [row.id],
        ),
      ]);

      const meeting = mapMeeting(row, consented);
      out.push({
        meeting,
        sourceLabel: meeting.sourceKind,
        tracks: tracksRes.rows.map(mapTrack),
        transcriptSegments: segsRes.rows.map(mapSegment),
        minutes: minsRes.rows.map(mapMinutes),
      });
    }
    return out;
  });
}

// P5-06b (#53): Mention-only meeting suggestions separating labeled ideas from confirmed facts (silent otherwise).
export async function handleMeetingSuggestionRequest(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  input: { message: string; botMentioned: boolean },
): Promise<
  | { silent: true }
  | {
      silent: false;
      confirmedFacts: Array<{
        kind: "confirmed_fact";
        citationId: string;
        summary: string;
        source: string;
      }>;
      suggestions: Array<{ kind: "suggestion"; label: string; idea: string }>;
    }
> {
  await withUserContext(db, actorUserId, async (tx) => {
    const projectRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projectRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }
  });

  if (!input.botMentioned) {
    return { silent: true };
  }

  const timeline = await getConfirmedDecisionsAsOf(db, actorUserId, projectId);
  const confirmedFacts = timeline.applicable.map((dec) => ({
    kind: "confirmed_fact" as const,
    citationId: `decision:${dec.decisionKey}:r${dec.revisionNumber}`,
    summary: `${dec.title}: ${dec.decision} (${dec.rationale})`,
    source: dec.sourceLocators[0] ?? `kyron://projects/${projectId}/decisions/${dec.id}`,
  }));

  const suggestions = [
    {
      kind: "suggestion" as const,
      label: "PROPOSAL (unconfirmed idea)",
      idea: `Consider reviewing trade-offs against existing confirmed decisions before adopting changes for: "${input.message.trim()}"`,
    },
  ];

  return { silent: false, confirmedFacts, suggestions };
}
