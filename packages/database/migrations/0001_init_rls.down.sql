-- Rollback for P1-02 (#26)

DROP POLICY IF EXISTS user_identities_owner_all ON user_identities;
DROP POLICY IF EXISTS integrations_manager_write ON integrations;
DROP POLICY IF EXISTS integrations_member_select ON integrations;
DROP POLICY IF EXISTS memberships_manager_update ON project_memberships;
DROP POLICY IF EXISTS memberships_member_select ON project_memberships;
DROP POLICY IF EXISTS projects_manager_update ON projects;
DROP POLICY IF EXISTS projects_member_select ON projects;

DROP TABLE IF EXISTS integrations CASCADE;
DROP TABLE IF EXISTS project_memberships CASCADE;
DROP TABLE IF EXISTS projects CASCADE;
DROP TABLE IF EXISTS user_identities CASCADE;
DROP TABLE IF EXISTS users CASCADE;
DROP TABLE IF EXISTS workspaces CASCADE;

DROP FUNCTION IF EXISTS kyron_resolve_user_by_identity(text, text);
DROP FUNCTION IF EXISTS kyron_is_project_manager(text);
DROP FUNCTION IF EXISTS kyron_is_project_member(text);
DROP FUNCTION IF EXISTS kyron_current_user_id();
