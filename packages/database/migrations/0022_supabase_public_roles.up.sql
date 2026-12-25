-- KYRON reaches the database only through the API, as kyron_app. Supabase can grant everything
-- created in this schema to anon and authenticated, the roles its Data API uses, so take those
-- grants away from what exists and from what later migrations create. PostgreSQL still lets PUBLIC
-- run every new function, so a migration that adds one must also revoke that.
-- This covers everything the runner owns in public, so give KYRON a database of its own.
-- Does nothing on a database without these roles. service_role is unchanged: its key is a secret.
DO $$
DECLARE
  v_runner oid := (SELECT oid FROM pg_roles WHERE rolname = current_user);
  v_role text;
  v_object text;
BEGIN
  FOR v_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    -- Only what the migration runner itself owns. The platform's objects keep their grants, even
    -- when the runner is a superuser or a member of the role that owns them.
    FOR v_object IN
      SELECT format('%s %s', CASE relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, oid::regclass)
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND relowner = v_runner
      UNION ALL
      SELECT format('ROUTINE %s', oid::regprocedure)
      FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proowner = v_runner
    LOOP
      EXECUTE format('REVOKE ALL ON %s FROM %I', v_object, v_role);
    END LOOP;

    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', v_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', v_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM %I', v_role);
  END LOOP;
END;
$$;
