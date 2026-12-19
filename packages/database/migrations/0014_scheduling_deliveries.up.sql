-- P6-05 (#58): Scheduling card delivery tracking with deduplicated delivery_key under RLS.

CREATE TABLE scheduling_deliveries (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  request_id text NOT NULL REFERENCES scheduling_requests(id) ON DELETE CASCADE,
  recipient_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('web_inbox', 'discord_card', 'email')),
  request_version integer NOT NULL CHECK (request_version >= 1),
  delivery_key text NOT NULL UNIQUE,
  external_message_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduling_deliveries_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE ON scheduling_deliveries TO kyron_app;

ALTER TABLE scheduling_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY scheduling_deliveries_member_select ON scheduling_deliveries
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY scheduling_deliveries_member_write ON scheduling_deliveries
  FOR ALL TO kyron_app
  USING (kyron_is_project_member(project_id))
  WITH CHECK (kyron_is_project_member(project_id));
