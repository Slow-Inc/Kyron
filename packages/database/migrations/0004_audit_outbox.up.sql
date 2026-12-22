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
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  claimed_at timestamptz,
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

CREATE OR REPLACE FUNCTION kyron_claim_pending_outbox(p_lease_seconds integer DEFAULT 60)
RETURNS TABLE (
  id text,
  event_id text,
  project_id text,
  topic text,
  payload jsonb,
  status text,
  attempts integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH claimed AS (
    SELECT o.id
    FROM outbox_events o
    WHERE o.status = 'pending'
       OR (
         o.status = 'processing'
         AND o.claimed_at IS NOT NULL
         AND o.claimed_at <= now() - make_interval(secs => GREATEST(p_lease_seconds, 0))
       )
    ORDER BY o.created_at, o.id
    FOR UPDATE SKIP LOCKED
  )
  UPDATE outbox_events o
  SET status = 'processing',
      claimed_at = now()
  FROM claimed
  WHERE o.id = claimed.id
  RETURNING o.id, o.event_id, o.project_id, o.topic, o.payload, o.status, o.attempts;
$$;

CREATE OR REPLACE FUNCTION kyron_mark_outbox_delivered(p_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  updated_id text;
BEGIN
  UPDATE outbox_events
  SET status = 'delivered',
      attempts = attempts + 1,
      claimed_at = NULL,
      delivered_at = now()
  WHERE id = p_id AND status = 'processing'
  RETURNING id INTO updated_id;
  RETURN updated_id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION kyron_record_outbox_attempt(p_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  updated_id text;
BEGIN
  UPDATE outbox_events
  SET status = 'pending',
      claimed_at = NULL,
      attempts = attempts + 1
  WHERE id = p_id AND status = 'processing'
  RETURNING id INTO updated_id;
  RETURN updated_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION kyron_claim_pending_outbox(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_mark_outbox_delivered(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_record_outbox_attempt(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION kyron_claim_pending_outbox(integer) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_mark_outbox_delivered(text) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_record_outbox_attempt(text) TO kyron_app;
