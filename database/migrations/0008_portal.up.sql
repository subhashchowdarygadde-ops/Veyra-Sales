-- VEYRA Sales: customer portal (Phase 5d, ADR-0009).
-- A seller gives a customer contact access to the portal. The contact signs in with a one-time
-- link sent to their email address (no password is stored), and then sees their company's issued
-- invoices, quotations, payments, credit notes and statement. Only SHA-256 hashes of link and
-- session tokens are stored. Portal sessions are separate from staff sessions.

-- ---------------------------------------------------------------- access
CREATE TABLE portal_access (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id),
  company_id       uuid NOT NULL,
  contact_id       uuid NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  invited_at       timestamptz NOT NULL,
  invited_by       uuid REFERENCES users(id),
  last_invited_at  timestamptz NOT NULL,
  last_sign_in_at  timestamptz,
  revoked_at       timestamptz,
  revoked_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX portal_access_one_active ON portal_access (organization_id, contact_id) WHERE status = 'active';
CREATE INDEX portal_access_company_idx ON portal_access (organization_id, company_id);

-- Access never comes back to life and never moves to another contact or company: revoke and
-- invite again instead, so the history stays readable.
CREATE FUNCTION app_portal_access_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
     OR (OLD.status = 'revoked' AND NEW.status <> 'revoked') THEN
    RAISE EXCEPTION 'portal access % cannot be changed this way', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER portal_access_guard BEFORE UPDATE ON portal_access FOR EACH ROW EXECUTE FUNCTION app_portal_access_guard();

-- ---------------------------------------------------------------- one-time sign-in links
CREATE TABLE portal_link_tokens (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  access_id        uuid NOT NULL,
  token_hash       bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  purpose          text NOT NULL CHECK (purpose IN ('invite','sign_in')),
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL,
  FOREIGN KEY (organization_id, access_id) REFERENCES portal_access (organization_id, id),
  CHECK (expires_at > created_at)
);
CREATE INDEX portal_link_tokens_access_idx ON portal_link_tokens (organization_id, access_id, created_at);

-- A link is used once: used_at is set once and never cleared.
CREATE FUNCTION app_portal_link_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.used_at IS NOT NULL OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.access_id IS DISTINCT FROM OLD.access_id OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'portal sign-in links are used once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER portal_link_once BEFORE UPDATE ON portal_link_tokens FOR EACH ROW EXECUTE FUNCTION app_portal_link_once();

-- ---------------------------------------------------------------- sessions
CREATE TABLE portal_sessions (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  access_id        uuid NOT NULL,
  token_hash       bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  created_at       timestamptz NOT NULL,
  expires_at       timestamptz NOT NULL,
  last_seen_at     timestamptz NOT NULL,
  revoked_at       timestamptz,
  ip               text,
  user_agent       text,
  FOREIGN KEY (organization_id, access_id) REFERENCES portal_access (organization_id, id),
  CHECK (expires_at > created_at)
);
CREATE INDEX portal_sessions_access_idx ON portal_sessions (organization_id, access_id);

-- ---------------------------------------------------------------- quotation decisions from the portal
ALTER TABLE quotations DROP CONSTRAINT quotations_decision_channel_check;
ALTER TABLE quotations ADD CONSTRAINT quotations_decision_channel_check
  CHECK (decision_channel IN ('internal','customer_link','portal'));

-- ---------------------------------------------------------------- lookups without a tenant
-- The sign-in page and every portal request start without an organization. These functions map
-- an email address or a token hash to the organization and access; everything after runs with
-- row-level security for that organization.
CREATE FUNCTION app_portal_access_for_email(p_email citext)
RETURNS TABLE (organization_id uuid, access_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.organization_id, a.id FROM portal_access a JOIN contacts c ON c.id = a.contact_id
   WHERE a.status = 'active' AND c.email = p_email AND c.archived_at IS NULL
$$;
CREATE FUNCTION app_find_portal_link(p_hash bytea)
RETURNS TABLE (organization_id uuid, access_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.organization_id, t.access_id FROM portal_link_tokens t WHERE t.token_hash = p_hash
$$;
CREATE FUNCTION app_find_portal_session(p_hash bytea)
RETURNS TABLE (organization_id uuid, session_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.organization_id, s.id FROM portal_sessions s WHERE s.token_hash = p_hash
$$;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_portal_access_for_email(citext)','app_find_portal_link(bytea)','app_find_portal_session(bytea)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO veyra_app', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- RLS + grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['portal_access','portal_link_tokens','portal_sessions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO veyra_app', t);
  END LOOP;
  GRANT UPDATE (status, last_invited_at, last_sign_in_at, revoked_at, revoked_by) ON portal_access TO veyra_app;
  GRANT UPDATE (used_at) ON portal_link_tokens TO veyra_app;
  GRANT UPDATE (last_seen_at, revoked_at) ON portal_sessions TO veyra_app;
END $$;
