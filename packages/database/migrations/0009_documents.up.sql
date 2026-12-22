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

GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO kyron_app;
GRANT SELECT, INSERT, UPDATE ON document_revisions TO kyron_app;

CREATE OR REPLACE FUNCTION kyron_enforce_document_revision_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.revision_number IS DISTINCT FROM OLD.revision_number
     OR NEW.filename IS DISTINCT FROM OLD.filename
     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.sha256 IS DISTINCT FROM OLD.sha256
     OR NEW.source_locator IS DISTINCT FROM OLD.source_locator
     OR NEW.content IS DISTINCT FROM OLD.content
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'document_revisions immutable columns cannot be modified';
  END IF;

  IF OLD.status = 'revoked' OR NEW.status <> 'revoked' THEN
    RAISE EXCEPTION 'document_revisions only allow active -> revoked transition';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER document_revisions_immutability_trg
  BEFORE UPDATE ON document_revisions
  FOR EACH ROW
  EXECUTE FUNCTION kyron_enforce_document_revision_immutability();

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
