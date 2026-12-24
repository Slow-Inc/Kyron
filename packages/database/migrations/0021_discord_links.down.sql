-- Warning: this trusts unproven links again, and applying 0021 later loses every proof.

DROP TABLE IF EXISTS discord_channel_bindings;
DROP FUNCTION IF EXISTS kyron_redeem_discord_link_code(text, text);
DROP TABLE IF EXISTS discord_link_codes;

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
  WHERE ui.provider = p_provider AND ui.external_id = p_external_id;
$$;

REVOKE INSERT (id, user_id, provider, external_id) ON user_identities FROM kyron_app;
GRANT INSERT, UPDATE ON user_identities TO kyron_app;
ALTER TABLE user_identities DROP COLUMN IF EXISTS verified_at;
