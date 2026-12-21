-- Rollback for P1-05 (#31)

DROP POLICY IF EXISTS outbox_events_editor_write ON outbox_events;
DROP POLICY IF EXISTS outbox_events_member_select ON outbox_events;
DROP POLICY IF EXISTS audit_events_editor_insert ON audit_events;
DROP POLICY IF EXISTS audit_events_member_select ON audit_events;

DROP FUNCTION IF EXISTS kyron_record_outbox_attempt(text);
DROP FUNCTION IF EXISTS kyron_mark_outbox_delivered(text);
DROP FUNCTION IF EXISTS kyron_claim_pending_outbox(integer);
DROP TABLE IF EXISTS outbox_events CASCADE;
DROP TABLE IF EXISTS audit_events CASCADE;
