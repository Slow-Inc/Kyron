-- #148 (item 2): enforce case-insensitive email uniqueness at the database level.
-- If accounts whose email differs only in letter case already exist, merge newer duplicates
-- into the oldest account (matching findUserByEmail's rule) before adding the unique index.

ALTER TABLE document_revisions DISABLE TRIGGER document_revisions_immutability_trg;
ALTER TABLE decisions DISABLE TRIGGER decisions_immutability_trg;

DO $$
DECLARE
  dup_group RECORD;
  dup_user RECORD;
  keeper_id text;
BEGIN
  FOR dup_group IN
    SELECT lower(email) AS normalized_email
    FROM users
    GROUP BY lower(email)
    HAVING count(*) > 1
  LOOP
    SELECT id INTO keeper_id
    FROM users
    WHERE lower(email) = dup_group.normalized_email
    ORDER BY created_at ASC, id ASC
    LIMIT 1;

    FOR dup_user IN
      SELECT id
      FROM users
      WHERE lower(email) = dup_group.normalized_email
        AND id <> keeper_id
      ORDER BY created_at ASC, id ASC
    LOOP
      -- Project memberships: preserve active access and highest role when both rows exist.
      UPDATE project_memberships keeper_pm
      SET role = CASE
            WHEN keeper_pm.revoked_at IS NOT NULL AND dup_pm.revoked_at IS NULL THEN dup_pm.role
            WHEN keeper_pm.revoked_at IS NULL AND dup_pm.revoked_at IS NULL THEN
              CASE LEAST(
                CASE keeper_pm.role WHEN 'owner' THEN 1 WHEN 'maintainer' THEN 2 WHEN 'member' THEN 3 ELSE 4 END,
                CASE dup_pm.role WHEN 'owner' THEN 1 WHEN 'maintainer' THEN 2 WHEN 'member' THEN 3 ELSE 4 END
              )
                WHEN 1 THEN 'owner'
                WHEN 2 THEN 'maintainer'
                WHEN 3 THEN 'member'
                ELSE 'viewer'
              END
            ELSE keeper_pm.role
          END,
          revoked_at = CASE
            WHEN keeper_pm.revoked_at IS NULL OR dup_pm.revoked_at IS NULL THEN NULL
            ELSE keeper_pm.revoked_at
          END
      FROM project_memberships dup_pm
      WHERE keeper_pm.user_id = keeper_id
        AND dup_pm.user_id = dup_user.id
        AND keeper_pm.project_id = dup_pm.project_id;

      DELETE FROM project_memberships dup_pm
      USING project_memberships keeper_pm
      WHERE dup_pm.user_id = dup_user.id
        AND keeper_pm.user_id = keeper_id
        AND dup_pm.project_id = keeper_pm.project_id;

      UPDATE project_memberships SET user_id = keeper_id WHERE user_id = dup_user.id;

      -- Calendar connections: unique on (user_id, provider); preserve an active connection over a revoked one.
      UPDATE calendar_connections keeper_cc
      SET account_email = dup_cc.account_email,
          scopes = dup_cc.scopes,
          encrypted_tokens = dup_cc.encrypted_tokens,
          status = dup_cc.status,
          connected_at = dup_cc.connected_at,
          revoked_at = dup_cc.revoked_at
      FROM calendar_connections dup_cc
      WHERE keeper_cc.user_id = keeper_id
        AND dup_cc.user_id = dup_user.id
        AND keeper_cc.provider = dup_cc.provider
        AND keeper_cc.status <> 'connected'
        AND dup_cc.status = 'connected';

      DELETE FROM calendar_connections dup_cc
      USING calendar_connections keeper_cc
      WHERE dup_cc.user_id = dup_user.id
        AND keeper_cc.user_id = keeper_id
        AND dup_cc.provider = keeper_cc.provider;

      UPDATE calendar_connections SET user_id = keeper_id WHERE user_id = dup_user.id;

      -- Discord link codes: primary key on user_id.
      DELETE FROM discord_link_codes
      WHERE user_id = dup_user.id
        AND EXISTS (SELECT 1 FROM discord_link_codes WHERE user_id = keeper_id);

      UPDATE discord_link_codes SET user_id = keeper_id WHERE user_id = dup_user.id;

      -- Re-point remaining foreign keys to the oldest account.
      UPDATE user_identities SET user_id = keeper_id WHERE user_id = dup_user.id;
      UPDATE features SET owner_id = keeper_id WHERE owner_id = dup_user.id;
      UPDATE tasks SET owner_id = keeper_id WHERE owner_id = dup_user.id;
      UPDATE api_plans SET owner_id = keeper_id WHERE owner_id = dup_user.id;
      UPDATE audit_events SET actor_user_id = keeper_id WHERE actor_user_id = dup_user.id;
      UPDATE documents SET created_by = keeper_id WHERE created_by = dup_user.id;
      UPDATE document_revisions SET uploaded_by = keeper_id WHERE uploaded_by = dup_user.id;
      UPDATE decisions SET reviewer_id = keeper_id WHERE reviewer_id = dup_user.id;
      UPDATE decisions SET created_by = keeper_id WHERE created_by = dup_user.id;
      UPDATE scheduling_requests SET organizer_id = keeper_id WHERE organizer_id = dup_user.id;
      UPDATE scheduling_requests
      SET participant_ids = (
        SELECT array_agg(DISTINCT CASE WHEN p = dup_user.id THEN keeper_id ELSE p END)
        FROM unnest(participant_ids) AS p
      )
      WHERE dup_user.id = ANY(participant_ids);

      -- Scheduling responses: unique on (request_id, request_version, actor_user_id).
      DELETE FROM scheduling_responses dup_sr
      USING scheduling_responses keeper_sr
      WHERE dup_sr.actor_user_id = dup_user.id
        AND keeper_sr.actor_user_id = keeper_id
        AND dup_sr.request_id = keeper_sr.request_id
        AND dup_sr.request_version = keeper_sr.request_version;

      UPDATE scheduling_responses SET actor_user_id = keeper_id WHERE actor_user_id = dup_user.id;
      UPDATE scheduling_deliveries SET recipient_user_id = keeper_id WHERE recipient_user_id = dup_user.id;
      UPDATE meetings SET host_user_id = keeper_id WHERE host_user_id = dup_user.id;
      UPDATE meetings
      SET expected_participant_ids = (
        SELECT array_agg(DISTINCT CASE WHEN p = dup_user.id THEN keeper_id ELSE p END)
        FROM unnest(expected_participant_ids) AS p
      )
      WHERE dup_user.id = ANY(expected_participant_ids);
      UPDATE meeting_consent_events SET actor_user_id = keeper_id WHERE actor_user_id = dup_user.id;
      UPDATE meeting_tracks SET speaker_user_id = keeper_id WHERE speaker_user_id = dup_user.id;
      UPDATE meeting_transcript_segments SET speaker_user_id = keeper_id WHERE speaker_user_id = dup_user.id;
      UPDATE meeting_transcript_segments SET created_by = keeper_id WHERE created_by = dup_user.id;
      UPDATE meeting_minutes SET reviewer_id = keeper_id WHERE reviewer_id = dup_user.id;
      UPDATE meeting_minutes SET created_by = keeper_id WHERE created_by = dup_user.id;

      DELETE FROM users WHERE id = dup_user.id;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE document_revisions ENABLE TRIGGER document_revisions_immutability_trg;
ALTER TABLE decisions ENABLE TRIGGER decisions_immutability_trg;

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx ON users (lower(email));
