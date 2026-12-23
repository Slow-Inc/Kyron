DROP POLICY IF EXISTS decisions_manager_update ON decisions;
DROP POLICY IF EXISTS decisions_insert ON decisions;
DROP POLICY IF EXISTS decisions_editor_write ON decisions;

CREATE POLICY decisions_editor_write ON decisions
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
