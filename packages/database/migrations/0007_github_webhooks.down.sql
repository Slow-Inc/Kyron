-- Rollback for P2-03 (#34)

DROP FUNCTION IF EXISTS kyron_reconcile_github_webhook_for_project(
  text, text, text, text, text, text, text, text, text, integer, text, text, text, text, timestamptz
);
DROP FUNCTION IF EXISTS kyron_list_active_github_bindings(text, text);

DROP POLICY IF EXISTS github_webhook_deliveries_manager_insert ON github_webhook_deliveries;
DROP POLICY IF EXISTS github_webhook_deliveries_member_select ON github_webhook_deliveries;

DROP TABLE IF EXISTS github_webhook_deliveries CASCADE;
