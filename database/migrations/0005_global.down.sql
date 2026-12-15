-- Reverse of 0005_global. Only possible while every organization and document is still India / GST
-- with at most 2-decimal amounts; otherwise it refuses rather than lose data.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM organizations WHERE country <> 'IN' OR tax_regime <> 'in_gst')
     OR EXISTS (SELECT 1 FROM quotation_versions WHERE tax_regime <> 'in_gst')
     OR EXISTS (SELECT 1 FROM sales_orders WHERE tax_regime <> 'in_gst')
     OR EXISTS (SELECT 1 FROM invoices WHERE tax_regime <> 'in_gst')
     OR EXISTS (SELECT 1 FROM credit_notes WHERE tax_regime <> 'in_gst')
     OR EXISTS (SELECT 1 FROM tax_registrations WHERE tax_id_type <> 'IN_GSTIN')
     OR EXISTS (SELECT 1 FROM companies WHERE tax_id_type IS NOT NULL AND tax_id_type <> 'IN_GSTIN')
     OR EXISTS (SELECT 1 FROM sales_tax_rates) THEN
    RAISE EXCEPTION '0005_global cannot be reverted: non-India data exists';
  END IF;
END $$;

-- money precision
DROP TRIGGER deals_scale_money ON deals;
DROP TRIGGER quotation_versions_scale_money ON quotation_versions;
DROP TRIGGER sales_orders_scale_money ON sales_orders;
DROP TRIGGER invoices_scale_money ON invoices;
DROP TRIGGER credit_notes_scale_money ON credit_notes;
DROP TRIGGER payments_scale_money ON payments;
DROP FUNCTION app_scale_money();
DROP FUNCTION app_currency_minor_units(text);
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conrelid::regclass::text AS t, conname FROM pg_constraint WHERE conname LIKE '%\_money' AND contype = 'c' LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.t, r.conname);
  END LOOP;
  FOR r IN
    SELECT c.table_name, c.column_name FROM information_schema.columns c
      JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
     WHERE c.table_schema = 'public' AND tb.table_type = 'BASE TABLE' AND c.data_type = 'numeric'
       AND c.numeric_precision IS NULL
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric(18,2)', r.table_name, r.column_name);
  END LOOP;
END $$;

-- payments
ALTER TABLE payments DROP CONSTRAINT payments_method_check;
ALTER TABLE payments ALTER COLUMN currency SET DEFAULT 'INR', ADD CONSTRAINT payments_method_check
  CHECK (method IN ('bank_transfer','upi','cash','cheque','card','other'));
ALTER TABLE refunds DROP CONSTRAINT refunds_method_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_method_check CHECK (method IN ('bank_transfer','upi','cash','cheque','card','other'));

-- settings
ALTER TABLE invoices DROP COLUMN late_fee;
ALTER TABLE billing_settings DROP CONSTRAINT billing_settings_late_fee_check,
  DROP COLUMN late_fee_period_days, DROP COLUMN late_fee_value, DROP COLUMN late_fee_type,
  DROP COLUMN show_amount_in_words, DROP COLUMN number_pattern;
ALTER TABLE billing_settings RENAME COLUMN round_off_to_whole TO round_off_to_rupee;
ALTER TABLE sales_settings DROP COLUMN number_pattern;
ALTER TABLE sales_settings RENAME COLUMN round_off_to_whole TO round_off_to_rupee;

-- lines
ALTER TABLE document_items RENAME COLUMN item_code TO hsn_sac;
ALTER TABLE document_items ADD COLUMN gst_rate numeric(7,4) NOT NULL DEFAULT 0, ADD COLUMN cess_rate numeric(7,4) NOT NULL DEFAULT 0;
UPDATE document_items SET
  gst_rate = coalesce((SELECT (e->>'rate')::numeric FROM jsonb_array_elements(tax_rates) e WHERE e->>'code' = 'GST'), 0),
  cess_rate = coalesce((SELECT (e->>'rate')::numeric FROM jsonb_array_elements(tax_rates) e WHERE e->>'code' = 'CESS'), 0);
ALTER TABLE document_items DROP COLUMN tax_rates;

-- documents (snapshots keep their extra keys; they are additive)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quotation_versions','sales_orders','invoices','credit_notes'] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, DROP CONSTRAINT %I', t, t || '_tax_regime_check', t || '_tax_treatment_check');
    EXECUTE format('ALTER TABLE %I DROP COLUMN sales_tax_rate_id, DROP COLUMN exchange_rate, DROP COLUMN place_of_supply_country, DROP COLUMN tax_regime', t);
    EXECUTE format('ALTER TABLE %I RENAME COLUMN tax_treatment TO supply_type', t);
    EXECUTE format('ALTER TABLE %I RENAME COLUMN place_of_supply_region TO place_of_supply', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN place_of_supply TYPE char(2), ALTER COLUMN currency SET DEFAULT ''INR''', t);
  END LOOP;
END $$;
ALTER TABLE quotation_versions ALTER COLUMN supply_type SET DEFAULT 'regular', ADD CONSTRAINT quotation_versions_supply_type_check
  CHECK (supply_type IN ('regular','sez_with_payment','sez_lut','export_with_payment','export_lut'));
ALTER TABLE sales_orders ALTER COLUMN supply_type SET DEFAULT 'regular';
ALTER TABLE invoices ALTER COLUMN supply_type SET DEFAULT 'regular', ADD CONSTRAINT invoices_supply_type_check
  CHECK (supply_type IN ('regular','sez_with_payment','sez_lut','export_with_payment','export_lut'));

CREATE OR REPLACE FUNCTION app_invoice_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.number IS DISTINCT FROM OLD.number OR NEW.financial_year IS DISTINCT FROM OLD.financial_year
    OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
    OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.prices_include_tax IS DISTINCT FROM OLD.prices_include_tax
    OR NEW.supply_type IS DISTINCT FROM OLD.supply_type OR NEW.place_of_supply IS DISTINCT FROM OLD.place_of_supply
    OR NEW.reverse_charge IS DISTINCT FROM OLD.reverse_charge
    OR NEW.supplier IS DISTINCT FROM OLD.supplier OR NEW.customer IS DISTINCT FROM OLD.customer
    OR NEW.document_discount_type IS DISTINCT FROM OLD.document_discount_type
    OR NEW.document_discount_value IS DISTINCT FROM OLD.document_discount_value
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal OR NEW.discount_total IS DISTINCT FROM OLD.discount_total
    OR NEW.taxable_total IS DISTINCT FROM OLD.taxable_total OR NEW.tax_totals IS DISTINCT FROM OLD.tax_totals
    OR NEW.tax_total IS DISTINCT FROM OLD.tax_total OR NEW.round_off IS DISTINCT FROM OLD.round_off
    OR NEW.grand_total IS DISTINCT FROM OLD.grand_total OR NEW.terms IS DISTINCT FROM OLD.terms
    OR NEW.sales_order_id IS DISTINCT FROM OLD.sales_order_id OR NEW.quotation_id IS DISTINCT FROM OLD.quotation_id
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
  ) THEN
    RAISE EXCEPTION 'issued credit note % cannot change its financial content', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND NEW.status = 'draft' OR OLD.status = 'void' AND NEW.status <> 'void' THEN
    RAISE EXCEPTION 'invalid credit note status change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- products, price lists, deals
ALTER TABLE deals ALTER COLUMN currency SET DEFAULT 'INR';
ALTER TABLE price_lists DROP COLUMN prices_include_tax, ALTER COLUMN currency SET DEFAULT 'INR';
ALTER TABLE products DROP CONSTRAINT products_item_code_check;
ALTER TABLE products RENAME COLUMN item_code TO hsn_sac;
ALTER TABLE products ALTER COLUMN currency SET DEFAULT 'INR', ADD CONSTRAINT products_hsn_sac_check CHECK (hsn_sac ~ '^[0-9]{4,8}$');

-- tax
DROP TABLE sales_tax_rates;
ALTER TABLE tax_rates ADD COLUMN gst_rate numeric(7,4), ADD COLUMN cess_rate numeric(7,4) NOT NULL DEFAULT 0;
UPDATE tax_rates SET
  gst_rate = coalesce((SELECT (e->>'rate')::numeric FROM jsonb_array_elements(components) e WHERE e->>'code' = 'GST'), 0),
  cess_rate = coalesce((SELECT (e->>'rate')::numeric FROM jsonb_array_elements(components) e WHERE e->>'code' = 'CESS'), 0);
ALTER TABLE tax_rates DROP COLUMN components, ALTER COLUMN gst_rate SET NOT NULL,
  ADD CONSTRAINT tax_rates_gst_rate_check CHECK (gst_rate BETWEEN 0 AND 100),
  ADD CONSTRAINT tax_rates_cess_rate_check CHECK (cess_rate BETWEEN 0 AND 100);
ALTER TABLE tax_categories DROP CONSTRAINT tax_categories_kind_check;
UPDATE tax_categories SET kind = CASE WHEN reporting_code IN ('nil_rated','non_gst') THEN reporting_code
  WHEN kind = 'zero_rated' THEN 'nil_rated' WHEN kind = 'out_of_scope' THEN 'non_gst' ELSE kind END;
ALTER TABLE tax_categories DROP COLUMN reporting_code,
  ADD CONSTRAINT tax_categories_kind_check CHECK (kind IN ('taxable','exempt','nil_rated','non_gst'));

-- addresses and leads
ALTER TABLE leads RENAME COLUMN region_code TO state_code;
ALTER TABLE leads ALTER COLUMN state_code TYPE char(2), ALTER COLUMN country SET DEFAULT 'IN';
ALTER TABLE addresses DROP CONSTRAINT addresses_country_check, DROP CONSTRAINT addresses_postal_code_check,
  DROP CONSTRAINT addresses_in_region_check, DROP COLUMN region_name;
ALTER TABLE addresses RENAME COLUMN region_code TO state_code;
ALTER TABLE addresses ALTER COLUMN state_code TYPE char(2), ALTER COLUMN country SET DEFAULT 'IN',
  ADD CONSTRAINT addresses_check CHECK (country <> 'IN' OR state_code IS NOT NULL);

-- companies
DROP INDEX companies_tax_id_uniq;
ALTER TABLE companies DROP CONSTRAINT companies_tax_status_check, DROP CONSTRAINT companies_tax_detail_check,
  DROP CONSTRAINT companies_tax_id_pair_check, DROP CONSTRAINT companies_tax_id_check, DROP CONSTRAINT companies_gstin_check,
  DROP CONSTRAINT companies_other_tax_ids_check, DROP CONSTRAINT companies_country_check,
  DROP CONSTRAINT companies_registered_tax_id_check;
ALTER TABLE companies ADD COLUMN gst_treatment text, ADD COLUMN pan char(10);
UPDATE companies SET
  gst_treatment = coalesce(tax_detail, CASE WHEN country <> 'IN' THEN 'overseas' END, CASE tax_status WHEN 'consumer' THEN 'consumer' WHEN 'registered' THEN 'registered' ELSE 'unregistered' END),
  pan = (SELECT e->>'value' FROM jsonb_array_elements(other_tax_ids) e WHERE e->>'type' = 'IN_PAN' LIMIT 1);
ALTER TABLE companies RENAME COLUMN tax_id TO gstin;
ALTER TABLE companies RENAME COLUMN region_code TO state_code;
ALTER TABLE companies ALTER COLUMN gstin TYPE char(15), ALTER COLUMN state_code TYPE char(2),
  ALTER COLUMN country SET DEFAULT 'IN', ALTER COLUMN gst_treatment SET NOT NULL, ALTER COLUMN gst_treatment SET DEFAULT 'unregistered',
  DROP COLUMN tax_status, DROP COLUMN tax_detail, DROP COLUMN tax_id_type, DROP COLUMN other_tax_ids,
  DROP COLUMN tax_exempt, DROP COLUMN default_currency,
  ADD CONSTRAINT companies_gst_treatment_check CHECK (gst_treatment IN ('registered','unregistered','composition','sez','overseas','consumer')),
  ADD CONSTRAINT companies_gstin_check CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  ADD CONSTRAINT companies_pan_check CHECK (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  ADD CONSTRAINT companies_check CHECK (gstin IS NULL OR state_code = substr(gstin, 1, 2)),
  ADD CONSTRAINT companies_check1 CHECK (gst_treatment <> 'registered' OR gstin IS NOT NULL);
CREATE UNIQUE INDEX companies_gstin_uniq ON companies (organization_id, gstin) WHERE gstin IS NOT NULL AND archived_at IS NULL;

-- tax registrations
ALTER TABLE tax_registrations DROP CONSTRAINT tax_registrations_tax_id_check, DROP CONSTRAINT tax_registrations_gstin_check,
  DROP CONSTRAINT tax_registrations_tax_id_key, DROP COLUMN tax_id_type, DROP COLUMN country;
ALTER TABLE tax_registrations RENAME COLUMN tax_id TO gstin;
ALTER TABLE tax_registrations RENAME COLUMN region_code TO state_code;
ALTER TABLE tax_registrations ALTER COLUMN gstin TYPE char(15), ALTER COLUMN state_code TYPE char(2),
  ALTER COLUMN state_code SET NOT NULL, ALTER COLUMN postal_code SET NOT NULL,
  ADD CONSTRAINT gst_registrations_check CHECK (substr(gstin, 1, 2) = state_code),
  ADD CONSTRAINT gst_registrations_gstin_check CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  ADD CONSTRAINT gst_registrations_postal_code_check CHECK (postal_code ~ '^[1-9][0-9]{5}$'),
  ADD CONSTRAINT gst_registrations_organization_id_gstin_key UNIQUE (organization_id, gstin);
ALTER TRIGGER tax_registrations_updated_at ON tax_registrations RENAME TO gst_registrations_updated_at;
ALTER INDEX tax_registrations_one_default RENAME TO gst_registrations_one_default;
ALTER TABLE tax_registrations RENAME TO gst_registrations;

-- organizations
ALTER TABLE organizations DROP CONSTRAINT organizations_in_gst_check, DROP CONSTRAINT organizations_currency_check,
  DROP CONSTRAINT organizations_country_check, DROP CONSTRAINT organizations_tax_regime_check,
  DROP CONSTRAINT organizations_locale_check, DROP COLUMN data_region, DROP COLUMN tax_regime, DROP COLUMN locale,
  ALTER COLUMN country SET DEFAULT 'IN', ALTER COLUMN timezone SET DEFAULT 'Asia/Kolkata',
  ALTER COLUMN default_currency SET DEFAULT 'INR', ALTER COLUMN fy_start_month SET DEFAULT 4;
