-- #107: A Discord account is trusted only after its owner proved it, and a channel belongs to one project.

-- Links made before this migration stay unproven, because anyone could type any external ID.
ALTER TABLE user_identities ADD COLUMN verified_at timestamptz;

-- The application role can claim an identity but cannot mark it as proven.
REVOKE INSERT, UPDATE ON user_identities FROM kyron_app;
GRANT INSERT (id, user_id, provider, external_id) ON user_identities TO kyron_app;

CREATE OR REPLACE FUNCTION kyron_resolve_user_by_identity(
  p_provider text,
  p_external_id text
) RETURNS TABLE (id text, email text, display_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.email, u.display_name
  FROM user_identities ui
  JOIN users u ON u.id = ui.user_id
  WHERE ui.provider = p_provider AND ui.external_id = p_external_id AND ui.verified_at IS NOT NULL;
$$;

-- One code per person: asking for a new one replaces the old one. Only its hash is kept.
CREATE TABLE discord_link_codes (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);

GRANT SELECT, INSERT, UPDATE ON discord_link_codes TO kyron_app;
ALTER TABLE discord_link_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE discord_link_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY discord_link_codes_owner_all ON discord_link_codes
  FOR ALL TO kyron_app
  USING (user_id = kyron_current_user_id())
  WITH CHECK (user_id = kyron_current_user_id());

-- Uses up a code and links the Discord account that sent it. The newest proof wins on both sides:
-- an earlier claim by someone else cannot keep the owner out, and linking again replaces an account
-- that used a leaked code.
CREATE FUNCTION kyron_redeem_discord_link_code(
  p_code_hash text,
  p_external_id text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id text;
BEGIN
  DELETE FROM discord_link_codes
  WHERE code_hash = p_code_hash AND expires_at > now()
  RETURNING user_id INTO v_user_id;
  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  DELETE FROM user_identities
  WHERE user_id = v_user_id AND provider = 'discord' AND external_id <> p_external_id;

  INSERT INTO user_identities (id, user_id, provider, external_id, verified_at)
  VALUES ('ident-' || gen_random_uuid(), v_user_id, 'discord', p_external_id, now())
  ON CONFLICT (provider, external_id) DO UPDATE
    SET user_id = EXCLUDED.user_id, verified_at = EXCLUDED.verified_at;

  RETURN (SELECT display_name FROM users WHERE id = v_user_id);
END;
$$;

REVOKE ALL ON FUNCTION kyron_redeem_discord_link_code(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kyron_redeem_discord_link_code(text, text) TO kyron_app;

-- Supabase can grant new functions straight to its public API roles, which REVOKE FROM PUBLIC leaves.
DO $$
DECLARE
  v_role text;
BEGIN
  FOR v_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION kyron_redeem_discord_link_code(text, text),
         kyron_resolve_user_by_identity(text, text) FROM %I',
      v_role
    );
  END LOOP;
END;
$$;

CREATE TABLE discord_channel_bindings (
  channel_id text PRIMARY KEY,
  guild_id text NOT NULL,
  channel_name text NOT NULL,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_channel_bindings_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX discord_channel_bindings_project_idx ON discord_channel_bindings (project_id);

GRANT SELECT, INSERT, DELETE ON discord_channel_bindings TO kyron_app;
ALTER TABLE discord_channel_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE discord_channel_bindings FORCE ROW LEVEL SECURITY;

CREATE POLICY discord_channels_member_select ON discord_channel_bindings
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY discord_channels_manager_write ON discord_channel_bindings
  FOR ALL TO kyron_app
  USING (kyron_is_project_manager(project_id))
  WITH CHECK (kyron_is_project_manager(project_id));
