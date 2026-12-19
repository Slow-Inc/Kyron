-- P1-05 (#31): Append-only audit events and transactional outbox with idempotent event_id and RLS.

CREATE TABLE audit_events (
  id text PRIMARY KEY,
  event_id text NOT NULL UNIQUE,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  actor_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (entity_type IN ('feature', 'task', 'api_plan')),
  entity_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('created', 'updated', 'deleted')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_events_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

CREATE TABLE outbox_events (
  id text PRIMARY KEY,
  event_id text NOT NULL UNIQUE,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  topic text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_events_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT ON audit_events TO kyron_app;
GRANT SELECT, INSERT, UPDATE ON outbox_events TO kyron_app;

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_events_member_select ON audit_events
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY audit_events_editor_insert ON audit_events
  FOR INSERT TO kyron_app
  WITH CHECK (kyron_is_project_editor(project_id));

CREATE POLICY outbox_events_member_select ON outbox_events
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY outbox_events_editor_write ON outbox_events
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
