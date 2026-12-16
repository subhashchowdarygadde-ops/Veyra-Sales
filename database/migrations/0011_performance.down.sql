-- Reverse of 0011_performance.
DROP INDEX subscriptions_list_idx;
DROP INDEX credit_notes_list_idx;
DROP INDEX payments_list_idx;
DROP INDEX invoices_list_idx;
DROP INDEX products_list_idx;
DROP INDEX sales_orders_list_idx;
DROP INDEX quotations_list_idx;
DROP INDEX activities_list_idx;
DROP INDEX deals_list_idx;
DROP INDEX companies_list_idx;
DROP INDEX contacts_list_idx;
DROP INDEX leads_list_idx;
DROP INDEX contacts_email_text_idx;
DROP INDEX leads_phone_idx;
DROP INDEX leads_email_text_idx;
CREATE INDEX leads_email_idx ON leads (organization_id, email);
ALTER TABLE contacts DROP CONSTRAINT contacts_email_lower;
ALTER TABLE leads DROP CONSTRAINT leads_email_lower;
