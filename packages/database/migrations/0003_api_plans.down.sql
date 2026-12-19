-- Rollback for P1-04b (#30)

DROP POLICY IF EXISTS api_plans_editor_write ON api_plans;
DROP POLICY IF EXISTS api_plans_member_select ON api_plans;

DROP TABLE IF EXISTS api_plans CASCADE;
