-- P4-03 (#44): Immutable Decision Memory revisions with reviewer, rationale, alternatives, and source evidence under RLS.

CREATE TABLE decisions (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  decision_key text NOT NULL,
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  title text NOT NULL,
  decision text NOT NULL,
  rationale text NOT NULL,
  alternatives text[] NOT NULL DEFAULT ARRAY[]::text[],
  source_locators text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'superseded')),
  reviewer_id text REFERENCES users(id) ON DELETE RESTRICT,
  effective_at timestamptz,
  superseded_by_id text,
  superseded_at timestamptz,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT decisions_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT decisions_project_key_rev_unique UNIQUE (project_id, decision_key, revision_number),
  CONSTRAINT decisions_confirmed_requires_reviewer_and_source CHECK (
    status = 'draft'
    OR (reviewer_id IS NOT NULL AND array_length(source_locators, 1) >= 1)
  )
);

GRANT SELECT, INSERT, UPDATE ON decisions TO kyron_app;

ALTER TABLE decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE decisions FORCE ROW LEVEL SECURITY;

CREATE POLICY decisions_member_select ON decisions
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY decisions_editor_write ON decisions
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
