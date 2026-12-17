-- 0012 access control: organization-managed roles, module permissions, bulk invitations.
-- Design: docs/security/ACCESS_CONTROL.md. Builds on 0001 (users are global identities, memberships
-- and roles belong to an organization, row-level security keeps tenants apart).

-- ---------------------------------------------------------------- users
-- Last successful sign-in, shown on Users & Access. Set by the local auth provider.
ALTER TABLE users ADD COLUMN last_login_at timestamptz;

-- ---------------------------------------------------------------- roles
-- Only Owner and Administrator stay locked (full access; they guarantee an organization can never
-- lock itself out). The other seeded roles become ordinary roles the organization can edit, and
-- remember the template they came from.
ALTER TABLE roles
  ADD COLUMN status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  ADD COLUMN template_key text CHECK (template_key ~ '^[a-z0-9_]{2,48}$');
UPDATE roles SET template_key = key WHERE is_system;
UPDATE roles SET is_system = false WHERE is_system AND key NOT IN ('owner', 'admin');
-- Locked roles cannot be deactivated.
ALTER TABLE roles ADD CONSTRAINT roles_system_active CHECK (NOT is_system OR status = 'active');
-- Role names are what people see, so they are unique within an organization (case-insensitive).
-- Seeded names are already distinct; a clash from earlier custom roles gets a numeric suffix first.
UPDATE roles r SET name = r.name || ' (' || d.n || ')'
  FROM (SELECT id, row_number() OVER (PARTITION BY organization_id, lower(name) ORDER BY is_system DESC, created_at, id) - 1 AS n
          FROM roles) d
 WHERE d.id = r.id AND d.n > 0;
CREATE UNIQUE INDEX roles_name_unique ON roles (organization_id, lower(name));

-- ---------------------------------------------------------------- new permissions
-- Each one is enforced by the API (see docs/security/ACCESS_CONTROL.md, "Permission catalogue").
INSERT INTO permissions (key, description, scoped) VALUES
  ('dashboard:read', 'View the dashboard', false),
  ('report:export', 'Download reports as CSV', false),
  ('lead:assign', 'Assign leads to other people', true),
  ('company:assign', 'Assign companies to other people', true),
  ('contact:assign', 'Assign contacts to other people', true),
  ('deal:assign', 'Assign deals to other people', true),
  ('activity:assign', 'Assign activities to other people', true),
  ('quotation:assign', 'Assign quotations to other people', true),
  ('invoice:assign', 'Assign invoices and subscriptions to other people', true);

-- Backfill so nobody loses access they had before this migration:
--   - everyone could open the dashboard;
--   - whoever could download reports had report:read;
--   - assigning a record to someone else was governed by the write permission and its scope.
INSERT INTO role_permissions (organization_id, role_id, permission_key, scope)
SELECT organization_id, id, 'dashboard:read', NULL FROM roles
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (organization_id, role_id, permission_key, scope)
SELECT organization_id, role_id, 'report:export', NULL FROM role_permissions WHERE permission_key = 'report:read'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (organization_id, role_id, permission_key, scope)
SELECT organization_id, role_id, split_part(permission_key, ':', 1) || ':assign', scope
  FROM role_permissions
 WHERE permission_key IN ('lead:write', 'company:write', 'contact:write', 'deal:write', 'activity:write',
                          'quotation:write', 'invoice:write')
ON CONFLICT DO NOTHING;
-- Locked full-access roles hold every permission.
INSERT INTO role_permissions (organization_id, role_id, permission_key, scope)
SELECT r.organization_id, r.id, p.key, CASE WHEN p.scoped THEN 'all' END
  FROM roles r CROSS JOIN permissions p
 WHERE r.is_system
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- invitations
-- One row per invited person. Status is derived: accepted, revoked, expired (expires_at passed) or
-- pending. A resend issues a new token (the old link stops working) and a new expiry.
ALTER TABLE invitations
  ADD COLUMN name               text CHECK (length(name) BETWEEN 1 AND 200),
  ADD COLUMN batch_id           uuid,
  ADD COLUMN send_count         integer NOT NULL DEFAULT 1 CHECK (send_count >= 1),
  ADD COLUMN last_sent_at       timestamptz,
  ADD COLUMN revoked_by         uuid REFERENCES users(id),
  ADD COLUMN accepted_member_id uuid,
  ADD COLUMN personal_message   text CHECK (length(personal_message) <= 1000);
UPDATE invitations SET last_sent_at = created_at;
ALTER TABLE invitations ALTER COLUMN last_sent_at SET NOT NULL;
ALTER TABLE invitations ALTER COLUMN last_sent_at SET DEFAULT now();
ALTER TABLE invitations
  ADD CONSTRAINT invitations_accepted_member_fk FOREIGN KEY (organization_id, accepted_member_id)
  REFERENCES organization_members (organization_id, id);
CREATE INDEX invitations_list_idx ON invitations (organization_id, created_at DESC, id DESC);
-- Invitations are never deleted (veyra_app has no DELETE on them): they are the access history.

-- ---------------------------------------------------------------- email: optional HTML part
ALTER TABLE email_messages ADD COLUMN body_html text;

DROP FUNCTION app_claim_email_messages(integer, timestamptz);
CREATE FUNCTION app_claim_email_messages(p_limit integer, p_now timestamptz)
RETURNS TABLE (id uuid, organization_id uuid, from_name text, to_addresses text[], cc_addresses text[], reply_to text,
               subject text, body_text text, body_html text, attempts integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_messages m SET status = 'sending', attempts = m.attempts + 1
   WHERE m.id IN (SELECT e.id FROM email_messages e WHERE e.status = 'queued' AND (e.attempts = 0 OR e.next_attempt_at <= p_now)
                   ORDER BY e.next_attempt_at FOR UPDATE SKIP LOCKED LIMIT p_limit)
  RETURNING m.id, m.organization_id,
            coalesce((SELECT o.display_name FROM organizations o WHERE o.id = m.organization_id), 'VEYRA Sales'),
            m.to_addresses, m.cc_addresses, m.reply_to, m.subject, m.body_text, m.body_html, m.attempts
$$;
REVOKE ALL ON FUNCTION app_claim_email_messages(integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_claim_email_messages(integer, timestamptz) TO veyra_app;
