-- Rollback for P4-03 (#44)

DROP TRIGGER IF EXISTS decisions_immutability_trg ON decisions;
DROP FUNCTION IF EXISTS kyron_enforce_decision_immutability();
DROP INDEX IF EXISTS decisions_one_confirmed_per_key_idx;

DROP POLICY IF EXISTS decisions_editor_write ON decisions;
DROP POLICY IF EXISTS decisions_member_select ON decisions;

DROP TABLE IF EXISTS decisions CASCADE;
