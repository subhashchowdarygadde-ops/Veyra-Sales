-- Reverse of 0012_access_control.
DROP FUNCTION app_claim_email_messages(integer, timestamptz);
CREATE FUNCTION app_claim_email_messages(p_limit integer, p_now timestamptz)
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
REVOKE ALL ON FUNCTION app_claim_email_messages(integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_claim_email_messages(integer, timestamptz) TO veyra_app;
ALTER TABLE email_messages DROP COLUMN body_html;

DROP INDEX invitations_list_idx;
ALTER TABLE invitations
  DROP CONSTRAINT invitations_accepted_member_fk,
  DROP COLUMN personal_message,
  DROP COLUMN accepted_member_id,
  DROP COLUMN revoked_by,
  DROP COLUMN last_sent_at,
  DROP COLUMN send_count,
  DROP COLUMN batch_id,
  DROP COLUMN name;

DELETE FROM role_permissions
 WHERE permission_key IN ('dashboard:read', 'report:export', 'lead:assign', 'company:assign', 'contact:assign',
                          'deal:assign', 'activity:assign', 'quotation:assign', 'invoice:assign');
DELETE FROM permissions
 WHERE key IN ('dashboard:read', 'report:export', 'lead:assign', 'company:assign', 'contact:assign',
               'deal:assign', 'activity:assign', 'quotation:assign', 'invoice:assign');

DROP INDEX roles_name_unique;
ALTER TABLE roles DROP CONSTRAINT roles_system_active;
-- Seeded roles become locked again. Inactive roles come back as active (0001 had no status).
UPDATE roles SET is_system = true WHERE template_key IS NOT NULL AND template_key = key;
ALTER TABLE roles DROP COLUMN template_key, DROP COLUMN status;

ALTER TABLE users DROP COLUMN last_login_at;
