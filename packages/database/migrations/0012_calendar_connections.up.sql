-- P6-01 (#54): Encrypted per-user calendar OAuth connections with minimal scopes under RLS.

CREATE TABLE calendar_connections (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'google_calendar' CHECK (provider IN ('google_calendar', 'outlook_calendar')),
  account_email text NOT NULL,
  scopes text[] NOT NULL,
  encrypted_tokens text NOT NULL,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'revoked')),
  connected_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT calendar_connections_user_provider_unique UNIQUE (user_id, provider)
);

GRANT SELECT, INSERT, UPDATE ON calendar_connections TO kyron_app;

ALTER TABLE calendar_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_connections FORCE ROW LEVEL SECURITY;

CREATE POLICY calendar_connections_owner_all ON calendar_connections
  FOR ALL TO kyron_app
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));
