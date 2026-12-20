-- P2-01 (#32): Read-only GitHub installation and repository bindings under PostgreSQL RLS.

CREATE TABLE github_repo_bindings (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  installation_id text NOT NULL,
  repository_id text NOT NULL,
  full_name text NOT NULL,
  access_mode text NOT NULL DEFAULT 'read_only' CHECK (access_mode = 'read_only'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT github_repo_bindings_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT github_repo_bindings_project_repo_unique UNIQUE (project_id, repository_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON github_repo_bindings TO kyron_app;

ALTER TABLE github_repo_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_repo_bindings FORCE ROW LEVEL SECURITY;

CREATE POLICY github_bindings_member_select ON github_repo_bindings
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY github_bindings_manager_write ON github_repo_bindings
  FOR ALL TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));
