-- P6-03 (#56): Scheduling requests & actor/version/expiry-bound card responses under RLS.

CREATE TABLE scheduling_requests (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  organizer_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title text NOT NULL,
  slot_start timestamptz NOT NULL,
  slot_end timestamptz NOT NULL,
  participant_ids text[] NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'discuss', 'declined', 'booked', 'expired', 'conflict')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  expires_at timestamptz NOT NULL,
  booking_key text NOT NULL UNIQUE,
  external_event_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduling_requests_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT scheduling_requests_valid_slot CHECK (slot_end > slot_start)
);

CREATE TABLE scheduling_responses (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  request_id text NOT NULL REFERENCES scheduling_requests(id) ON DELETE CASCADE,
  actor_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_version integer NOT NULL CHECK (request_version >= 1),
  action text NOT NULL CHECK (action IN ('accept', 'discuss', 'decline')),
  reason text,
  response_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduling_responses_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT scheduling_responses_decline_requires_reason
    CHECK (action <> 'decline' OR (reason IS NOT NULL AND length(btrim(reason)) > 0)),
  CONSTRAINT scheduling_responses_unique_actor_version
    UNIQUE (request_id, request_version, actor_user_id)
);

GRANT SELECT, INSERT, UPDATE ON scheduling_requests, scheduling_responses TO kyron_app;

ALTER TABLE scheduling_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling_requests FORCE ROW LEVEL SECURITY;

ALTER TABLE scheduling_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling_responses FORCE ROW LEVEL SECURITY;

CREATE POLICY scheduling_requests_member_select ON scheduling_requests
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY scheduling_requests_member_write ON scheduling_requests
  FOR ALL TO kyron_app
  USING (kyron_is_project_member(project_id))
  WITH CHECK (kyron_is_project_member(project_id));

CREATE POLICY scheduling_responses_member_select ON scheduling_responses
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY scheduling_responses_actor_insert ON scheduling_responses
  FOR INSERT TO kyron_app
  WITH CHECK (
    kyron_is_project_member(project_id)
    AND actor_user_id = current_setting('app.current_user_id', true)
  );
