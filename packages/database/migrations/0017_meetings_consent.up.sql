-- P5-01 (#47) & P5-02 (#48): Meeting sessions, consent transition audit log, and private speaker tracks under RLS.

CREATE TABLE meetings (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  host_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title text NOT NULL,
  purpose text NOT NULL,
  audience text NOT NULL,
  retention_days integer NOT NULL CHECK (retention_days >= 1 AND retention_days <= 365),
  stop_control text NOT NULL,
  source_kind text NOT NULL DEFAULT 'live_capture' CHECK (source_kind IN ('live_capture', 'manual_import')),
  expected_participant_ids text[] NOT NULL,
  consent_round integer NOT NULL DEFAULT 1 CHECK (consent_round >= 1),
  capture_state text NOT NULL DEFAULT 'awaiting_consent'
    CHECK (capture_state IN ('awaiting_consent', 'capturing', 'blocked_revalidation', 'finalized', 'aborted')),
  block_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meetings_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

-- Separate append-only consent transition log (per G5 implementation decision).
CREATE TABLE meeting_consent_events (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  meeting_id text NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  consent_round integer NOT NULL CHECK (consent_round >= 1),
  actor_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('grant', 'refuse', 'withdraw', 'member_joined', 'reconnected')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_consent_events_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

-- Private speaker tracks stored separately from consent events; never store unapproved audio buffers.
CREATE TABLE meeting_tracks (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  meeting_id text NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  speaker_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  consent_round integer NOT NULL CHECK (consent_round >= 1),
  start_offset_ms integer NOT NULL CHECK (start_offset_ms >= 0),
  end_offset_ms integer NOT NULL CHECK (end_offset_ms > start_offset_ms),
  gap_before_ms integer NOT NULL DEFAULT 0 CHECK (gap_before_ms >= 0),
  status text NOT NULL DEFAULT 'finalized' CHECK (status IN ('finalized', 'discarded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_tracks_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE ON meetings, meeting_consent_events, meeting_tracks TO kyron_app;

ALTER TABLE meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE meetings FORCE ROW LEVEL SECURITY;

ALTER TABLE meeting_consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_consent_events FORCE ROW LEVEL SECURITY;

ALTER TABLE meeting_tracks ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_tracks FORCE ROW LEVEL SECURITY;

CREATE POLICY meetings_member_select ON meetings
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY meetings_editor_insert ON meetings
  FOR INSERT TO kyron_app
  WITH CHECK (kyron_is_project_editor(project_id));

CREATE POLICY meetings_editor_update ON meetings
  FOR UPDATE TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));

CREATE POLICY meeting_consent_events_member_select ON meeting_consent_events
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY meeting_consent_events_participant_insert ON meeting_consent_events
  FOR INSERT TO kyron_app
  WITH CHECK (
    kyron_is_project_member(project_id)
    AND (
      (event_type <> 'member_joined' AND actor_user_id = current_setting('app.current_user_id', true))
      OR (event_type = 'member_joined' AND kyron_is_project_editor(project_id))
    )
    AND EXISTS (
      SELECT 1 FROM meetings m
      WHERE m.id = meeting_id
        AND m.project_id = project_id
        AND (
          event_type = 'member_joined'
          OR current_setting('app.current_user_id', true) = ANY(m.expected_participant_ids)
        )
    )
  );

CREATE POLICY meeting_tracks_member_select ON meeting_tracks
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY meeting_tracks_editor_write ON meeting_tracks
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
