-- P4-01 (#42): Private versioned documents with immutable source locators and PostgreSQL RLS.

CREATE TABLE documents (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  title text NOT NULL,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT documents_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT documents_id_project_unique UNIQUE (id, project_id)
);

CREATE TABLE document_revisions (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  document_id text NOT NULL,
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  filename text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('text/markdown', 'text/plain', 'application/json', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL,
  source_locator text NOT NULL UNIQUE,
  content text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  uploaded_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_revisions_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT document_revisions_document_project_fk
    FOREIGN KEY (document_id, project_id) REFERENCES documents(id, project_id) ON DELETE CASCADE,
  CONSTRAINT document_revisions_doc_rev_unique UNIQUE (document_id, revision_number)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON documents, document_revisions TO kyron_app;

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;

ALTER TABLE document_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_revisions FORCE ROW LEVEL SECURITY;

CREATE POLICY documents_member_select ON documents
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY documents_editor_write ON documents
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));

CREATE POLICY document_revisions_member_select ON document_revisions
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY document_revisions_editor_write ON document_revisions
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
