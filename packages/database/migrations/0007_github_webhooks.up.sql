-- P2-03 (#34): GitHub webhook delivery inbox for deduplication and out-of-order reconciliation.

CREATE TABLE github_webhook_deliveries (
  delivery_id text NOT NULL,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  installation_id text NOT NULL,
  repository_id text NOT NULL,
  event_name text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, delivery_id),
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

CREATE OR REPLACE FUNCTION kyron_list_active_github_bindings(
  p_installation_id text,
  p_repository_id text
)
RETURNS TABLE (
  workspace_id text,
  project_id text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.workspace_id, b.project_id
  FROM github_repo_bindings b
  WHERE b.installation_id = p_installation_id
    AND b.repository_id = p_repository_id
    AND b.status = 'active'
  ORDER BY b.project_id;
$$;

CREATE OR REPLACE FUNCTION kyron_reconcile_github_webhook_for_project(
  p_delivery_id text,
  p_workspace_id text,
  p_project_id text,
  p_installation_id text,
  p_repository_id text,
  p_event_name text,
  p_activity_id text,
  p_kind text,
  p_external_id text,
  p_number integer,
  p_title text,
  p_state text,
  p_author text,
  p_url text,
  p_source_updated_at timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_workspace_id text;
  inserted_delivery text;
  upserted_id text;
BEGIN
  -- Derive workspace_id from an active binding so callers cannot write to unbound or foreign-tenant projects.
  SELECT b.workspace_id
    INTO v_workspace_id
    FROM github_repo_bindings b
   WHERE b.project_id = p_project_id
     AND b.installation_id = p_installation_id
     AND b.repository_id = p_repository_id
     AND b.status = 'active';

  IF v_workspace_id IS NULL THEN
    RETURN 'ignored_unbound';
  END IF;

  INSERT INTO github_webhook_deliveries
    (delivery_id, workspace_id, project_id, installation_id, repository_id, event_name)
  VALUES
    (p_delivery_id, v_workspace_id, p_project_id, p_installation_id, p_repository_id, p_event_name)
  ON CONFLICT (project_id, delivery_id) DO NOTHING
  RETURNING delivery_id INTO inserted_delivery;

  IF inserted_delivery IS NULL THEN
    RETURN 'duplicate';
  END IF;

  INSERT INTO github_activity_items
    (id, workspace_id, project_id, repository_id, kind, external_id, number, title, state, author, url, source_updated_at, synced_at)
  VALUES
    (p_activity_id, v_workspace_id, p_project_id, p_repository_id, p_kind, p_external_id, p_number, p_title, p_state, p_author, p_url, p_source_updated_at, now())
  ON CONFLICT (project_id, repository_id, kind, external_id) DO UPDATE
    SET number = EXCLUDED.number,
        title = EXCLUDED.title,
        state = EXCLUDED.state,
        author = EXCLUDED.author,
        url = EXCLUDED.url,
        source_updated_at = EXCLUDED.source_updated_at,
        synced_at = now()
    WHERE EXCLUDED.source_updated_at > github_activity_items.source_updated_at
  RETURNING id INTO upserted_id;

  IF upserted_id IS NOT NULL THEN
    RETURN 'applied';
  END IF;
  RETURN 'ignored_stale';
END;
$$;

REVOKE ALL ON FUNCTION kyron_list_active_github_bindings(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_reconcile_github_webhook_for_project(
  text, text, text, text, text, text, text, text, text, integer, text, text, text, text, timestamptz
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION kyron_list_active_github_bindings(text, text) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_reconcile_github_webhook_for_project(
  text, text, text, text, text, text, text, text, text, integer, text, text, text, text, timestamptz
) TO kyron_app;
