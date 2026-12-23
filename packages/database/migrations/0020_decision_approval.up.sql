-- Members may draft decisions, but only project owners and maintainers may confirm or supersede them.
-- Every UPDATE on decisions is one of those two transitions (see kyron_enforce_decision_immutability).

DROP POLICY IF EXISTS decisions_editor_write ON decisions;
DROP POLICY IF EXISTS decisions_insert ON decisions;
DROP POLICY IF EXISTS decisions_manager_update ON decisions;

CREATE POLICY decisions_insert ON decisions
  FOR INSERT TO kyron_app
  WITH CHECK (
    kyron_is_project_manager(project_id)
    OR (status = 'draft' AND kyron_is_project_editor(project_id))
  );

CREATE POLICY decisions_manager_update ON decisions
  FOR UPDATE TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));
