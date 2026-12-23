-- Grant kyron_app membership to the migration runner role so SET LOCAL ROLE kyron_app
-- succeeds on Supabase Managed PostgreSQL (where postgres is a non-superuser CREATEROLE).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kyron_app')
     AND current_user <> 'kyron_app' THEN
    EXECUTE format('GRANT kyron_app TO %I', current_user);
  END IF;
END
$$;
