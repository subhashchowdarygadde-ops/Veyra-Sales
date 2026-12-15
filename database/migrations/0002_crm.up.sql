-- 0002 CRM: companies, addresses, contacts, leads, tags, pipelines, stages, deals,
-- stage history, activities (incl. notes), per-org record numbering.
-- Record ownership: owner_member_id drives own/team/all record scope (see authorization.ts).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

INSERT INTO permissions (key, description, scoped) VALUES
  ('crm:export', 'Export CRM records to CSV', false),
  ('crm:import', 'Import leads from CSV', false);

-- Human-readable record numbers per organization (LD-00001, DL-00001).
CREATE TABLE record_sequences (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  entity          text NOT NULL,
  next_value      bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (organization_id, entity)
);

-- ---------------------------------------------------------------- companies (customer accounts)
-- A customer organization in the CRM. Not a tenant: tenants are `organizations`.
CREATE TABLE companies (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  legal_name         text,
  website            text,
  domain             text,                       -- normalised from website/emails, for duplicate detection
  industry           text,
  company_size       text CHECK (company_size IN ('1-10','11-50','51-200','201-500','501-1000','1000+')),
  gst_treatment      text NOT NULL DEFAULT 'unregistered'
                       CHECK (gst_treatment IN ('registered','unregistered','composition','sez','overseas','consumer')),
  gstin              char(15) CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  pan                char(10) CHECK (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  country            char(2) NOT NULL DEFAULT 'IN',
  state_code         char(2),
  account_type       text NOT NULL DEFAULT 'prospect' CHECK (account_type IN ('prospect','customer','partner','other')),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  payment_terms_days integer CHECK (payment_terms_days BETWEEN 0 AND 365),
  credit_limit       numeric(18,2) CHECK (credit_limit >= 0),
  description        text,
  owner_member_id    uuid NOT NULL,
  archived_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id),
  updated_by         uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  CHECK (gstin IS NULL OR state_code = substr(gstin, 1, 2)),
  CHECK (gst_treatment <> 'registered' OR gstin IS NOT NULL)
);
CREATE UNIQUE INDEX companies_gstin_uniq ON companies (organization_id, gstin) WHERE gstin IS NOT NULL AND archived_at IS NULL;
CREATE INDEX companies_owner_idx ON companies (organization_id, owner_member_id);
CREATE INDEX companies_domain_idx ON companies (organization_id, domain);
CREATE INDEX companies_name_trgm ON companies USING gin (lower(name) gin_trgm_ops);
CREATE TRIGGER companies_updated_at BEFORE UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE addresses (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id      uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('billing','shipping','other')),
  line1           text NOT NULL,
  line2           text,
  city            text NOT NULL,
  state_code      char(2),
  postal_code     text,
  country         char(2) NOT NULL DEFAULT 'IN',
  is_default      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id) ON DELETE CASCADE,
  CHECK (country <> 'IN' OR state_code IS NOT NULL)
);
CREATE UNIQUE INDEX addresses_one_default ON addresses (company_id, kind) WHERE is_default;
CREATE TRIGGER addresses_updated_at BEFORE UPDATE ON addresses FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- contacts
CREATE TABLE contacts (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id      uuid,
  first_name      text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 100),
  last_name       text,
  email           citext,
  phone           text,
  job_title       text,
  department      text,
  linkedin_url    text,
  is_primary      boolean NOT NULL DEFAULT false,
  description     text,
  owner_member_id uuid NOT NULL,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id)
);
CREATE UNIQUE INDEX contacts_email_uniq ON contacts (organization_id, email) WHERE email IS NOT NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX contacts_one_primary ON contacts (company_id) WHERE is_primary AND archived_at IS NULL;
CREATE INDEX contacts_company_idx ON contacts (organization_id, company_id);
CREATE INDEX contacts_owner_idx ON contacts (organization_id, owner_member_id);
CREATE INDEX contacts_phone_idx ON contacts (organization_id, phone);
CREATE TRIGGER contacts_updated_at BEFORE UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- pipelines & stages
CREATE TABLE pipelines (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  is_default      boolean NOT NULL DEFAULT false,
  position        integer NOT NULL DEFAULT 0,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);
CREATE UNIQUE INDEX pipelines_one_default ON pipelines (organization_id) WHERE is_default;
CREATE TRIGGER pipelines_updated_at BEFORE UPDATE ON pipelines FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE pipeline_stages (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  pipeline_id     uuid NOT NULL,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  position        integer NOT NULL,
  probability     numeric(5,2) NOT NULL CHECK (probability BETWEEN 0 AND 100),
  kind            text NOT NULL DEFAULT 'open' CHECK (kind IN ('open','won','lost')),
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, pipeline_id, id),
  FOREIGN KEY (organization_id, pipeline_id) REFERENCES pipelines (organization_id, id),
  CHECK (kind <> 'won' OR probability = 100),
  CHECK (kind <> 'lost' OR probability = 0)
);
CREATE INDEX pipeline_stages_pipeline_idx ON pipeline_stages (pipeline_id, position);
CREATE TRIGGER pipeline_stages_updated_at BEFORE UPDATE ON pipeline_stages FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- leads
CREATE TABLE leads (
  id                   uuid PRIMARY KEY,
  organization_id      uuid NOT NULL REFERENCES organizations(id),
  number               text NOT NULL,
  first_name           text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 100),
  last_name            text,
  company_name         text,
  email                citext,
  phone                text,
  alternate_phone      text,
  job_title            text,
  website              text,
  source               text,
  status               text NOT NULL DEFAULT 'new'
                         CHECK (status IN ('new','contacted','qualified','unqualified','converted','lost')),
  industry             text,
  company_size         text CHECK (company_size IN ('1-10','11-50','51-200','201-500','501-1000','1000+')),
  country              char(2) DEFAULT 'IN',
  state_code           char(2),
  city                 text,
  description          text,
  score                integer NOT NULL DEFAULT 0,
  lost_reason          text,
  last_contacted_at    timestamptz,
  next_follow_up_at    timestamptz,
  owner_member_id      uuid NOT NULL,
  converted_at         timestamptz,
  converted_company_id uuid,
  converted_contact_id uuid,
  converted_deal_id    uuid,
  archived_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES users(id),
  updated_by           uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  FOREIGN KEY (organization_id, converted_company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, converted_contact_id) REFERENCES contacts (organization_id, id),
  CHECK ((status = 'converted') = (converted_at IS NOT NULL)),
  CHECK (status <> 'lost' OR lost_reason IS NOT NULL)
);
CREATE INDEX leads_owner_idx ON leads (organization_id, owner_member_id);
CREATE INDEX leads_status_idx ON leads (organization_id, status);
CREATE INDEX leads_email_idx ON leads (organization_id, email);
CREATE INDEX leads_followup_idx ON leads (organization_id, next_follow_up_at) WHERE archived_at IS NULL;
CREATE TRIGGER leads_updated_at BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- deals
CREATE TABLE deals (
  id                  uuid PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id),
  number              text NOT NULL,
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  company_id          uuid NOT NULL,
  primary_contact_id  uuid,
  pipeline_id         uuid NOT NULL,
  stage_id            uuid NOT NULL,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  value               numeric(18,2) NOT NULL DEFAULT 0 CHECK (value >= 0),
  currency            char(3) NOT NULL DEFAULT 'INR',
  expected_close_date date,
  source              text,
  description         text,
  competitor          text,
  lost_reason         text,
  won_at              timestamptz,
  lost_at             timestamptz,
  lead_id             uuid,
  owner_member_id     uuid NOT NULL,
  stage_entered_at    timestamptz NOT NULL DEFAULT now(),
  archived_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, primary_contact_id) REFERENCES contacts (organization_id, id),
  FOREIGN KEY (organization_id, pipeline_id, stage_id) REFERENCES pipeline_stages (organization_id, pipeline_id, id),
  FOREIGN KEY (organization_id, lead_id) REFERENCES leads (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  CHECK (status <> 'lost' OR lost_reason IS NOT NULL),
  CHECK ((status = 'won') = (won_at IS NOT NULL)),
  CHECK ((status = 'lost') = (lost_at IS NOT NULL))
);
CREATE INDEX deals_pipeline_idx ON deals (organization_id, pipeline_id, stage_id) WHERE archived_at IS NULL;
CREATE INDEX deals_owner_idx ON deals (organization_id, owner_member_id);
CREATE INDEX deals_company_idx ON deals (organization_id, company_id);
CREATE TRIGGER deals_updated_at BEFORE UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE leads ADD FOREIGN KEY (organization_id, converted_deal_id) REFERENCES deals (organization_id, id);

CREATE TABLE deal_stage_history (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  deal_id         uuid NOT NULL,
  from_stage_id   uuid,
  to_stage_id     uuid NOT NULL,
  changed_by      uuid REFERENCES users(id),
  changed_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, deal_id) REFERENCES deals (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX deal_stage_history_deal_idx ON deal_stage_history (deal_id, changed_at);

-- ---------------------------------------------------------------- activities (tasks, calls, meetings, follow-ups, notes)
CREATE TABLE activities (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id),
  type               text NOT NULL CHECK (type IN ('task','call','meeting','follow_up','note')),
  title              text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description        text,
  due_at             timestamptz,
  priority           text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  outcome            text,
  reminder_at        timestamptz,
  completed_at       timestamptz,
  assigned_member_id uuid NOT NULL,
  lead_id            uuid,
  contact_id         uuid,
  company_id         uuid,
  deal_id            uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id),
  updated_by         uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, assigned_member_id) REFERENCES organization_members (organization_id, id),
  FOREIGN KEY (organization_id, lead_id) REFERENCES leads (organization_id, id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, deal_id) REFERENCES deals (organization_id, id),
  -- Activities always have context: no orphan tasks.
  CHECK (num_nonnulls(lead_id, contact_id, company_id, deal_id) >= 1),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
CREATE INDEX activities_assigned_idx ON activities (organization_id, assigned_member_id, status, due_at);
CREATE INDEX activities_lead_idx ON activities (lead_id);
CREATE INDEX activities_contact_idx ON activities (contact_id);
CREATE INDEX activities_company_idx ON activities (company_id);
CREATE INDEX activities_deal_idx ON activities (deal_id);
CREATE TRIGGER activities_updated_at BEFORE UPDATE ON activities FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- tags
CREATE TABLE tags (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            citext NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  UNIQUE (organization_id, name),
  UNIQUE (organization_id, id)
);
CREATE TABLE entity_tags (
  organization_id uuid NOT NULL,
  tag_id          uuid NOT NULL,
  entity_type     text NOT NULL CHECK (entity_type IN ('lead','contact','company','deal')),
  entity_id       uuid NOT NULL,
  PRIMARY KEY (tag_id, entity_type, entity_id),
  FOREIGN KEY (organization_id, tag_id) REFERENCES tags (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX entity_tags_entity_idx ON entity_tags (organization_id, entity_type, entity_id);

-- ---------------------------------------------------------------- RLS + grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['record_sequences','companies','addresses','contacts','pipelines','pipeline_stages','leads',
                           'deals','deal_stage_history','activities','tags','entity_tags']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO veyra_app', t);
  END LOOP;
END $$;
GRANT DELETE ON addresses, entity_tags TO veyra_app;
