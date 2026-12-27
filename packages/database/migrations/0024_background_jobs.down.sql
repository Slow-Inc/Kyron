-- Stop every worker first, and this version of the API, which needs these columns to send a card or
-- read a repository.
-- Failed events become pending again, because the old code does not know them.
DROP FUNCTION IF EXISTS kyron_background_job_status();
DROP FUNCTION IF EXISTS kyron_claim_due_repository(integer);
DROP FUNCTION IF EXISTS kyron_finish_card(text, uuid, text, text);
DROP FUNCTION IF EXISTS kyron_claim_due_card(integer);
DROP FUNCTION IF EXISTS kyron_finish_outbox(text, uuid, text, boolean);

DROP FUNCTION IF EXISTS kyron_claim_pending_outbox(integer);
CREATE FUNCTION kyron_claim_pending_outbox(p_lease_seconds integer DEFAULT 60)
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

DROP FUNCTION IF EXISTS kyron_job_retry_delay(integer);
DROP FUNCTION IF EXISTS kyron_max_job_attempts();

DROP INDEX IF EXISTS scheduling_deliveries_open;
DROP INDEX IF EXISTS outbox_events_open;

UPDATE outbox_events SET status = 'pending' WHERE status = 'failed';

ALTER TABLE github_sync_cursors DROP COLUMN IF EXISTS claim_id;
ALTER TABLE github_repo_bindings DROP COLUMN IF EXISTS next_sync_at;
ALTER TABLE scheduling_deliveries
  DROP COLUMN IF EXISTS claimed_until,
  DROP COLUMN IF EXISTS claim_id,
  DROP COLUMN IF EXISTS next_attempt_at;
ALTER TABLE outbox_events
  DROP COLUMN IF EXISTS last_error,
  DROP COLUMN IF EXISTS claim_id,
  DROP COLUMN IF EXISTS next_attempt_at;
