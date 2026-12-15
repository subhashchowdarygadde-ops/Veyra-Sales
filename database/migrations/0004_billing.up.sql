-- Phase 4: billing. Invoices, invoice numbering, payments and allocations, refunds, credit notes and
-- their applications, payment reminders and the email delivery queue functions.
-- Rules: docs/finance/calculation-rules-and-gst.md. Every table is tenant-scoped with forced RLS and
-- composite foreign keys (organization_id, id), like 0002 and 0003.

-- ---------------------------------------------------------------- settings
CREATE TABLE billing_settings (
  organization_id          uuid PRIMARY KEY REFERENCES organizations(id),
  invoice_prefix           text NOT NULL DEFAULT 'INV' CHECK (invoice_prefix ~ '^[A-Z0-9]{1,5}$'),
  credit_note_prefix       text NOT NULL DEFAULT 'CN' CHECK (credit_note_prefix ~ '^[A-Z0-9]{1,5}$'),
  receipt_prefix           text NOT NULL DEFAULT 'RCT' CHECK (receipt_prefix ~ '^[A-Z0-9]{1,5}$'),
  invoice_start_number     integer NOT NULL DEFAULT 1 CHECK (invoice_start_number BETWEEN 1 AND 99999),
  -- financial_year: numbering restarts every financial year (CGST Rule 46(b) allows a series per FY).
  -- never: one continuous series; the financial year is still shown in the number.
  number_reset             text NOT NULL DEFAULT 'financial_year' CHECK (number_reset IN ('financial_year','never')),
  payment_terms_days       integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  default_terms            text,
  default_notes            text,
  payment_instructions     text,
  footer_text              text,
  accent_color             text NOT NULL DEFAULT '#0F766E' CHECK (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  logo_data_url            text CHECK (logo_data_url IS NULL OR (logo_data_url ~ '^data:image/(png|jpeg);base64,' AND length(logo_data_url) <= 300000)),
  round_off_to_rupee       boolean NOT NULL DEFAULT true,
  reminders_enabled        boolean NOT NULL DEFAULT true,
  -- Days relative to the due date: negative = before, positive = after.
  reminder_offsets         integer[] NOT NULL DEFAULT '{-3,1,7,15,30}'
                             CHECK (cardinality(reminder_offsets) <= 10 AND -30 <= ALL(reminder_offsets) AND 365 >= ALL(reminder_offsets)),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER billing_settings_updated_at BEFORE UPDATE ON billing_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- invoices
CREATE TABLE invoices (
  id                    uuid PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organizations(id),
  number                text,                 -- allocated at issue, never for drafts
  financial_year        text,
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','partially_paid','paid','void')),
  company_id            uuid NOT NULL,
  contact_id            uuid,
  deal_id               uuid,
  quotation_id          uuid,
  quotation_version_id  uuid,
  sales_order_id        uuid,
  replaces_invoice_id   uuid,
  owner_member_id       uuid NOT NULL,
  issue_date            date NOT NULL,
  due_date              date NOT NULL,
  payment_terms_days    integer NOT NULL CHECK (payment_terms_days BETWEEN 0 AND 365),
  customer_po_number    text,
  currency              char(3) NOT NULL DEFAULT 'INR',
  prices_include_tax    boolean NOT NULL DEFAULT false,
  supply_type           text NOT NULL DEFAULT 'regular'
                          CHECK (supply_type IN ('regular','sez_with_payment','sez_lut','export_with_payment','export_lut')),
  place_of_supply       char(2),
  reverse_charge        boolean NOT NULL DEFAULT false,
  supplier              jsonb NOT NULL,
  customer              jsonb NOT NULL,
  document_discount_type  text CHECK (document_discount_type IN ('percent','amount')),
  document_discount_value numeric(18,4) CHECK (document_discount_value >= 0),
  round_off_enabled     boolean NOT NULL DEFAULT true,
  subtotal              numeric(18,2) NOT NULL,
  discount_total        numeric(18,2) NOT NULL,
  taxable_total         numeric(18,2) NOT NULL,
  tax_totals            jsonb NOT NULL,
  tax_total             numeric(18,2) NOT NULL,
  round_off             numeric(18,2) NOT NULL,
  grand_total           numeric(18,2) NOT NULL CHECK (grand_total >= 0),
  -- Settlement cache, updated in the same transaction as the ledger rows it summarises
  -- (payment_allocations, credit_applications). The reconciliation test recomputes it.
  amount_paid           numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  credits_applied       numeric(18,2) NOT NULL DEFAULT 0 CHECK (credits_applied >= 0),
  balance_due           numeric(18,2) NOT NULL,
  terms                 text,
  notes                 text,
  issued_at             timestamptz,
  issued_by             uuid REFERENCES users(id),
  voided_at             timestamptz,
  voided_on             date,
  void_reason           text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users(id),
  updated_by            uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contacts (organization_id, id),
  FOREIGN KEY (organization_id, deal_id) REFERENCES deals (organization_id, id),
  FOREIGN KEY (organization_id, quotation_id) REFERENCES quotations (organization_id, id),
  FOREIGN KEY (organization_id, quotation_version_id) REFERENCES quotation_versions (organization_id, id),
  FOREIGN KEY (organization_id, sales_order_id) REFERENCES sales_orders (organization_id, id),
  FOREIGN KEY (organization_id, replaces_invoice_id) REFERENCES invoices (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  CHECK (due_date >= issue_date),
  CHECK ((status = 'draft') = (number IS NULL)),
  CHECK ((number IS NULL) = (financial_year IS NULL)),
  CHECK ((status = 'draft') = (issued_at IS NULL)),
  CHECK ((status = 'void') = (voided_at IS NOT NULL)),
  CHECK (status <> 'void' OR (void_reason IS NOT NULL AND voided_on IS NOT NULL)),
  CHECK ((document_discount_type IS NULL) = (document_discount_value IS NULL)),
  CHECK (balance_due = grand_total - amount_paid - credits_applied),
  CHECK (balance_due >= 0),
  CHECK (status <> 'paid' OR balance_due = 0),
  CHECK (status <> 'void' OR (amount_paid = 0 AND credits_applied = 0))
);
-- Final guard against duplicate numbers (the sequence row lock is the first).
CREATE UNIQUE INDEX invoices_number_uniq ON invoices (organization_id, number) WHERE number IS NOT NULL;
-- One live invoice per sales order and per quotation (a void invoice frees it for a replacement).
CREATE UNIQUE INDEX invoices_one_per_order ON invoices (sales_order_id) WHERE sales_order_id IS NOT NULL AND status <> 'void';
CREATE UNIQUE INDEX invoices_one_per_quotation ON invoices (quotation_id) WHERE quotation_id IS NOT NULL AND status <> 'void';
CREATE INDEX invoices_company_idx ON invoices (organization_id, company_id);
CREATE INDEX invoices_owner_idx ON invoices (organization_id, owner_member_id);
CREATE INDEX invoices_open_idx ON invoices (organization_id, due_date) WHERE status IN ('issued','partially_paid');
CREATE TRIGGER invoices_updated_at BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- An issued invoice is immutable for every financial and snapshot field. Only settlement, void,
-- share-link and bookkeeping columns may change. Corrections go through credit notes or void + replacement.
CREATE FUNCTION app_invoice_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER invoices_immutable BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app_invoice_immutable();

-- Customer links to an invoice. Each email gets its own token (only the SHA-256 hash is stored), so
-- sending a reminder never breaks a link the customer already has. "Rotate" revokes them all.
CREATE TABLE invoice_share_links (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  invoice_id       uuid NOT NULL,
  token_hash       bytea NOT NULL UNIQUE,
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX invoice_share_links_invoice_idx ON invoice_share_links (invoice_id);

-- ---------------------------------------------------------------- credit notes
CREATE TABLE credit_notes (
  id                  uuid PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id),
  number              text,
  financial_year      text,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','void')),
  invoice_id          uuid NOT NULL,
  company_id          uuid NOT NULL,
  owner_member_id     uuid NOT NULL,
  issue_date          date NOT NULL,
  reason              text NOT NULL CHECK (reason IN ('correction','discount','return','cancellation','refund','other')),
  reason_note         text,
  currency            char(3) NOT NULL DEFAULT 'INR',
  supply_type         text NOT NULL,
  place_of_supply     char(2),
  supplier            jsonb NOT NULL,
  customer            jsonb NOT NULL,
  round_off_enabled   boolean NOT NULL,
  taxable_total       numeric(18,2) NOT NULL CHECK (taxable_total > 0),
  tax_totals          jsonb NOT NULL,
  tax_total           numeric(18,2) NOT NULL,
  round_off           numeric(18,2) NOT NULL,
  grand_total         numeric(18,2) NOT NULL CHECK (grand_total > 0),
  amount_applied      numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount_applied >= 0),
  amount_refunded     numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount_refunded >= 0),
  remaining           numeric(18,2) NOT NULL,
  issued_at           timestamptz,
  voided_at           timestamptz,
  voided_on           date,
  void_reason         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES organization_members (organization_id, id),
  CHECK ((status = 'draft') = (number IS NULL)),
  CHECK ((status = 'draft') = (issued_at IS NULL)),
  CHECK ((status = 'void') = (voided_at IS NOT NULL)),
  CHECK (status <> 'void' OR (void_reason IS NOT NULL AND amount_applied = 0 AND amount_refunded = 0)),
  CHECK (remaining = grand_total - amount_applied - amount_refunded),
  CHECK (remaining >= 0)
);
CREATE UNIQUE INDEX credit_notes_number_uniq ON credit_notes (organization_id, number) WHERE number IS NOT NULL;
CREATE INDEX credit_notes_invoice_idx ON credit_notes (organization_id, invoice_id);
CREATE INDEX credit_notes_company_idx ON credit_notes (organization_id, company_id);
CREATE TRIGGER credit_notes_updated_at BEFORE UPDATE ON credit_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE FUNCTION app_credit_note_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER credit_notes_immutable BEFORE UPDATE ON credit_notes FOR EACH ROW EXECUTE FUNCTION app_credit_note_immutable();

-- Lines: shared document_items table gains two more parents.
ALTER TABLE document_items ADD COLUMN invoice_id uuid, ADD COLUMN credit_note_id uuid,
  ADD COLUMN source_item_id uuid;  -- for credit-note lines: the invoice line being credited
ALTER TABLE document_items ADD FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id) ON DELETE CASCADE;
ALTER TABLE document_items ADD FOREIGN KEY (organization_id, credit_note_id) REFERENCES credit_notes (organization_id, id) ON DELETE CASCADE;
ALTER TABLE document_items ADD FOREIGN KEY (source_item_id) REFERENCES document_items (id);
ALTER TABLE document_items DROP CONSTRAINT document_items_check;
ALTER TABLE document_items ADD CONSTRAINT document_items_one_parent
  CHECK (num_nonnulls(quotation_version_id, sales_order_id, invoice_id, credit_note_id) = 1);
ALTER TABLE document_items ADD CONSTRAINT document_items_source_only_on_credit
  CHECK (source_item_id IS NULL OR credit_note_id IS NOT NULL);
CREATE INDEX document_items_invoice_idx ON document_items (invoice_id, position);
CREATE INDEX document_items_credit_note_idx ON document_items (credit_note_id, position);
CREATE INDEX document_items_source_idx ON document_items (source_item_id);

ALTER TABLE document_events DROP CONSTRAINT document_events_document_type_check;
ALTER TABLE document_events ADD CONSTRAINT document_events_document_type_check
  CHECK (document_type IN ('quotation','sales_order','invoice','credit_note','payment'));

-- ---------------------------------------------------------------- payments (ledger)
CREATE TABLE payments (
  id                uuid PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id),
  number            text NOT NULL,
  company_id        uuid NOT NULL,
  payment_date      date NOT NULL,
  amount            numeric(18,2) NOT NULL CHECK (amount > 0),
  currency          char(3) NOT NULL DEFAULT 'INR',
  method            text NOT NULL CHECK (method IN ('bank_transfer','upi','cash','cheque','card','other')),
  reference         text,
  notes             text,
  status            text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','reversed')),
  amount_allocated  numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount_allocated >= 0),
  amount_refunded   numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount_refunded >= 0),
  unallocated       numeric(18,2) NOT NULL,
  reversed_at       timestamptz,
  reversed_on       date,
  reversal_reason   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  CHECK (unallocated = CASE WHEN status = 'reversed' THEN 0 ELSE amount - amount_allocated - amount_refunded END),
  CHECK (unallocated >= 0),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  CHECK (status <> 'reversed' OR (reversal_reason IS NOT NULL AND reversed_on IS NOT NULL AND amount_allocated = 0 AND amount_refunded = 0))
);
CREATE INDEX payments_company_idx ON payments (organization_id, company_id, payment_date);
-- Payment amount, date, customer and method never change; mistakes are reversed and re-entered.
CREATE FUNCTION app_payment_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.payment_date IS DISTINCT FROM OLD.payment_date
     OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.method IS DISTINCT FROM OLD.method OR (OLD.status = 'reversed' AND NEW.status <> 'reversed') THEN
    RAISE EXCEPTION 'recorded payment % cannot be changed; reverse it instead', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_immutable BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION app_payment_immutable();

-- Allocation of a payment to an invoice. Never deleted: a reversal stamps reversed_at/reversed_on.
CREATE TABLE payment_allocations (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  payment_id       uuid NOT NULL,
  invoice_id       uuid NOT NULL,
  amount           numeric(18,2) NOT NULL CHECK (amount > 0),
  allocated_on     date NOT NULL,
  reversed_at      timestamptz,
  reversed_on      date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  FOREIGN KEY (organization_id, payment_id) REFERENCES payments (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  CHECK ((reversed_at IS NULL) = (reversed_on IS NULL))
);
CREATE INDEX payment_allocations_payment_idx ON payment_allocations (payment_id);
CREATE INDEX payment_allocations_invoice_idx ON payment_allocations (invoice_id);

-- Application of a credit note to an invoice (reduces its balance). Never deleted.
CREATE TABLE credit_applications (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  credit_note_id   uuid NOT NULL,
  invoice_id       uuid NOT NULL,
  amount           numeric(18,2) NOT NULL CHECK (amount > 0),
  applied_on       date NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  FOREIGN KEY (organization_id, credit_note_id) REFERENCES credit_notes (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
CREATE INDEX credit_applications_note_idx ON credit_applications (credit_note_id);
CREATE INDEX credit_applications_invoice_idx ON credit_applications (invoice_id);

-- Money paid back to the customer, out of an unallocated payment or an unapplied credit note.
CREATE TABLE refunds (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id),
  company_id       uuid NOT NULL,
  payment_id       uuid,
  credit_note_id   uuid,
  refund_date      date NOT NULL,
  amount           numeric(18,2) NOT NULL CHECK (amount > 0),
  method           text NOT NULL CHECK (method IN ('bank_transfer','upi','cash','cheque','card','other')),
  reference        text,
  reason           text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, payment_id) REFERENCES payments (organization_id, id),
  FOREIGN KEY (organization_id, credit_note_id) REFERENCES credit_notes (organization_id, id),
  CHECK (num_nonnulls(payment_id, credit_note_id) = 1)
);
CREATE INDEX refunds_company_idx ON refunds (organization_id, company_id, refund_date);

-- Ledger rows are append-only for the application role (reversal is an UPDATE of the stamp columns).
CREATE FUNCTION app_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_TABLE_NAME = 'payment_allocations' AND (NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
       OR NEW.allocated_on IS DISTINCT FROM OLD.allocated_on OR (OLD.reversed_at IS NOT NULL AND NEW.reversed_at IS DISTINCT FROM OLD.reversed_at)) THEN
    RAISE EXCEPTION 'payment allocations can only be reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME IN ('credit_applications','refunds') THEN
    RAISE EXCEPTION '% rows cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_allocations_append_only BEFORE UPDATE OR DELETE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION app_ledger_append_only();
CREATE TRIGGER credit_applications_append_only BEFORE UPDATE OR DELETE ON credit_applications FOR EACH ROW EXECUTE FUNCTION app_ledger_append_only();
CREATE TRIGGER refunds_append_only BEFORE UPDATE OR DELETE ON refunds FOR EACH ROW EXECUTE FUNCTION app_ledger_append_only();

-- ---------------------------------------------------------------- reminders
CREATE TABLE invoice_reminders (
  id               uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  invoice_id       uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('scheduled','manual')),
  offset_days      integer,          -- for scheduled reminders: the offset that triggered it
  email_message_id uuid,
  sent_at          timestamptz NOT NULL,
  created_by       uuid REFERENCES users(id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  CHECK ((kind = 'scheduled') = (offset_days IS NOT NULL))
);
-- A scheduled reminder for a given offset goes out at most once per invoice, even if the job runs twice.
CREATE UNIQUE INDEX invoice_reminders_once ON invoice_reminders (invoice_id, offset_days) WHERE kind = 'scheduled';

-- ---------------------------------------------------------------- email delivery
ALTER TABLE email_messages ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE email_messages ADD COLUMN reply_to text;
CREATE INDEX email_messages_due_idx ON email_messages (next_attempt_at) WHERE status = 'queued';

-- The delivery worker runs without a tenant. These definer functions are the only way it can see
-- messages, and they expose only what delivery needs.
CREATE FUNCTION app_claim_email_messages(p_limit integer, p_now timestamptz)
RETURNS TABLE (id uuid, organization_id uuid, from_name text, to_addresses text[], cc_addresses text[], reply_to text,
               subject text, body_text text, attempts integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_messages m SET status = 'sending', attempts = m.attempts + 1
   WHERE m.id IN (SELECT e.id FROM email_messages e WHERE e.status = 'queued' AND (e.attempts = 0 OR e.next_attempt_at <= p_now)
                   ORDER BY e.next_attempt_at FOR UPDATE SKIP LOCKED LIMIT p_limit)
  RETURNING m.id, m.organization_id, (SELECT o.display_name FROM organizations o WHERE o.id = m.organization_id),
            m.to_addresses, m.cc_addresses, m.reply_to, m.subject, m.body_text, m.attempts
$$;
CREATE FUNCTION app_finish_email_message(p_id uuid, p_ok boolean, p_error text, p_retry_at timestamptz, p_now timestamptz)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_messages SET
    status = CASE WHEN p_ok THEN 'sent' WHEN p_retry_at IS NULL THEN 'failed' ELSE 'queued' END,
    sent_at = CASE WHEN p_ok THEN p_now ELSE NULL END,
    last_error = CASE WHEN p_ok THEN NULL ELSE left(p_error, 1000) END,
    next_attempt_at = coalesce(p_retry_at, next_attempt_at)
  WHERE id = p_id AND status = 'sending'
$$;
-- Messages stuck in 'sending' (worker crashed) go back to the queue.
CREATE FUNCTION app_requeue_stale_email(p_before timestamptz)
RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH r AS (UPDATE email_messages SET status = 'queued' WHERE status = 'sending' AND next_attempt_at < p_before RETURNING 1)
  SELECT count(*)::int FROM r
$$;
-- Organizations whose scheduled reminders should run (the job then works inside each tenant).
CREATE FUNCTION app_orgs_with_open_invoices()
RETURNS TABLE (organization_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT i.organization_id FROM invoices i WHERE i.status IN ('issued','partially_paid')
$$;
CREATE FUNCTION app_find_invoice_share(p_hash bytea)
RETURNS TABLE (organization_id uuid, invoice_id uuid, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT l.organization_id, l.invoice_id, l.expires_at FROM invoice_share_links l
   WHERE l.token_hash = p_hash AND l.revoked_at IS NULL
$$;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_claim_email_messages(integer, timestamptz)',
                           'app_finish_email_message(uuid, boolean, text, timestamptz, timestamptz)',
                           'app_requeue_stale_email(timestamptz)', 'app_orgs_with_open_invoices()',
                           'app_find_invoice_share(bytea)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO veyra_app', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- RLS + grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_settings','invoices','credit_notes','payments','payment_allocations',
                           'credit_applications','refunds','invoice_reminders','invoice_share_links']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO veyra_app', t);
  END LOOP;
END $$;
-- Only drafts can be deleted; anything issued stays for the audit trail.
CREATE FUNCTION app_only_draft_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'only drafts can be deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER invoices_only_draft_delete BEFORE DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION app_only_draft_delete();
CREATE TRIGGER credit_notes_only_draft_delete BEFORE DELETE ON credit_notes FOR EACH ROW EXECUTE FUNCTION app_only_draft_delete();
GRANT DELETE ON invoices, credit_notes TO veyra_app;
GRANT DELETE ON document_items TO veyra_app;

INSERT INTO billing_settings (organization_id) SELECT id FROM organizations ON CONFLICT DO NOTHING;
