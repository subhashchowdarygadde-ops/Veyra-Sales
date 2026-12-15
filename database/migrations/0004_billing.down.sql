DROP FUNCTION IF EXISTS app_claim_email_messages(integer, timestamptz);
DROP FUNCTION IF EXISTS app_finish_email_message(uuid, boolean, text, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS app_requeue_stale_email(timestamptz);
DROP FUNCTION IF EXISTS app_orgs_with_open_invoices();
DROP FUNCTION IF EXISTS app_find_invoice_share(bytea);
DROP INDEX IF EXISTS email_messages_due_idx;
ALTER TABLE email_messages DROP COLUMN IF EXISTS next_attempt_at, DROP COLUMN IF EXISTS reply_to;

DROP TABLE IF EXISTS invoice_share_links, invoice_reminders, refunds, credit_applications, payment_allocations, payments;

DELETE FROM document_events WHERE document_type IN ('invoice','credit_note','payment');
ALTER TABLE document_events DROP CONSTRAINT document_events_document_type_check;
ALTER TABLE document_events ADD CONSTRAINT document_events_document_type_check
  CHECK (document_type IN ('quotation','sales_order'));

DELETE FROM document_items WHERE invoice_id IS NOT NULL OR credit_note_id IS NOT NULL;
ALTER TABLE document_items DROP CONSTRAINT document_items_one_parent;
ALTER TABLE document_items DROP CONSTRAINT document_items_source_only_on_credit;
ALTER TABLE document_items DROP COLUMN source_item_id, DROP COLUMN credit_note_id, DROP COLUMN invoice_id;
ALTER TABLE document_items ADD CONSTRAINT document_items_check CHECK (num_nonnulls(quotation_version_id, sales_order_id) = 1);

DROP TABLE IF EXISTS credit_notes, invoices, billing_settings;
DROP FUNCTION IF EXISTS app_invoice_immutable();
DROP FUNCTION IF EXISTS app_credit_note_immutable();
DROP FUNCTION IF EXISTS app_payment_immutable();
DROP FUNCTION IF EXISTS app_ledger_append_only();
DROP FUNCTION IF EXISTS app_only_draft_delete();
