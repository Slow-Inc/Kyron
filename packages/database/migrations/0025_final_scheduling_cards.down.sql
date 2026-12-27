DROP FUNCTION IF EXISTS kyron_finish_card(text, uuid, text, text, boolean);

DO $$
BEGIN
  IF to_regprocedure('kyron_max_job_attempts()') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION kyron_claim_due_card(p_lease_seconds integer)
    RETURNS TABLE (id text, recipient_user_id text, claim_id uuid)
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = public
    AS $fn$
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
    $fn$;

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
    AS $fn$
      UPDATE scheduling_deliveries
      SET status = CASE WHEN p_error IS NULL THEN 'delivered' ELSE 'failed' END,
          external_message_id = p_external_message_id,
          delivered_at = CASE WHEN p_error IS NULL THEN now() END,
          claimed_until = NULL,
          next_attempt_at = now() + kyron_job_retry_delay(attempts),
          last_error = p_error
      WHERE id = p_id AND status <> 'delivered' AND claim_id = p_claim_id
      RETURNING status;
    $fn$;

    CREATE OR REPLACE FUNCTION kyron_background_job_status()
    RETURNS TABLE (queue text, waiting integer, retrying integer, lag_seconds integer, failed integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public
    AS $fn$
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
    $fn$;

    REVOKE ALL ON FUNCTION kyron_finish_card(text, uuid, text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION kyron_finish_card(text, uuid, text, text) TO kyron_app;
  END IF;
END $$;

ALTER TABLE scheduling_deliveries
  DROP COLUMN IF EXISTS is_final;
