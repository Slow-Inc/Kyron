-- P1-02 (#26): Core workspace/project tables, multi-provider identities & integrations, and strict PostgreSQL RLS.

CREATE TABLE workspaces (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_identities (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('discord', 'teams', 'slack', 'github', 'gitlab', 'google_calendar', 'outlook')),
  external_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_identities_provider_external_unique UNIQUE (provider, external_id)
);

CREATE TABLE projects (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT projects_workspace_slug_unique UNIQUE (workspace_id, slug)
);

CREATE TABLE project_memberships (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'maintainer', 'member', 'viewer')),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_memberships_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_memberships_project_user_unique UNIQUE (project_id, user_id)
);

CREATE TABLE integrations (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('discord', 'teams', 'slack', 'github', 'gitlab', 'google_calendar', 'outlook')),
  capabilities text[] NOT NULL CHECK (
    array_length(capabilities, 1) >= 1
    AND capabilities <@ ARRAY['chat_qa', 'repo_sync', 'calendar_scheduling', 'meeting_capture']::text[]
  ),
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'disconnected', 'revoked', 'error')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT integrations_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT integrations_project_provider_unique UNIQUE (project_id, provider)
);

-- Non-superuser application role used to enforce RLS on every request.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kyron_app') THEN
    CREATE ROLE kyron_app NOLOGIN NOBYPASSRLS;
  END IF;
  IF current_user <> 'kyron_app' THEN
    EXECUTE format('GRANT kyron_app TO %I', current_user);
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO kyron_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspaces, users, user_identities, projects, project_memberships, integrations TO kyron_app;

-- Helper functions for RLS policies (SECURITY DEFINER avoids recursive RLS evaluation on project_memberships).
CREATE OR REPLACE FUNCTION kyron_current_user_id() RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('app.current_user_id', true), '');
$$;

CREATE OR REPLACE FUNCTION kyron_is_project_member(target_project_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM project_memberships pm
    WHERE pm.project_id = target_project_id
      AND pm.user_id = kyron_current_user_id()
      AND pm.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION kyron_is_project_manager(target_project_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM project_memberships pm
    WHERE pm.project_id = target_project_id
      AND pm.user_id = kyron_current_user_id()
      AND pm.revoked_at IS NULL
      AND pm.role IN ('owner', 'maintainer')
  );
$$;

CREATE OR REPLACE FUNCTION kyron_resolve_user_by_identity(
  p_provider text,
  p_external_id text
) RETURNS TABLE (id text, email text, display_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.email, u.display_name
  FROM user_identities ui
  JOIN users u ON u.id = ui.user_id
  WHERE ui.provider = p_provider AND ui.external_id = p_external_id;
$$;

REVOKE ALL ON FUNCTION kyron_is_project_member(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_is_project_manager(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_resolve_user_by_identity(text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION kyron_is_project_member(text) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_is_project_manager(text) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_resolve_user_by_identity(text, text) TO kyron_app;

-- Enable and force RLS on all tenant/project-scoped tables.
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;

ALTER TABLE project_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE integrations FORCE ROW LEVEL SECURITY;

ALTER TABLE user_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_identities FORCE ROW LEVEL SECURITY;

CREATE POLICY projects_member_select ON projects
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(id));

CREATE POLICY projects_manager_update ON projects
  FOR UPDATE TO kyron_app
  USING (kyron_is_project_manager(id))
  WITH CHECK (kyron_is_project_manager(id));

CREATE POLICY memberships_member_select ON project_memberships
  FOR SELECT TO kyron_app
  USING (user_id = kyron_current_user_id() OR kyron_is_project_member(project_id));

CREATE POLICY memberships_manager_update ON project_memberships
  FOR UPDATE TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));

CREATE POLICY integrations_member_select ON integrations
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY integrations_manager_write ON integrations
  FOR ALL TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));

CREATE POLICY user_identities_owner_all ON user_identities
  FOR ALL TO kyron_app
  USING (user_id = kyron_current_user_id())
  WITH CHECK (user_id = kyron_current_user_id());
