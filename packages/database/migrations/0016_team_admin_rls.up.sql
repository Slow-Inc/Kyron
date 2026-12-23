-- P7-02 (#60): Allow project owners/maintainers to assign new project memberships under RLS.

GRANT INSERT ON project_memberships TO kyron_app;

CREATE POLICY memberships_manager_insert ON project_memberships
  FOR INSERT TO kyron_app
  WITH CHECK (kyron_is_project_manager(project_id));
