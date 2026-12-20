-- P1-04b (#30): Scoped API endpoint plans with environment, owner, readiness, optimistic locking, and RLS.

CREATE TABLE api_plans (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  feature_id text,
  method text NOT NULL CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  path text NOT NULL CHECK (left(path, 1) = '/'),
  environment text NOT NULL CHECK (environment IN ('development', 'staging', 'production')),
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  readiness text NOT NULL DEFAULT 'unknown' CHECK (readiness IN ('ready', 'pending_checks', 'blocked', 'unknown')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT api_plans_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT api_plans_feature_project_fk
    FOREIGN KEY (feature_id, project_id) REFERENCES features(id, project_id) ON DELETE SET NULL (feature_id),
  CONSTRAINT api_plans_project_env_method_path_unique UNIQUE (project_id, environment, method, path)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON api_plans TO kyron_app;

ALTER TABLE api_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_plans FORCE ROW LEVEL SECURITY;

CREATE POLICY api_plans_member_select ON api_plans
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY api_plans_editor_write ON api_plans
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
