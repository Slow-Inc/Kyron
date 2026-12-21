-- Rollback for P2-04 (#35)

DROP POLICY IF EXISTS api_readiness_evidence_editor_write ON api_readiness_evidence;
DROP POLICY IF EXISTS api_readiness_evidence_member_select ON api_readiness_evidence;

DROP TABLE IF EXISTS api_readiness_evidence CASCADE;

ALTER TABLE api_plans
  DROP CONSTRAINT IF EXISTS api_plans_id_project_unique;
