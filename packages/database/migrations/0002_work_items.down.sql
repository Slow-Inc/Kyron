-- Rollback for P1-04a (#29)

DROP POLICY IF EXISTS tasks_editor_write ON tasks;
DROP POLICY IF EXISTS tasks_member_select ON tasks;
DROP POLICY IF EXISTS features_editor_write ON features;
DROP POLICY IF EXISTS features_member_select ON features;

DROP TRIGGER IF EXISTS tasks_single_subtask_level_trg ON tasks;
DROP FUNCTION IF EXISTS kyron_enforce_single_subtask_level();
DROP FUNCTION IF EXISTS kyron_is_project_editor(text);

DROP TABLE IF EXISTS tasks CASCADE;
DROP TABLE IF EXISTS features CASCADE;
