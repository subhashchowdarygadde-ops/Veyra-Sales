-- 0001 platform: identity references, organizations (tenants), membership, roles & permissions,
-- teams, GST registrations, audit log, outbox, idempotency.
-- Conventions: docs/database/conventions.md. Tenant isolation: ADR-0003.

CREATE EXTENSION IF NOT EXISTS citext;

-- Application role used by the API and worker. It owns nothing and cannot bypass RLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veyra_app') THEN
    CREATE ROLE veyra_app LOGIN NOBYPASSRLS;
  END IF;
END $$;

-- Helper: current tenant from the transaction-local setting. NULL when not set.
CREATE FUNCTION app_current_org() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------- users (global identity refs)
-- A platform user. Not tenant-owned: one user can belong to many organizations.
-- identity_provider/external_subject allow linking to VEYRA Hub identities later.
CREATE TABLE users (
  id                uuid PRIMARY KEY,
  email             citext NOT NULL UNIQUE,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  password_hash     text,
  email_verified_at timestamptz,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  identity_provider text NOT NULL DEFAULT 'local',
  external_subject  text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_provider, external_subject)
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- organizations (tenants)
CREATE TABLE organizations (
  id               uuid PRIMARY KEY,
  slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,48}$'),
  legal_name       text NOT NULL CHECK (length(legal_name) BETWEEN 1 AND 200),
  display_name     text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  country          char(2) NOT NULL DEFAULT 'IN',
  timezone         text NOT NULL DEFAULT 'Asia/Kolkata',
  default_currency char(3) NOT NULL DEFAULT 'INR',
  fy_start_month   smallint NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- sessions (global)
CREATE TABLE sessions (
  id            uuid PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,
  active_org_id uuid REFERENCES organizations(id),
  ip            inet,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- ---------------------------------------------------------------- membership
CREATE TABLE organization_members (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  joined_at       timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  UNIQUE (organization_id, user_id),
  UNIQUE (organization_id, id)
);
CREATE INDEX organization_members_user_idx ON organization_members (user_id);
CREATE TRIGGER organization_members_updated_at BEFORE UPDATE ON organization_members FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- permissions (global catalogue)
CREATE TABLE permissions (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z_]+:[a-z_]+$'),
  description text NOT NULL,
  scoped      boolean NOT NULL DEFAULT false -- true: grants carry own/team/all record scope
);

-- ---------------------------------------------------------------- roles (per tenant)
CREATE TABLE roles (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  key             text NOT NULL CHECK (key ~ '^[a-z0-9_]{2,48}$'),
  name            text NOT NULL,
  description     text NOT NULL DEFAULT '',
  is_system       boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  UNIQUE (organization_id, key),
  UNIQUE (organization_id, id)
);
CREATE TRIGGER roles_updated_at BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE role_permissions (
  organization_id uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission_key  text NOT NULL REFERENCES permissions(key),
  scope           text CHECK (scope IN ('own', 'team', 'all')),
  PRIMARY KEY (role_id, permission_key),
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX role_permissions_org_idx ON role_permissions (organization_id);

CREATE TABLE member_roles (
  organization_id uuid NOT NULL,
  member_id       uuid NOT NULL,
  role_id         uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, role_id),
  FOREIGN KEY (organization_id, member_id) REFERENCES organization_members (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX member_roles_org_idx ON member_roles (organization_id);

-- ---------------------------------------------------------------- invitations
CREATE TABLE invitations (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  email           citext NOT NULL,
  role_id         uuid NOT NULL,
  token_hash      bytea NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  accepted_at     timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  FOREIGN KEY (organization_id, role_id) REFERENCES roles (organization_id, id)
);
CREATE INDEX invitations_org_idx ON invitations (organization_id);
CREATE UNIQUE INDEX invitations_one_open_per_email ON invitations (organization_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- ---------------------------------------------------------------- teams
CREATE TABLE teams (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  UNIQUE (organization_id, name),
  UNIQUE (organization_id, id)
);
CREATE TRIGGER teams_updated_at BEFORE UPDATE ON teams FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE team_members (
  organization_id uuid NOT NULL,
  team_id         uuid NOT NULL,
  member_id       uuid NOT NULL,
  is_manager      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (team_id, member_id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, member_id) REFERENCES organization_members (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX team_members_member_idx ON team_members (organization_id, member_id);

-- ---------------------------------------------------------------- GST registrations
-- An organization may hold one GSTIN per state. Invoices are issued under one registration.
CREATE TABLE gst_registrations (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id),
  gstin            char(15) NOT NULL CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  state_code       char(2) NOT NULL,
  legal_name       text NOT NULL,
  trade_name       text,
  address_line1    text NOT NULL,
  address_line2    text,
  city             text NOT NULL,
  postal_code      text NOT NULL CHECK (postal_code ~ '^[1-9][0-9]{5}$'),
  is_default       boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_by       uuid REFERENCES users(id),
  CHECK (substr(gstin, 1, 2) = state_code),
  UNIQUE (organization_id, gstin),
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX gst_registrations_one_default ON gst_registrations (organization_id) WHERE is_default;
CREATE TRIGGER gst_registrations_updated_at BEFORE UPDATE ON gst_registrations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- audit log (append-only)
CREATE TABLE audit_logs (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_type      text NOT NULL CHECK (actor_type IN ('user', 'service', 'api_key', 'portal_customer', 'system')),
  actor_id        uuid,
  action          text NOT NULL,
  entity_type     text NOT NULL,
  entity_id       uuid,
  changes         jsonb,
  reason          text,
  request_id      text,
  ip              inet,
  user_agent      text,
  source_app      text NOT NULL DEFAULT 'veyra-sales'
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (organization_id, entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_logs_time_idx ON audit_logs (organization_id, occurred_at DESC);

CREATE FUNCTION audit_logs_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

-- ---------------------------------------------------------------- outbox (ADR-0005)
CREATE TABLE outbox_events (
  id              uuid PRIMARY KEY,               -- = event_id in the envelope
  organization_id uuid NOT NULL REFERENCES organizations(id),
  event_type      text NOT NULL,
  event_version   integer NOT NULL DEFAULT 1,
  subject_type    text NOT NULL,
  subject_id      uuid,
  actor_type      text,
  actor_id        uuid,
  correlation_id  text,
  payload         jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text
);
CREATE INDEX outbox_unpublished_idx ON outbox_events (occurred_at) WHERE published_at IS NULL;

-- ---------------------------------------------------------------- idempotency keys
CREATE TABLE idempotency_keys (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  key             text NOT NULL,
  principal_id    uuid NOT NULL,
  request_hash    text NOT NULL,
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id, key)
);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organization_members', 'roles', 'role_permissions', 'member_roles', 'invitations',
                           'teams', 'team_members', 'gst_registrations', 'audit_logs', 'outbox_events', 'idempotency_keys']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations USING (id = app_current_org()) WITH CHECK (id = app_current_org());

-- Cross-tenant lookups the app legitimately needs before a tenant is chosen, exposed as narrow
-- SECURITY DEFINER functions instead of opening the tables.
CREATE FUNCTION app_user_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, member_id uuid, slug text, display_name text, member_status text, org_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, m.id, o.slug, o.display_name, m.status, o.status
  FROM organization_members m JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id
  ORDER BY o.display_name
$$;

-- Resolve an invitation by token hash (the invitee has no tenant context yet).
CREATE FUNCTION app_find_invitation(p_token_hash bytea)
RETURNS TABLE (id uuid, organization_id uuid, email citext, expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i.organization_id, i.email, i.expires_at, i.accepted_at, i.revoked_at
  FROM invitations i WHERE i.token_hash = p_token_hash
$$;

CREATE FUNCTION app_slug_taken(p_slug text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM organizations WHERE slug = p_slug)
$$;

-- ---------------------------------------------------------------- grants
GRANT USAGE ON SCHEMA public TO veyra_app;
GRANT SELECT, INSERT, UPDATE ON users, organizations, sessions, organization_members, roles, invitations,
  teams, gst_registrations, outbox_events, idempotency_keys TO veyra_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON role_permissions, member_roles, team_members TO veyra_app;
GRANT DELETE ON teams, roles, idempotency_keys TO veyra_app;
GRANT SELECT ON permissions TO veyra_app;
GRANT SELECT, INSERT ON audit_logs TO veyra_app;
REVOKE ALL ON FUNCTION app_user_memberships(uuid), app_find_invitation(bytea), app_slug_taken(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_memberships(uuid), app_find_invitation(bytea), app_slug_taken(text), app_current_org() TO veyra_app;

-- ---------------------------------------------------------------- permission catalogue
INSERT INTO permissions (key, description, scoped) VALUES
  ('org:read', 'View organization profile and settings', false),
  ('org:manage', 'Change organization profile, GST registrations and settings', false),
  ('member:read', 'View users in the organization', false),
  ('member:invite', 'Invite users', false),
  ('member:manage', 'Change user roles, disable users', false),
  ('role:read', 'View roles and permissions', false),
  ('role:manage', 'Create and edit custom roles', false),
  ('team:read', 'View teams', false),
  ('team:manage', 'Create and edit teams and team membership', false),
  ('audit:read', 'View the audit log', false),
  ('lead:read', 'View leads', true),
  ('lead:write', 'Create and edit leads', true),
  ('lead:delete', 'Archive or delete leads', true),
  ('lead:convert', 'Convert leads', true),
  ('company:read', 'View companies', true),
  ('company:write', 'Create and edit companies', true),
  ('contact:read', 'View contacts', true),
  ('contact:write', 'Create and edit contacts', true),
  ('deal:read', 'View deals', true),
  ('deal:write', 'Create, edit and move deals', true),
  ('activity:read', 'View activities', true),
  ('activity:write', 'Create and edit activities', true),
  ('pipeline:manage', 'Configure pipelines and stages', false),
  ('product:read', 'View products and services', false),
  ('product:write', 'Create and edit products and services', false),
  ('product:read_cost', 'View product cost prices', false),
  ('tax:manage', 'Configure tax categories and rates', false),
  ('quotation:read', 'View quotations', true),
  ('quotation:write', 'Create and edit draft quotations', true),
  ('quotation:send', 'Send quotations and record customer responses', true),
  ('sales_order:read', 'View sales orders', true),
  ('sales_order:write', 'Create and edit sales orders', true),
  ('invoice:read', 'View invoices', true),
  ('invoice:write', 'Create and edit draft invoices', true),
  ('invoice:issue', 'Issue (finalize) invoices', true),
  ('invoice:void', 'Void invoices', false),
  ('payment:read', 'View payments', false),
  ('payment:record', 'Record and allocate payments', false),
  ('payment:reverse', 'Reverse payments and record refunds', false),
  ('credit_note:read', 'View credit and debit notes', false),
  ('credit_note:write', 'Create and issue credit and debit notes', false),
  ('receivable:read', 'View receivables, ageing and statements', false),
  ('report:read', 'View reports and dashboards', false),
  ('billing_settings:manage', 'Configure numbering, templates and payment methods', false),
  ('integration:manage', 'Manage API keys and webhooks', false);
