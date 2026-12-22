-- P4-02 (#43): Cross-revision document passages with embedding version metadata under RLS.

CREATE TABLE document_passages (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  document_id text NOT NULL,
  revision_id text NOT NULL REFERENCES document_revisions(id) ON DELETE CASCADE,
  passage_index integer NOT NULL CHECK (passage_index >= 0),
  passage_locator text NOT NULL UNIQUE,
  content text NOT NULL,
  char_start integer NOT NULL CHECK (char_start >= 0),
  char_end integer NOT NULL CHECK (char_end > char_start),
  embedding_version text NOT NULL,
  embedding_vector double precision[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_passages_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT document_passages_revision_idx_unique UNIQUE (revision_id, passage_index)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON document_passages TO kyron_app;

ALTER TABLE document_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_passages FORCE ROW LEVEL SECURITY;

CREATE POLICY document_passages_member_select ON document_passages
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY document_passages_editor_write ON document_passages
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
