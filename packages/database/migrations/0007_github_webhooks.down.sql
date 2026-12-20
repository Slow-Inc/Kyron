-- Rollback for P2-03 (#34)

DROP POLICY IF EXISTS github_webhook_deliveries_manager_insert ON github_webhook_deliveries;
DROP POLICY IF EXISTS github_webhook_deliveries_member_select ON github_webhook_deliveries;

DROP TABLE IF EXISTS github_webhook_deliveries CASCADE;
