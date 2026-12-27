-- #108: what the worker needs to share jobs between processes, wait longer after each failure and
-- stop after the last one. Claiming a job counts as an attempt, so a worker that dies while it holds
-- a job also uses one up.

ALTER TABLE outbox_events
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS claim_id uuid,
  ADD COLUMN IF NOT EXISTS last_error text;

-- The API sends a new card itself, so the worker leaves it alone for the first minute.
ALTER TABLE scheduling_deliveries
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  ADD COLUMN IF NOT EXISTS claim_id uuid,
  ADD COLUMN IF NOT EXISTS claimed_until timestamptz;

ALTER TABLE github_repo_bindings
  ADD COLUMN IF NOT EXISTS next_sync_at timestamptz NOT NULL DEFAULT now();

-- The sync that started last. Only that one may record how far it came.
ALTER TABLE github_sync_cursors ADD COLUMN IF NOT EXISTS claim_id uuid;

CREATE INDEX IF NOT EXISTS outbox_events_open ON outbox_events (next_attempt_at)
  WHERE status <> 'delivered';
CREATE INDEX IF NOT EXISTS scheduling_deliveries_open ON scheduling_deliveries (next_attempt_at)
  WHERE status <> 'delivered';

CREATE OR REPLACE FUNCTION kyron_max_job_attempts() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 8 $$;

-- 1, 2, 4 ... 64 minutes, each up to a fifth longer so that jobs that failed together spread out.
CREATE OR REPLACE FUNCTION kyron_job_retry_delay(p_attempt integer) RETURNS interval
LANGUAGE sql VOLATILE AS $$
  SELECT interval '1 minute' * power(2, LEAST(GREATEST(p_attempt, 1), 7) - 1) * (1 + random() / 5)
$$;

-- Each claim has its own id, and a worker answers with it. So one that was too slow cannot change a
-- job that somebody else has taken over, also when the attempts count from one again.
DROP FUNCTION IF EXISTS kyron_record_outbox_attempt(text);
DROP FUNCTION IF EXISTS kyron_mark_outbox_delivered(text);

-- One event, so that its lease begins when the work on it begins. The worker gets no payload, because
-- that belongs to the project. An event whose last attempt never ended is given up.
DROP FUNCTION IF EXISTS kyron_claim_pending_outbox(integer);
CREATE FUNCTION kyron_claim_pending_outbox(p_lease_seconds integer DEFAULT 60)
RETURNS TABLE (
  id text,
  event_id text,
  project_id text,
  topic text,
  status text,
  attempts integer,
  claim_id uuid
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH given_up AS (
    UPDATE outbox_events
    SET status = 'failed',
        claimed_at = NULL,
        last_error = 'The worker stopped during the last attempt'
    WHERE id IN (
      SELECT o.id
      FROM outbox_events o
      WHERE o.status = 'processing'
        AND o.attempts >= kyron_max_job_attempts()
        AND o.claimed_at <= now() - make_interval(secs => GREATEST(p_lease_seconds, 0))
      FOR UPDATE SKIP LOCKED
    )
  ),
  due AS (
    SELECT o.id
    FROM outbox_events o
    WHERE (o.status = 'pending' AND o.next_attempt_at <= now())
       OR (
         o.status = 'processing'
         AND o.attempts < kyron_max_job_attempts()
         AND o.claimed_at <= now() - make_interval(secs => GREATEST(p_lease_seconds, 0))
       )
    ORDER BY o.created_at, o.id
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  UPDATE outbox_events o
  SET status = 'processing',
      claimed_at = now(),
      claim_id = gen_random_uuid(),
      attempts = o.attempts + 1
  FROM due
  WHERE o.id = due.id
  RETURNING o.id, o.event_id, o.project_id, o.topic, o.status, o.attempts, o.claim_id;
$$;

-- Without an error the event is delivered. A final error is not tried again.
CREATE OR REPLACE FUNCTION kyron_finish_outbox(
  p_id text,
  p_claim_id uuid,
  p_error text,
  p_is_final boolean
)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE outbox_events
  SET status = CASE
        WHEN p_error IS NULL THEN 'delivered'
        WHEN p_is_final OR attempts >= kyron_max_job_attempts() THEN 'failed'
        ELSE 'pending'
      END,
      claimed_at = NULL,
      delivered_at = CASE WHEN p_error IS NULL THEN now() END,
      next_attempt_at = now() + kyron_job_retry_delay(attempts),
      last_error = p_error
  WHERE id = p_id AND status = 'processing' AND claim_id = p_claim_id
  RETURNING status;
$$;

-- One card that somebody can still answer. The worker gets ids and reads the card as its recipient.
-- Only the claim keeps other workers away. The wait begins when a try has failed, so the card of a
-- worker that died is sent again while Discord still recognizes it.
CREATE OR REPLACE FUNCTION kyron_claim_due_card(p_lease_seconds integer)
RETURNS TABLE (id text, recipient_user_id text, claim_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT d.id
    FROM scheduling_deliveries d
    JOIN scheduling_requests r ON r.id = d.request_id AND r.project_id = d.project_id
    WHERE d.status <> 'delivered'
      AND d.attempts < kyron_max_job_attempts()
      AND d.next_attempt_at <= now()
      AND (d.claimed_until IS NULL OR d.claimed_until <= now())
      AND d.request_version = r.version
      AND r.status = 'pending'
      AND r.expires_at > now()
    ORDER BY d.next_attempt_at, d.id
    LIMIT 1
    FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE scheduling_deliveries d
  SET attempts = d.attempts + 1,
      claim_id = gen_random_uuid(),
      claimed_until = now() + make_interval(secs => p_lease_seconds)
  FROM due
  WHERE d.id = due.id
  RETURNING d.id, d.recipient_user_id, d.claim_id;
$$;

CREATE OR REPLACE FUNCTION kyron_finish_card(
  p_id text,
  p_claim_id uuid,
  p_external_message_id text,
  p_error text
)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE scheduling_deliveries
  SET status = CASE WHEN p_error IS NULL THEN 'delivered' ELSE 'failed' END,
      external_message_id = p_external_message_id,
      delivered_at = CASE WHEN p_error IS NULL THEN now() END,
      claimed_until = NULL,
      next_attempt_at = now() + kyron_job_retry_delay(attempts),
      last_error = p_error
  WHERE id = p_id AND status <> 'delivered' AND claim_id = p_claim_id
  RETURNING status;
$$;

-- One repository, with a manager of its project. The worker syncs as that person, so the policies of
-- the project apply to it as they do to people. Moving the time on first keeps other workers away.
CREATE OR REPLACE FUNCTION kyron_claim_due_repository(p_interval_seconds integer)
RETURNS TABLE (project_id text, repository_id text, manager_user_id text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT b.id, manager.user_id
    FROM github_repo_bindings b
    CROSS JOIN LATERAL (
      SELECT m.user_id
      FROM project_memberships m
      WHERE m.project_id = b.project_id
        AND m.revoked_at IS NULL
        AND m.role IN ('owner', 'maintainer')
      ORDER BY m.role = 'owner' DESC, m.id
      LIMIT 1
    ) manager
    WHERE b.status = 'active' AND b.next_sync_at <= now()
    ORDER BY b.next_sync_at, b.id
    LIMIT 1
    FOR UPDATE OF b SKIP LOCKED
  )
  UPDATE github_repo_bindings b
  SET next_sync_at = now() + make_interval(secs => p_interval_seconds)
  FROM due
  WHERE b.id = due.id
  RETURNING b.project_id, b.repository_id, due.user_id;
$$;

-- Numbers only, so the health page shows nothing of any project. A repository that failed is read
-- again after its interval, so it counts as failed and never as retrying.
CREATE OR REPLACE FUNCTION kyron_background_job_status()
RETURNS TABLE (queue text, waiting integer, retrying integer, lag_seconds integer, failed integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT 'outbox',
         (count(*) FILTER (WHERE status IN ('pending', 'processing')))::int,
         (count(*) FILTER (WHERE status = 'pending' AND attempts > 0))::int,
         COALESCE(GREATEST(extract(epoch FROM now() - min(
           CASE status WHEN 'pending' THEN next_attempt_at WHEN 'processing' THEN claimed_at END
         )), 0), 0)::int,
         (count(*) FILTER (WHERE status = 'failed'))::int
  FROM outbox_events
  WHERE status <> 'delivered'
  UNION ALL
  SELECT 'cards',
         (count(*) FILTER (WHERE d.attempts < kyron_max_job_attempts()))::int,
         (count(*) FILTER (
           WHERE d.status = 'failed' AND d.attempts < kyron_max_job_attempts()
         ))::int,
         COALESCE(GREATEST(extract(epoch FROM now() - min(GREATEST(d.next_attempt_at, d.claimed_until))
           FILTER (WHERE d.attempts < kyron_max_job_attempts())), 0), 0)::int,
         (count(*) FILTER (WHERE d.attempts >= kyron_max_job_attempts()))::int
  FROM scheduling_deliveries d
  JOIN scheduling_requests r ON r.id = d.request_id AND r.project_id = d.project_id
  WHERE d.status <> 'delivered'
    AND d.request_version = r.version
    AND r.status = 'pending'
    AND r.expires_at > now()
  UNION ALL
  SELECT 'github',
         (count(*) FILTER (WHERE b.next_sync_at <= now()))::int,
         0,
         COALESCE(GREATEST(extract(epoch FROM now() - min(b.next_sync_at)), 0), 0)::int,
         (count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM github_sync_cursors c
           WHERE c.project_id = b.project_id AND c.repository_id = b.repository_id
             AND c.status = 'stale'
         )))::int
  FROM github_repo_bindings b
  WHERE b.status = 'active'
    AND EXISTS (
      SELECT 1 FROM project_memberships m
      WHERE m.project_id = b.project_id
        AND m.revoked_at IS NULL
        AND m.role IN ('owner', 'maintainer')
    );
$$;

REVOKE ALL ON FUNCTION kyron_max_job_attempts() FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_job_retry_delay(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_claim_pending_outbox(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_finish_outbox(text, uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_claim_due_card(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_finish_card(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_claim_due_repository(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION kyron_background_job_status() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION kyron_max_job_attempts() TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_claim_pending_outbox(integer) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_finish_outbox(text, uuid, text, boolean) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_claim_due_card(integer) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_finish_card(text, uuid, text, text) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_claim_due_repository(integer) TO kyron_app;
GRANT EXECUTE ON FUNCTION kyron_background_job_status() TO kyron_app;
