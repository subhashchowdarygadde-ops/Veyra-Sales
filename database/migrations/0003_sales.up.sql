-- 0003 Sales enablement: tax categories and effective-dated GST rates, product catalogue,
-- price lists, deal line items, quotations with immutable versions, sales orders,
-- per-organization sales settings and an email outbox (delivery arrives with notifications).
-- Money: amounts numeric(18,2), unit prices and quantities numeric(18,4), rates numeric(7,4).

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------- sales settings (one row per org)
CREATE TABLE sales_settings (
  organization_id          uuid PRIMARY KEY REFERENCES organizations(id),
  quotation_prefix         text NOT NULL DEFAULT 'QT' CHECK (quotation_prefix ~ '^[A-Z0-9]{1,5}$'),
  sales_order_prefix       text NOT NULL DEFAULT 'SO' CHECK (sales_order_prefix ~ '^[A-Z0-9]{1,5}$'),
  quotation_validity_days  integer NOT NULL DEFAULT 30 CHECK (quotation_validity_days BETWEEN 1 AND 365),
  default_terms            text,
  round_off_to_rupee       boolean NOT NULL DEFAULT true,
  sales_orders_enabled     boolean NOT NULL DEFAULT true,
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER sales_settings_updated_at BEFORE UPDATE ON sales_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- tax categories & rates
-- Rates are data, never code: each category has effective-dated rate rows that cannot overlap.
CREATE TABLE tax_categories (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind            text NOT NULL DEFAULT 'taxable' CHECK (kind IN ('taxable','exempt','nil_rated','non_gst')),
  description     text,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);
CREATE TRIGGER tax_categories_updated_at BEFORE UPDATE ON tax_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE tax_rates (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tax_category_id uuid NOT NULL,
  gst_rate        numeric(7,4) NOT NULL CHECK (gst_rate BETWEEN 0 AND 100),
  cess_rate       numeric(7,4) NOT NULL DEFAULT 0 CHECK (cess_rate BETWEEN 0 AND 100),
  effective_from  date NOT NULL,
  effective_to    date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, tax_category_id) REFERENCES tax_categories (organization_id, id),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  EXCLUDE USING gist (tax_category_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&)
);

-- ---------------------------------------------------------------- catalogue
CREATE TABLE product_categories (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            citext NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE TABLE products (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id),
  type             text NOT NULL CHECK (type IN ('goods','service')),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  sku              citext,
  description      text,
  category_id      uuid,
  unit             text NOT NULL DEFAULT 'NOS' CHECK (unit ~ '^[A-Z]{2,8}$'),
  hsn_sac          text CHECK (hsn_sac ~ '^[0-9]{4,8}$'),
  selling_price    numeric(18,4) NOT NULL CHECK (selling_price >= 0),
  cost_price       numeric(18,4) CHECK (cost_price >= 0),
  currency         char(3) NOT NULL DEFAULT 'INR',
  tax_category_id  uuid NOT NULL,
  discount_allowed boolean NOT NULL DEFAULT true,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_by       uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, category_id) REFERENCES product_categories (organization_id, id),
  FOREIGN KEY (organization_id, tax_category_id) REFERENCES tax_categories (organization_id, id)
);
CREATE UNIQUE INDEX products_sku_uniq ON products (organization_id, sku) WHERE sku IS NOT NULL;
CREATE INDEX products_name_trgm ON products USING gin (lower(name) gin_trgm_ops);
CREATE TRIGGER products_updated_at BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- price lists (customer-specific pricing)
CREATE TABLE price_lists (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  currency        char(3) NOT NULL DEFAULT 'INR',
  description     text,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);
CREATE TRIGGER price_lists_updated_at BEFORE UPDATE ON price_lists FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE price_list_items (
  organization_id uuid NOT NULL,
  price_list_id   uuid NOT NULL,
  product_id      uuid NOT NULL,
  unit_price      numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (price_list_id, product_id),
  FOREIGN KEY (organization_id, price_list_id) REFERENCES price_lists (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id) REFERENCES products (organization_id, id)
);

ALTER TABLE companies ADD COLUMN price_list_id uuid;
ALTER TABLE companies ADD FOREIGN KEY (organization_id, price_list_id) REFERENCES price_lists (organization_id, id);

-- ---------------------------------------------------------------- deal line items (scenario 2: deal -> products -> quotation)
CREATE TABLE deal_items (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  deal_id          uuid NOT NULL,
  position         integer NOT NULL,
  product_id       uuid,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description      text,
  quantity         numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price       numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, deal_id) REFERENCES deals (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id) REFERENCES products (organization_id, id)
);
CREATE INDEX deal_items_deal_idx ON deal_items (deal_id, position);

-- ---------------------------------------------------------------- quotations
-- A quotation is a container; its content lives in versions. A version is editable while it is
-- the draft; sending locks it. Revising a sent quotation creates a new draft version and keeps
-- every earlier version unchanged (spec: "preserve the original quotation").
CREATE TABLE quotations (
  id                  uuid PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id),
  number              text NOT NULL,
  company_id          uuid NOT NULL,
  contact_id          uuid,
  deal_id             uuid,
  owner_member_id     uuid NOT NULL,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','rejected','cancelled')),
  current_version_id  uuid,
  sent_at             timestamptz,
  decided_at          timestamptz,
  decided_by_name     text,
  decision_channel    text CHECK (decision_channel IN ('internal','customer_link')),
  rejection_reason    text,
  share_token_hash    bytea UNIQUE,
  share_expires_at    timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id),
  FOREIGN KEY (organization_id, deal_id) REFERENCES deals (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  CHECK ((status IN ('accepted','rejected')) = (decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL)
);
CREATE INDEX quotations_company_idx ON quotations (organization_id, company_id);
CREATE INDEX quotations_deal_idx ON quotations (organization_id, deal_id);
CREATE INDEX quotations_owner_idx ON quotations (organization_id, owner_member_id);
CREATE TRIGGER quotations_updated_at BEFORE UPDATE ON quotations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE quotation_versions (
  id                       uuid PRIMARY KEY,
  organization_id          uuid NOT NULL,
  quotation_id             uuid NOT NULL,
  version                  integer NOT NULL CHECK (version >= 1),
  issue_date               date NOT NULL,
  valid_until              date NOT NULL,
  currency                 char(3) NOT NULL DEFAULT 'INR',
  prices_include_tax       boolean NOT NULL DEFAULT false,
  supply_type              text NOT NULL DEFAULT 'regular'
                             CHECK (supply_type IN ('regular','sez_with_payment','sez_lut','export_with_payment','export_lut')),
  place_of_supply          char(2),
  supplier                 jsonb NOT NULL,   -- snapshot: legal name, GSTIN, state, address
  customer                 jsonb NOT NULL,   -- snapshot: name, GSTIN, billing and shipping address
  document_discount_type   text CHECK (document_discount_type IN ('percent','amount')),
  document_discount_value  numeric(18,4) CHECK (document_discount_value >= 0),
  round_off_enabled        boolean NOT NULL DEFAULT true,
  subtotal                 numeric(18,2) NOT NULL,
  discount_total           numeric(18,2) NOT NULL,
  taxable_total            numeric(18,2) NOT NULL,
  tax_totals               jsonb NOT NULL,
  tax_total                numeric(18,2) NOT NULL,
  round_off                numeric(18,2) NOT NULL,
  grand_total              numeric(18,2) NOT NULL,
  terms                    text,
  notes                    text,
  locked_at                timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (quotation_id, version),
  FOREIGN KEY (organization_id, quotation_id) REFERENCES quotations (organization_id, id),
  CHECK (valid_until >= issue_date),
  CHECK ((document_discount_type IS NULL) = (document_discount_value IS NULL))
);
ALTER TABLE quotations ADD FOREIGN KEY (organization_id, current_version_id) REFERENCES quotation_versions (organization_id, id);

-- Line items are shared by quotation versions and sales orders (exactly one parent).
CREATE TABLE sales_orders (
  id                    uuid PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organizations(id),
  number                text NOT NULL,
  company_id            uuid NOT NULL,
  contact_id            uuid,
  deal_id               uuid,
  quotation_id          uuid,
  quotation_version_id  uuid,
  owner_member_id       uuid NOT NULL,
  status                text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','in_progress','fulfilled','cancelled')),
  order_date            date NOT NULL,
  expected_delivery_date date,
  customer_po_number    text,
  currency              char(3) NOT NULL DEFAULT 'INR',
  prices_include_tax    boolean NOT NULL DEFAULT false,
  supply_type           text NOT NULL DEFAULT 'regular',
  place_of_supply       char(2),
  supplier              jsonb NOT NULL,
  customer              jsonb NOT NULL,
  document_discount_type  text CHECK (document_discount_type IN ('percent','amount')),
  document_discount_value numeric(18,4),
  round_off_enabled     boolean NOT NULL DEFAULT true,
  subtotal              numeric(18,2) NOT NULL,
  discount_total        numeric(18,2) NOT NULL,
  taxable_total         numeric(18,2) NOT NULL,
  tax_totals            jsonb NOT NULL,
  tax_total             numeric(18,2) NOT NULL,
  round_off             numeric(18,2) NOT NULL,
  grand_total           numeric(18,2) NOT NULL,
  terms                 text,
  notes                 text,
  cancel_reason         text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users(id),
  updated_by            uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id),
  FOREIGN KEY (organization_id, deal_id) REFERENCES deals (organization_id, id),
  FOREIGN KEY (organization_id, quotation_id) REFERENCES quotations (organization_id, id),
  FOREIGN KEY (organization_id, quotation_version_id) REFERENCES quotation_versions (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL)
);
-- One sales order per accepted quotation (cancelled orders free it up again).
CREATE UNIQUE INDEX sales_orders_one_per_quotation ON sales_orders (quotation_id) WHERE quotation_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX sales_orders_company_idx ON sales_orders (organization_id, company_id);
CREATE TRIGGER sales_orders_updated_at BEFORE UPDATE ON sales_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE document_items (
  id                   uuid PRIMARY KEY,
  organization_id      uuid NOT NULL,
  quotation_version_id uuid,
  sales_order_id       uuid,
  position             integer NOT NULL,
  product_id           uuid,
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description          text,
  hsn_sac              text,
  unit                 text NOT NULL,
  quantity             numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price           numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount_type        text CHECK (discount_type IN ('percent','amount')),
  discount_value       numeric(18,4) CHECK (discount_value >= 0),
  tax_category_id      uuid,
  tax_category_name    text,
  gst_rate             numeric(7,4) NOT NULL DEFAULT 0,
  cess_rate            numeric(7,4) NOT NULL DEFAULT 0,
  gross                numeric(18,2) NOT NULL,
  line_discount        numeric(18,2) NOT NULL,
  document_discount    numeric(18,2) NOT NULL,
  taxable              numeric(18,2) NOT NULL,
  taxes                jsonb NOT NULL,
  tax_total            numeric(18,2) NOT NULL,
  total                numeric(18,2) NOT NULL,
  FOREIGN KEY (organization_id, quotation_version_id) REFERENCES quotation_versions (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, sales_order_id) REFERENCES sales_orders (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id) REFERENCES products (organization_id, id),
  FOREIGN KEY (organization_id, tax_category_id) REFERENCES tax_categories (organization_id, id),
  CHECK (num_nonnulls(quotation_version_id, sales_order_id) = 1),
  CHECK ((discount_type IS NULL) = (discount_value IS NULL))
);
CREATE INDEX document_items_version_idx ON document_items (quotation_version_id, position);
CREATE INDEX document_items_order_idx ON document_items (sales_order_id, position);

-- History visible on the document (who did what, including the customer via the share link).
CREATE TABLE document_events (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  document_type   text NOT NULL CHECK (document_type IN ('quotation','sales_order')),
  document_id     uuid NOT NULL,
  version         integer,
  event           text NOT NULL,
  actor_type      text NOT NULL CHECK (actor_type IN ('user','customer','system')),
  actor_id        uuid,
  actor_name      text,
  note            text,
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX document_events_doc_idx ON document_events (document_id, occurred_at);

-- ---------------------------------------------------------------- email outbox
-- Messages are queued here in the same transaction as the business action. Delivery (Amazon SES)
-- is implemented by the notifications module; until then messages stay 'queued'.
CREATE TABLE email_messages (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  to_addresses    text[] NOT NULL CHECK (cardinality(to_addresses) BETWEEN 1 AND 20),
  cc_addresses    text[] NOT NULL DEFAULT '{}',
  subject         text NOT NULL,
  body_text       text NOT NULL,
  related_type    text,
  related_id      uuid,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  created_by      uuid REFERENCES users(id)
);
CREATE INDEX email_messages_status_idx ON email_messages (status, created_at);

-- ---------------------------------------------------------------- public share-link lookup
-- The customer page has no tenant context. This SECURITY DEFINER function maps a token hash to its
-- organization and quotation id only; everything else is read afterwards inside that tenant.
CREATE FUNCTION app_find_quotation_share(p_hash bytea)
RETURNS TABLE (organization_id uuid, quotation_id uuid, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT q.organization_id, q.id, q.share_expires_at FROM quotations q WHERE q.share_token_hash = p_hash
$$;
REVOKE ALL ON FUNCTION app_find_quotation_share(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_find_quotation_share(bytea) TO veyra_app;

-- ---------------------------------------------------------------- RLS + grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_settings','tax_categories','tax_rates','product_categories','products','price_lists',
                           'price_list_items','deal_items','quotations','quotation_versions','sales_orders',
                           'document_items','document_events','email_messages']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO veyra_app', t);
  END LOOP;
END $$;
GRANT DELETE ON price_list_items, deal_items, document_items TO veyra_app;

-- ---------------------------------------------------------------- defaults for organizations that already exist
-- New organizations get the same rows from the sales tenant initializer (apps/api/src/modules/catalogue).
-- GST slabs effective 22 Sep 2025 (5% / 18% / 40%, plus 0%, exempt, nil-rated, non-GST). [Verify] with a
-- tax professional before relying on them: rates are data and can be edited per organization.
INSERT INTO sales_settings (organization_id) SELECT id FROM organizations ON CONFLICT DO NOTHING;

WITH defaults (name, kind, rate, description) AS (VALUES
  ('GST 0%', 'taxable', 0, 'Taxable supply at 0%'),
  ('GST 5%', 'taxable', 5, 'Merit rate'),
  ('GST 18%', 'taxable', 18, 'Standard rate'),
  ('GST 40%', 'taxable', 40, 'Special rate'),
  ('Exempt', 'exempt', NULL, 'Exempt supply: no GST charged'),
  ('Nil rated', 'nil_rated', NULL, 'Nil-rated supply: no GST charged'),
  ('Non-GST', 'non_gst', NULL, 'Outside GST: no GST charged')
), cats AS (
  INSERT INTO tax_categories (id, organization_id, name, kind, description)
  SELECT gen_random_uuid(), o.id, d.name, d.kind, d.description FROM organizations o CROSS JOIN defaults d
  RETURNING id, organization_id, name
)
INSERT INTO tax_rates (id, organization_id, tax_category_id, gst_rate, effective_from)
SELECT gen_random_uuid(), c.organization_id, c.id, d.rate, DATE '2025-09-22'
FROM cats c JOIN defaults d ON d.name = c.name WHERE d.rate IS NOT NULL;
