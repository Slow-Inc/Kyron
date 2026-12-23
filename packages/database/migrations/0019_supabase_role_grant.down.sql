-- No-op down migration: revoking kyron_app from the runner role would break subsequent SET LOCAL ROLE checks.
SELECT 1;
