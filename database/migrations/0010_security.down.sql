-- Reverse of 0010_security.
CREATE OR REPLACE FUNCTION app_claim_email_messages(p_limit integer, p_now timestamptz)
RETURNS TABLE (id uuid, organization_id uuid, from_name text, to_addresses text[], cc_addresses text[], reply_to text,
               subject text, body_text text, attempts integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_messages m SET status = 'sending', attempts = m.attempts + 1
   WHERE m.id IN (SELECT e.id FROM email_messages e WHERE e.status = 'queued' AND (e.attempts = 0 OR e.next_attempt_at <= p_now)
                   ORDER BY e.next_attempt_at FOR UPDATE SKIP LOCKED LIMIT p_limit)
  RETURNING m.id, m.organization_id, (SELECT o.display_name FROM organizations o WHERE o.id = m.organization_id),
            m.to_addresses, m.cc_addresses, m.reply_to, m.subject, m.body_text, m.attempts
$$;
DROP FUNCTION app_queue_system_email(uuid, text, text, text, text, uuid);
DELETE FROM email_messages WHERE organization_id IS NULL;
ALTER TABLE email_messages ALTER COLUMN organization_id SET NOT NULL;
DROP TABLE password_resets;
DROP FUNCTION app_password_reset_guard();
ALTER TABLE users
  DROP COLUMN password_changed_at,
  DROP COLUMN locked_until,
  DROP COLUMN failed_login_count;
