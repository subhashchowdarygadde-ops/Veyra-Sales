-- Phase 7b security hardening (docs/security/SECURITY_REVIEW.md).
-- 1. Per-account sign-in lockout: failed attempts are counted on the user; after too many in a row
--    the account refuses passwords until locked_until, whatever the caller's IP address.
-- 2. Password changes: password_changed_at records when, so sessions and reset links older than
--    the change can be refused.
-- 3. Password reset by emailed one-time link: only the SHA-256 hash of the link's token is stored;
--    a link works once and expires (the API uses 30 minutes).

ALTER TABLE users
  ADD COLUMN failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN password_changed_at timestamptz;

CREATE TABLE password_resets (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  ip          inet,
  CHECK (expires_at > created_at)
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id, created_at);

-- A reset link can be used once: used_at is set once and never cleared, and nothing else changes.
CREATE FUNCTION app_password_reset_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'password reset link already used' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.token_hash <> OLD.token_hash
     OR NEW.created_at <> OLD.created_at OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'password reset links are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER password_resets_guard BEFORE UPDATE ON password_resets
  FOR EACH ROW EXECUTE FUNCTION app_password_reset_guard();

-- Like users and sessions, reset links belong to the global identity, not to an organization,
-- and are only reached without a tenant (withoutTenant). The app role gets no DELETE.
GRANT SELECT, INSERT ON password_resets TO veyra_app;
GRANT UPDATE (used_at) ON password_resets TO veyra_app;

-- System emails (password reset, account lockout notice) belong to no organization. They use the
-- same queue and delivery worker as business emails, with organization_id NULL: row-level
-- security already hides such rows from every tenant, and only this SECURITY DEFINER function can
-- insert them. The sender name of a system email is "VEYRA Sales".
ALTER TABLE email_messages ALTER COLUMN organization_id DROP NOT NULL;

CREATE FUNCTION app_queue_system_email(p_id uuid, p_to text, p_subject text, p_body text, p_related_type text, p_related_id uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO email_messages (id, organization_id, to_addresses, subject, body_text, related_type, related_id)
  VALUES (p_id, NULL, ARRAY[p_to], p_subject, p_body, p_related_type, p_related_id)
$$;

CREATE OR REPLACE FUNCTION app_claim_email_messages(p_limit integer, p_now timestamptz)
RETURNS TABLE (id uuid, organization_id uuid, from_name text, to_addresses text[], cc_addresses text[], reply_to text,
               subject text, body_text text, attempts integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_messages m SET status = 'sending', attempts = m.attempts + 1
   WHERE m.id IN (SELECT e.id FROM email_messages e WHERE e.status = 'queued' AND (e.attempts = 0 OR e.next_attempt_at <= p_now)
                   ORDER BY e.next_attempt_at FOR UPDATE SKIP LOCKED LIMIT p_limit)
  RETURNING m.id, m.organization_id,
            coalesce((SELECT o.display_name FROM organizations o WHERE o.id = m.organization_id), 'VEYRA Sales'),
            m.to_addresses, m.cc_addresses, m.reply_to, m.subject, m.body_text, m.attempts
$$;

REVOKE ALL ON FUNCTION app_queue_system_email(uuid, text, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_queue_system_email(uuid, text, text, text, text, uuid) TO veyra_app;
