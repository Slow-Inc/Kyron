-- Rollback for P2-01 (#32)

DROP POLICY IF EXISTS github_bindings_manager_write ON github_repo_bindings;
DROP POLICY IF EXISTS github_bindings_member_select ON github_repo_bindings;

DROP TABLE IF EXISTS github_repo_bindings CASCADE;
