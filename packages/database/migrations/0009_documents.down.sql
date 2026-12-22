-- Rollback for P4-01 (#42)

DROP TRIGGER IF EXISTS document_revisions_immutability_trg ON document_revisions;
DROP FUNCTION IF EXISTS kyron_enforce_document_revision_immutability();

DROP POLICY IF EXISTS document_revisions_editor_write ON document_revisions;
DROP POLICY IF EXISTS document_revisions_member_select ON document_revisions;
DROP POLICY IF EXISTS documents_editor_write ON documents;
DROP POLICY IF EXISTS documents_member_select ON documents;

DROP TABLE IF EXISTS document_revisions CASCADE;
DROP TABLE IF EXISTS documents CASCADE;
