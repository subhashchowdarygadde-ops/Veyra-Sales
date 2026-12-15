-- VEYRA Sales: Global foundation (ADR-0006).
-- Replaces the India-specific schema with country-neutral structures. Every existing organization is
-- India-based, so it is migrated as India / INR / GST, and its documents keep identical totals.
-- Country rules (tax ID formats, postal codes, regions) are validated by packages/country-packs in the
-- API; the database keeps the invariants that hold for every country.

-- ---------------------------------------------------------------- organizations: localization and tax regime
ALTER TABLE organizations
  ADD COLUMN locale      text,
  ADD COLUMN tax_regime  text,
  ADD COLUMN data_region text NOT NULL DEFAULT 'ap-south-1' CHECK (data_region ~ '^[a-z]{2}-[a-z]+-[0-9]$');
UPDATE organizations SET locale = 'en-IN', tax_regime = 'in_gst';
ALTER TABLE organizations
  ALTER COLUMN locale SET NOT NULL,
  ALTER COLUMN tax_regime SET NOT NULL,
  ADD CONSTRAINT organizations_locale_check CHECK (locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  ADD CONSTRAINT organizations_tax_regime_check CHECK (tax_regime IN ('in_gst','vat','us_sales_tax','none')),
  ADD CONSTRAINT organizations_country_check CHECK (country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT organizations_currency_check CHECK (default_currency ~ '^[A-Z]{3}$'),
  -- India GST applies only to Indian organizations.
  ADD CONSTRAINT organizations_in_gst_check CHECK (tax_regime <> 'in_gst' OR country = 'IN'),
  ALTER COLUMN country DROP DEFAULT,
  ALTER COLUMN timezone DROP DEFAULT,
  ALTER COLUMN default_currency DROP DEFAULT,
  ALTER COLUMN fy_start_month DROP DEFAULT;

-- ---------------------------------------------------------------- seller tax registrations
ALTER TABLE gst_registrations RENAME TO tax_registrations;
ALTER INDEX gst_registrations_one_default RENAME TO tax_registrations_one_default;
ALTER TRIGGER gst_registrations_updated_at ON tax_registrations RENAME TO tax_registrations_updated_at;
ALTER TABLE tax_registrations DROP CONSTRAINT gst_registrations_check;
ALTER TABLE tax_registrations DROP CONSTRAINT gst_registrations_gstin_check;
ALTER TABLE tax_registrations DROP CONSTRAINT gst_registrations_postal_code_check;
ALTER TABLE tax_registrations DROP CONSTRAINT gst_registrations_organization_id_gstin_key;
ALTER TABLE tax_registrations RENAME COLUMN gstin TO tax_id;
ALTER TABLE tax_registrations RENAME COLUMN state_code TO region_code;
ALTER TABLE tax_registrations ALTER COLUMN tax_id TYPE text, ALTER COLUMN region_code TYPE text,
  ALTER COLUMN region_code DROP NOT NULL, ALTER COLUMN postal_code DROP NOT NULL;
ALTER TABLE tax_registrations ADD COLUMN country char(2), ADD COLUMN tax_id_type text;
UPDATE tax_registrations SET country = 'IN', tax_id_type = 'IN_GSTIN';
ALTER TABLE tax_registrations
  ALTER COLUMN country SET NOT NULL,
  ALTER COLUMN tax_id_type SET NOT NULL,
  ADD CONSTRAINT tax_registrations_tax_id_check CHECK (tax_id ~ '^[A-Z0-9][A-Z0-9 ./-]{1,39}$'),
  ADD CONSTRAINT tax_registrations_gstin_check CHECK (
    tax_id_type <> 'IN_GSTIN' OR (tax_id ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' AND region_code = substr(tax_id, 1, 2))),
  ADD CONSTRAINT tax_registrations_tax_id_key UNIQUE (organization_id, tax_id_type, tax_id);

-- ---------------------------------------------------------------- companies (customers)
ALTER TABLE companies DROP CONSTRAINT companies_check, DROP CONSTRAINT companies_check1,
  DROP CONSTRAINT companies_gst_treatment_check, DROP CONSTRAINT companies_gstin_check, DROP CONSTRAINT companies_pan_check;
DROP INDEX companies_gstin_uniq;
ALTER TABLE companies
  ADD COLUMN tax_status       text,
  ADD COLUMN tax_detail       text,
  ADD COLUMN tax_id_type      text,
  ADD COLUMN other_tax_ids    jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN tax_exempt       boolean NOT NULL DEFAULT false,
  ADD COLUMN default_currency char(3) CHECK (default_currency ~ '^[A-Z]{3}$');
ALTER TABLE companies RENAME COLUMN gstin TO tax_id;
ALTER TABLE companies RENAME COLUMN state_code TO region_code;
ALTER TABLE companies ALTER COLUMN tax_id TYPE text, ALTER COLUMN region_code TYPE text;
UPDATE companies SET
  tax_status = CASE gst_treatment
    WHEN 'consumer' THEN 'consumer'
    WHEN 'registered' THEN 'registered'
    -- Composition and SEZ customers saved without a GSTIN are billed as unregistered (GST treats an
    -- invoice with no buyer GSTIN that way); a composition customer needs a GSTIN from now on.
    WHEN 'composition' THEN CASE WHEN tax_id IS NOT NULL THEN 'registered' ELSE 'unregistered' END
    WHEN 'sez' THEN CASE WHEN tax_id IS NOT NULL THEN 'registered' ELSE 'unregistered' END
    ELSE 'unregistered' END,
  -- "overseas" is now simply a customer country other than India.
  tax_detail = CASE WHEN gst_treatment = 'sez' OR (gst_treatment = 'composition' AND tax_id IS NOT NULL)
                    THEN gst_treatment END,
  tax_id_type = CASE WHEN tax_id IS NOT NULL THEN 'IN_GSTIN' END,
  other_tax_ids = CASE WHEN pan IS NOT NULL THEN jsonb_build_array(jsonb_build_object('type','IN_PAN','value',pan::text)) ELSE '[]' END;
ALTER TABLE companies DROP COLUMN gst_treatment, DROP COLUMN pan;
ALTER TABLE companies
  ALTER COLUMN tax_status SET NOT NULL,
  ALTER COLUMN tax_status SET DEFAULT 'unregistered',
  ALTER COLUMN country DROP DEFAULT,
  ADD CONSTRAINT companies_tax_status_check CHECK (tax_status IN ('registered','unregistered','consumer')),
  -- Regime-specific detail: India GST composition dealers and SEZ units.
  ADD CONSTRAINT companies_tax_detail_check CHECK (tax_detail IN ('composition','sez')),
  ADD CONSTRAINT companies_tax_id_pair_check CHECK ((tax_id IS NULL) = (tax_id_type IS NULL)),
  ADD CONSTRAINT companies_tax_id_check CHECK (tax_id ~ '^[A-Z0-9][A-Z0-9 ./-]{1,39}$'),
  ADD CONSTRAINT companies_gstin_check CHECK (
    tax_id_type IS DISTINCT FROM 'IN_GSTIN' OR (tax_id ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' AND region_code = substr(tax_id, 1, 2))),
  ADD CONSTRAINT companies_other_tax_ids_check CHECK (jsonb_typeof(other_tax_ids) = 'array' AND jsonb_array_length(other_tax_ids) <= 10),
  ADD CONSTRAINT companies_country_check CHECK (country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT companies_registered_tax_id_check CHECK (tax_status <> 'registered' OR tax_id IS NOT NULL);
CREATE UNIQUE INDEX companies_tax_id_uniq ON companies (organization_id, tax_id_type, tax_id)
  WHERE tax_id IS NOT NULL AND archived_at IS NULL;

-- ---------------------------------------------------------------- addresses and leads
ALTER TABLE addresses DROP CONSTRAINT addresses_check;
ALTER TABLE addresses RENAME COLUMN state_code TO region_code;
ALTER TABLE addresses ALTER COLUMN region_code TYPE text, ALTER COLUMN country DROP DEFAULT,
  ADD COLUMN region_name text CHECK (length(region_name) <= 100),
  ADD CONSTRAINT addresses_country_check CHECK (country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT addresses_postal_code_check CHECK (length(postal_code) <= 20),
  -- Indian addresses keep their GST state (it decides CGST+SGST or IGST).
  ADD CONSTRAINT addresses_in_region_check CHECK (country <> 'IN' OR coalesce(region_code ~ '^[0-9]{2}$', false));

ALTER TABLE leads RENAME COLUMN state_code TO region_code;
ALTER TABLE leads ALTER COLUMN region_code TYPE text, ALTER COLUMN country DROP DEFAULT;

-- ---------------------------------------------------------------- tax categories and rates
ALTER TABLE tax_categories DROP CONSTRAINT tax_categories_kind_check;
ALTER TABLE tax_categories ADD COLUMN reporting_code text CHECK (reporting_code ~ '^[a-z_]{1,30}$');
UPDATE tax_categories SET reporting_code = kind WHERE kind IN ('nil_rated','non_gst');
UPDATE tax_categories SET kind = CASE kind WHEN 'nil_rated' THEN 'zero_rated' WHEN 'non_gst' THEN 'out_of_scope' ELSE kind END;
ALTER TABLE tax_categories ADD CONSTRAINT tax_categories_kind_check
  CHECK (kind IN ('taxable','zero_rated','exempt','out_of_scope'));

-- Rate components replace the GST/cess columns: [{"code":"GST","rate":"18"},{"code":"CESS","rate":"12"}].
ALTER TABLE tax_rates ADD COLUMN components jsonb;
UPDATE tax_rates SET components =
  jsonb_build_array(jsonb_build_object('code','GST','rate',trim_scale(gst_rate)::text))
  || CASE WHEN cess_rate > 0 THEN jsonb_build_array(jsonb_build_object('code','CESS','rate',trim_scale(cess_rate)::text)) ELSE '[]'::jsonb END;
ALTER TABLE tax_rates DROP COLUMN gst_rate, DROP COLUMN cess_rate;
ALTER TABLE tax_rates ALTER COLUMN components SET NOT NULL,
  ADD CONSTRAINT tax_rates_components_check CHECK (jsonb_typeof(components) = 'array' AND jsonb_array_length(components) <= 5);

-- US sales tax: jurisdiction rates chosen per document (state + county + city + special district).
CREATE TABLE sales_tax_rates (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  region_code     text,
  components      jsonb NOT NULL CHECK (jsonb_typeof(components) = 'array' AND jsonb_array_length(components) BETWEEN 1 AND 5),
  is_default      boolean NOT NULL DEFAULT false,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);
CREATE UNIQUE INDEX sales_tax_rates_one_default ON sales_tax_rates (organization_id) WHERE is_default AND archived_at IS NULL;
CREATE TRIGGER sales_tax_rates_updated_at BEFORE UPDATE ON sales_tax_rates FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE sales_tax_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_tax_rates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_tax_rates USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
GRANT SELECT, INSERT, UPDATE ON sales_tax_rates TO veyra_app;

-- ---------------------------------------------------------------- products, price lists, deals
ALTER TABLE products DROP CONSTRAINT products_hsn_sac_check;
ALTER TABLE products RENAME COLUMN hsn_sac TO item_code;
ALTER TABLE products ALTER COLUMN currency DROP DEFAULT,
  ADD CONSTRAINT products_item_code_check CHECK (item_code ~ '^[A-Za-z0-9.-]{1,20}$');
ALTER TABLE price_lists ALTER COLUMN currency DROP DEFAULT,
  ADD COLUMN prices_include_tax boolean NOT NULL DEFAULT false;
ALTER TABLE deals ALTER COLUMN currency DROP DEFAULT;

-- ---------------------------------------------------------------- sales documents: regime, treatment, place of supply, currency
-- Immutability triggers are suspended while columns are renamed and the backfills run, and are
-- re-enabled (with their new definitions) at the end of this section.
ALTER TABLE invoices DISABLE TRIGGER invoices_immutable;
ALTER TABLE credit_notes DISABLE TRIGGER credit_notes_immutable;
ALTER TABLE invoices ADD COLUMN late_fee jsonb;

-- tax_treatment (was supply_type): India GST supply types, or VAT treatments, or US exemption.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quotation_versions','sales_orders','invoices','credit_notes'] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', t, t || '_supply_type_check');
    EXECUTE format('ALTER TABLE %I RENAME COLUMN supply_type TO tax_treatment', t);
    EXECUTE format('ALTER TABLE %I RENAME COLUMN place_of_supply TO place_of_supply_region', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN place_of_supply_region TYPE text', t);
    -- exchange_rate: units of the organization's base currency per one unit of the document currency.
    EXECUTE format('ALTER TABLE %I ADD COLUMN tax_regime text, ADD COLUMN place_of_supply_country char(2), ADD COLUMN exchange_rate numeric(20,10) CHECK (exchange_rate > 0), ADD COLUMN sales_tax_rate_id uuid', t);
    EXECUTE format('ALTER TABLE %I ADD FOREIGN KEY (organization_id, sales_tax_rate_id) REFERENCES sales_tax_rates (organization_id, id)', t);
    -- Exports were recorded with place of supply 96/97; their country is the customer's.
    EXECUTE format($q$UPDATE %I SET tax_regime = 'in_gst',
      place_of_supply_country = CASE WHEN place_of_supply_region IN ('96','97') THEN coalesce(nullif(customer->>'country',''), 'IN') ELSE 'IN' END$q$, t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN tax_regime SET NOT NULL, ALTER COLUMN currency DROP DEFAULT, ALTER COLUMN tax_treatment DROP DEFAULT', t);
    EXECUTE format($q$ALTER TABLE %I ADD CONSTRAINT %I CHECK (tax_regime IN ('in_gst','vat','us_sales_tax','none'))$q$, t, t || '_tax_regime_check');
    EXECUTE format($q$ALTER TABLE %I ADD CONSTRAINT %I CHECK (
      (tax_regime = 'in_gst' AND tax_treatment IN ('regular','sez_with_payment','sez_lut','export_with_payment','export_lut'))
      OR (tax_regime = 'vat' AND tax_treatment IN ('standard','zero_rated','reverse_charge','out_of_scope'))
      OR (tax_regime = 'us_sales_tax' AND tax_treatment IN ('standard','exempt'))
      OR (tax_regime = 'none' AND tax_treatment = 'none'))$q$, t, t || '_tax_treatment_check');
  END LOOP;
END $$;

-- Snapshots gain country-neutral keys next to the India ones (additive: no snapshot content changes).
CREATE FUNCTION pg_temp.neutral_address(a jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN a IS NULL OR jsonb_typeof(a) <> 'object' THEN a
              ELSE a || jsonb_build_object('region_code', a->'state_code', 'country', coalesce(a->'country', '"IN"')) END
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quotation_versions','sales_orders','invoices','credit_notes'] LOOP
    EXECUTE format($q$UPDATE %I SET
      supplier = supplier || jsonb_build_object(
        'tax_id', supplier->'gstin', 'tax_id_type', CASE WHEN supplier->>'gstin' IS NOT NULL THEN 'IN_GSTIN' END,
        'tax_id_label', 'GSTIN', 'region_code', supplier->'state_code', 'country', 'IN', 'tax_regime', 'in_gst',
        'address', pg_temp.neutral_address(supplier->'address')),
      customer = customer || jsonb_build_object(
        'tax_id', customer->'gstin', 'tax_id_type', CASE WHEN customer->>'gstin' IS NOT NULL THEN 'IN_GSTIN' END,
        'tax_id_label', 'GSTIN', 'region_code', customer->'state_code',
        'tax_status', CASE customer->>'gst_treatment' WHEN 'consumer' THEN 'consumer'
                        WHEN 'registered' THEN 'registered'
                        ELSE CASE WHEN customer->>'gstin' IS NOT NULL THEN 'registered' ELSE 'unregistered' END END,
        'tax_detail', CASE WHEN customer->>'gst_treatment' = 'sez' OR (customer->>'gst_treatment' = 'composition'
                                AND customer->>'gstin' IS NOT NULL) THEN customer->>'gst_treatment' END,
        'address', pg_temp.neutral_address(customer->'address'),
        'shipping_address', pg_temp.neutral_address(customer->'shipping_address'))$q$, t);
  END LOOP;
END $$;
-- Lines: configured rate components replace gst_rate / cess_rate; item_code replaces hsn_sac.
ALTER TABLE document_items ADD COLUMN tax_rates jsonb;
UPDATE document_items SET tax_rates =
  CASE WHEN gst_rate = 0 AND cess_rate = 0 THEN '[]'::jsonb
       ELSE jsonb_build_array(jsonb_build_object('code','GST','rate',trim_scale(gst_rate)::text))
            || CASE WHEN cess_rate > 0 THEN jsonb_build_array(jsonb_build_object('code','CESS','rate',trim_scale(cess_rate)::text)) ELSE '[]'::jsonb END
  END;
ALTER TABLE document_items DROP COLUMN gst_rate, DROP COLUMN cess_rate;
ALTER TABLE document_items ALTER COLUMN tax_rates SET NOT NULL,
  ADD CONSTRAINT document_items_tax_rates_check CHECK (jsonb_typeof(tax_rates) = 'array');
ALTER TABLE document_items RENAME COLUMN hsn_sac TO item_code;

-- Immutability: same rules with the new columns.
CREATE OR REPLACE FUNCTION app_invoice_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.number IS DISTINCT FROM OLD.number OR NEW.financial_year IS DISTINCT FROM OLD.financial_year
    OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
    OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.prices_include_tax IS DISTINCT FROM OLD.prices_include_tax
    OR NEW.tax_regime IS DISTINCT FROM OLD.tax_regime OR NEW.tax_treatment IS DISTINCT FROM OLD.tax_treatment
    OR NEW.place_of_supply_region IS DISTINCT FROM OLD.place_of_supply_region
    OR NEW.place_of_supply_country IS DISTINCT FROM OLD.place_of_supply_country
    OR NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate
    OR NEW.reverse_charge IS DISTINCT FROM OLD.reverse_charge
    OR NEW.supplier IS DISTINCT FROM OLD.supplier OR NEW.customer IS DISTINCT FROM OLD.customer
    OR NEW.document_discount_type IS DISTINCT FROM OLD.document_discount_type
    OR NEW.document_discount_value IS DISTINCT FROM OLD.document_discount_value
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal OR NEW.discount_total IS DISTINCT FROM OLD.discount_total
    OR NEW.taxable_total IS DISTINCT FROM OLD.taxable_total OR NEW.tax_totals IS DISTINCT FROM OLD.tax_totals
    OR NEW.tax_total IS DISTINCT FROM OLD.tax_total OR NEW.round_off IS DISTINCT FROM OLD.round_off
    OR NEW.grand_total IS DISTINCT FROM OLD.grand_total OR NEW.terms IS DISTINCT FROM OLD.terms
    OR NEW.sales_order_id IS DISTINCT FROM OLD.sales_order_id OR NEW.quotation_id IS DISTINCT FROM OLD.quotation_id
    OR NEW.late_fee IS DISTINCT FROM OLD.late_fee
  ) THEN
    RAISE EXCEPTION 'issued invoice % cannot change its financial content', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'void' AND NEW.status <> 'void' THEN
    RAISE EXCEPTION 'a void invoice cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND NEW.status = 'draft' THEN
    RAISE EXCEPTION 'an issued invoice cannot return to draft' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app_credit_note_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.number IS DISTINCT FROM OLD.number OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.issue_date IS DISTINCT FROM OLD.issue_date
    OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.supplier IS DISTINCT FROM OLD.supplier
    OR NEW.customer IS DISTINCT FROM OLD.customer OR NEW.taxable_total IS DISTINCT FROM OLD.taxable_total
    OR NEW.tax_totals IS DISTINCT FROM OLD.tax_totals OR NEW.tax_total IS DISTINCT FROM OLD.tax_total
    OR NEW.round_off IS DISTINCT FROM OLD.round_off OR NEW.grand_total IS DISTINCT FROM OLD.grand_total
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate
    OR NEW.tax_regime IS DISTINCT FROM OLD.tax_regime OR NEW.tax_treatment IS DISTINCT FROM OLD.tax_treatment
  ) THEN
    RAISE EXCEPTION 'issued credit note % cannot change its financial content', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND NEW.status = 'draft' OR OLD.status = 'void' AND NEW.status <> 'void' THEN
    RAISE EXCEPTION 'invalid credit note status change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE invoices ENABLE TRIGGER invoices_immutable;
ALTER TABLE credit_notes ENABLE TRIGGER credit_notes_immutable;

-- ---------------------------------------------------------------- settings
ALTER TABLE sales_settings RENAME COLUMN round_off_to_rupee TO round_off_to_whole;
ALTER TABLE sales_settings ADD COLUMN number_pattern text NOT NULL DEFAULT '{PREFIX}/{FY}/{SEQ}'
  CHECK (number_pattern ~ '^[A-Za-z0-9/{}-]{5,40}$' AND position('{SEQ}' IN number_pattern) > 0);
ALTER TABLE billing_settings RENAME COLUMN round_off_to_rupee TO round_off_to_whole;
ALTER TABLE billing_settings
  ADD COLUMN number_pattern text NOT NULL DEFAULT '{PREFIX}/{FY}/{SEQ}'
    CHECK (number_pattern ~ '^[A-Za-z0-9/{}-]{5,40}$' AND position('{SEQ}' IN number_pattern) > 0),
  ADD COLUMN show_amount_in_words boolean NOT NULL DEFAULT true,
  -- Late-payment terms are printed on the invoice and in reminders; they are not charged automatically.
  ADD COLUMN late_fee_type text NOT NULL DEFAULT 'none' CHECK (late_fee_type IN ('none','fixed','percent')),
  ADD COLUMN late_fee_value numeric(18,4) CHECK (late_fee_value > 0),
  ADD COLUMN late_fee_period_days integer CHECK (late_fee_period_days BETWEEN 1 AND 365),
  ADD CONSTRAINT billing_settings_late_fee_check CHECK (
    (late_fee_type = 'none') = (late_fee_value IS NULL) AND (late_fee_type <> 'percent' OR late_fee_period_days IS NOT NULL));

-- ---------------------------------------------------------------- payments
ALTER TABLE payments DROP CONSTRAINT payments_method_check;
ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT, ADD CONSTRAINT payments_method_check
  CHECK (method IN ('bank_transfer','upi','cash','cheque','card','direct_debit','online','other'));
ALTER TABLE refunds DROP CONSTRAINT refunds_method_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_method_check
  CHECK (method IN ('bank_transfer','upi','cash','cheque','card','direct_debit','online','other'));

-- ---------------------------------------------------------------- money precision
-- Totals were numeric(18,2). Kuwaiti, Bahraini, Omani and Jordanian currencies have 3 decimals, so money
-- columns become unconstrained numeric limited to 3 decimals. The API always writes amounts at the
-- document currency's precision, so stored values keep that scale (1180.00 stays 1180.00).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name, c.column_name FROM information_schema.columns c
      JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
     WHERE c.table_schema = 'public' AND tb.table_type = 'BASE TABLE'
       AND c.data_type = 'numeric' AND c.numeric_precision = 18 AND c.numeric_scale = 2
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric', r.table_name, r.column_name);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (scale(%I) <= 3 AND abs(%I) < 1e15)',
                   r.table_name, left(r.table_name || '_' || r.column_name || '_money', 63), r.column_name, r.column_name);
  END LOOP;
END $$;

-- Stored amounts keep their currency's precision: amounts the API writes are already rounded,
-- and zeros written by defaults or by SQL (amount_paid = 0) are padded to the currency's scale
-- (0 becomes 0.00, or 0.000 for KWD). A value with more decimals than the currency allows is
-- refused, never rounded silently. Minor units mirror packages/money/src/currency.ts.
CREATE FUNCTION app_currency_minor_units(code text) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN code IN ('KWD','BHD','OMR','JOD') THEN 3 WHEN code IN ('JPY','KRW','VND') THEN 0 ELSE 2 END
$$;

CREATE FUNCTION app_scale_money() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  units integer := app_currency_minor_units(rec->>'currency');
  col text;
  v numeric;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF rec->>col IS NOT NULL THEN
      v := (rec->>col)::numeric;
      IF scale(v) > units THEN
        RAISE EXCEPTION '%.% has more decimals than % allows', TG_TABLE_NAME, col, rec->>'currency'
          USING ERRCODE = 'check_violation';
      END IF;
      rec := jsonb_set(rec, ARRAY[col], to_jsonb(round(v, units)));
    END IF;
  END LOOP;
  RETURN jsonb_populate_record(NEW, rec);
END $$;

CREATE TRIGGER deals_scale_money BEFORE INSERT OR UPDATE ON deals
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('value');
CREATE TRIGGER quotation_versions_scale_money BEFORE INSERT OR UPDATE ON quotation_versions
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('subtotal','discount_total','taxable_total','tax_total','round_off','grand_total');
CREATE TRIGGER sales_orders_scale_money BEFORE INSERT OR UPDATE ON sales_orders
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('subtotal','discount_total','taxable_total','tax_total','round_off','grand_total');
CREATE TRIGGER invoices_scale_money BEFORE INSERT OR UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('subtotal','discount_total','taxable_total','tax_total','round_off',
    'grand_total','amount_paid','credits_applied','balance_due');
CREATE TRIGGER credit_notes_scale_money BEFORE INSERT OR UPDATE ON credit_notes
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('taxable_total','tax_total','round_off','grand_total','amount_applied',
    'amount_refunded','remaining');
CREATE TRIGGER payments_scale_money BEFORE INSERT OR UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('amount','amount_allocated','amount_refunded','unallocated');
