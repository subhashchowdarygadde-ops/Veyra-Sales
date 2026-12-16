-- Phase 7c performance (docs/performance/PERFORMANCE_REPORT.md).
-- Under forced row-level security PostgreSQL only uses a predicate as an index condition when its
-- operator is LEAKPROOF. citext's "=" is not, so "email = $1" on leads and contacts could not use an
-- index and scanned every row of the organization: duplicate checks, and so lead import, slowed as
-- the tables grew. citext -> text is a binary cast and text "=" is leakproof, so the API now compares
-- email::text with an already lower-cased value, served by the expression indexes below.
-- The CHECK constraints make "stored emails are lower case" a database rule, so the text comparison
-- finds every match the case-insensitive one did. leads.phone had no index at all.

ALTER TABLE leads ADD CONSTRAINT leads_email_lower CHECK (email::text = lower(email::text));
ALTER TABLE contacts ADD CONSTRAINT contacts_email_lower CHECK (email::text = lower(email::text));

DROP INDEX leads_email_idx;
CREATE INDEX leads_email_text_idx ON leads (organization_id, (email::text)) WHERE email IS NOT NULL;
CREATE INDEX leads_phone_idx ON leads (organization_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX contacts_email_text_idx ON contacts (organization_id, (email::text))
  WHERE email IS NOT NULL AND archived_at IS NULL;

-- Every list screen pages newest first by (created_at, id). Without an index on that order each page
-- read and sorted all of the organization's rows (14 ms for 20,000 leads); with it a page reads 51.
CREATE INDEX leads_list_idx ON leads (organization_id, created_at DESC, id DESC);
CREATE INDEX contacts_list_idx ON contacts (organization_id, created_at DESC, id DESC);
CREATE INDEX companies_list_idx ON companies (organization_id, created_at DESC, id DESC);
CREATE INDEX deals_list_idx ON deals (organization_id, created_at DESC, id DESC);
CREATE INDEX activities_list_idx ON activities (organization_id, created_at DESC, id DESC);
CREATE INDEX quotations_list_idx ON quotations (organization_id, created_at DESC, id DESC);
CREATE INDEX sales_orders_list_idx ON sales_orders (organization_id, created_at DESC, id DESC);
CREATE INDEX products_list_idx ON products (organization_id, created_at DESC, id DESC);
CREATE INDEX invoices_list_idx ON invoices (organization_id, created_at DESC, id DESC);
CREATE INDEX payments_list_idx ON payments (organization_id, created_at DESC, id DESC);
CREATE INDEX credit_notes_list_idx ON credit_notes (organization_id, created_at DESC, id DESC);
CREATE INDEX subscriptions_list_idx ON subscriptions (organization_id, created_at DESC, id DESC);
