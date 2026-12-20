-- Rollback for P2-02 (#33)

DROP POLICY IF EXISTS github_sync_cursors_manager_write ON github_sync_cursors;
DROP POLICY IF EXISTS github_sync_cursors_member_select ON github_sync_cursors;
DROP POLICY IF EXISTS github_activity_manager_write ON github_activity_items;
DROP POLICY IF EXISTS github_activity_member_select ON github_activity_items;

DROP TABLE IF EXISTS github_sync_cursors CASCADE;
DROP TABLE IF EXISTS github_activity_items CASCADE;
