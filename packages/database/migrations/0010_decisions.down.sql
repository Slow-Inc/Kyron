-- Rollback for P4-03 (#44)

DROP POLICY IF EXISTS decisions_editor_write ON decisions;
DROP POLICY IF EXISTS decisions_member_select ON decisions;

DROP TABLE IF EXISTS decisions CASCADE;
