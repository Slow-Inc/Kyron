-- P2-03 (#34): GitHub webhook delivery inbox for deduplication and out-of-order reconciliation.

CREATE TABLE github_webhook_deliveries (
  delivery_id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  installation_id text NOT NULL,
  repository_id text NOT NULL,
  event_name text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT github_webhook_deliveries_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT github_webhook_deliveries_binding_fk
    FOREIGN KEY (project_id, repository_id) REFERENCES github_repo_bindings(project_id, repository_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT ON github_webhook_deliveries TO kyron_app;

ALTER TABLE github_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_webhook_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY github_webhook_deliveries_member_select ON github_webhook_deliveries
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY github_webhook_deliveries_manager_insert ON github_webhook_deliveries
  FOR INSERT TO kyron_app
  WITH CHECK (kyron_is_project_manager(project_id));
