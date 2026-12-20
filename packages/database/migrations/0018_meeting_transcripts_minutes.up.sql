-- P5-03 (#49), P5-04 (#50), P5-05 (#51): Bilingual transcript revisions & sourced meeting minutes under RLS.

CREATE TABLE meeting_transcript_segments (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  meeting_id text NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  segment_key text NOT NULL,
  revision_number integer NOT NULL DEFAULT 1 CHECK (revision_number >= 1),
  language text NOT NULL CHECK (language IN ('th', 'en', 'mixed')),
  speaker_user_id text REFERENCES users(id) ON DELETE SET NULL,
  speaker_uncertain boolean NOT NULL DEFAULT false,
  start_offset_ms integer NOT NULL CHECK (start_offset_ms >= 0),
  end_offset_ms integer NOT NULL CHECK (end_offset_ms > start_offset_ms),
  text text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_transcript_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT meeting_transcript_unique_key_rev UNIQUE (meeting_id, segment_key, revision_number)
);

CREATE TABLE meeting_minutes (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  meeting_id text NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  revision_number integer NOT NULL DEFAULT 1 CHECK (revision_number >= 1),
  summary text NOT NULL,
  proposals jsonb NOT NULL DEFAULT '[]'::jsonb,
  linked_document_locators text[] NOT NULL DEFAULT ARRAY[]::text[],
  linked_segment_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  linked_decision_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'rejected', 'retracted', 'expired')),
  reviewer_id text REFERENCES users(id) ON DELETE RESTRICT,
  published_document_revision_id text REFERENCES document_revisions(id) ON DELETE SET NULL,
  expires_at timestamptz,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_minutes_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT meeting_minutes_unique_rev UNIQUE (meeting_id, revision_number)
);

GRANT SELECT, INSERT, UPDATE ON meeting_transcript_segments, meeting_minutes TO kyron_app;

ALTER TABLE meeting_transcript_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_transcript_segments FORCE ROW LEVEL SECURITY;

ALTER TABLE meeting_minutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_minutes FORCE ROW LEVEL SECURITY;

CREATE POLICY meeting_transcript_member_select ON meeting_transcript_segments
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY meeting_transcript_editor_write ON meeting_transcript_segments
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));

CREATE POLICY meeting_minutes_member_select ON meeting_minutes
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY meeting_minutes_editor_write ON meeting_minutes
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
