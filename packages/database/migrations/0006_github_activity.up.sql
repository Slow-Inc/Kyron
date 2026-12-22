-- P2-02 (#33): Paginated GitHub PR/Issue/Commit activity store and resumable sync cursors under RLS.

CREATE TABLE github_activity_items (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  repository_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pr', 'issue', 'commit')),
  external_id text NOT NULL,
  number integer,
  title text NOT NULL,
  state text NOT NULL,
  author text NOT NULL,
  url text NOT NULL,
  source_updated_at timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT github_activity_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT github_activity_binding_fk
    FOREIGN KEY (project_id, repository_id) REFERENCES github_repo_bindings(project_id, repository_id) ON DELETE CASCADE,
  CONSTRAINT github_activity_dedup_unique UNIQUE (project_id, repository_id, kind, external_id)
);

CREATE TABLE github_sync_cursors (
  project_id text NOT NULL,
  workspace_id text NOT NULL,
  repository_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pr', 'issue', 'commit')),
  next_page integer NOT NULL DEFAULT 1 CHECK (next_page >= 1),
  status text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'syncing', 'fresh', 'stale')),
  last_synced_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, repository_id, kind),
  CONSTRAINT github_sync_cursors_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT github_sync_cursors_binding_fk
    FOREIGN KEY (project_id, repository_id) REFERENCES github_repo_bindings(project_id, repository_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE, DELETE ON github_activity_items, github_sync_cursors TO kyron_app;

ALTER TABLE github_activity_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_activity_items FORCE ROW LEVEL SECURITY;

ALTER TABLE github_sync_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_sync_cursors FORCE ROW LEVEL SECURITY;

CREATE POLICY github_activity_member_select ON github_activity_items
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY github_activity_manager_write ON github_activity_items
  FOR ALL TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));

CREATE POLICY github_sync_cursors_member_select ON github_sync_cursors
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY github_sync_cursors_manager_write ON github_sync_cursors
  FOR ALL TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));
