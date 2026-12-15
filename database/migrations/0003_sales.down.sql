-- Reverts 0003. Destroys catalogue, quotation and sales order data: development and test databases only.
DROP FUNCTION IF EXISTS app_find_quotation_share(bytea);
ALTER TABLE IF EXISTS quotations DROP CONSTRAINT IF EXISTS quotations_organization_id_current_version_id_fkey;
ALTER TABLE companies DROP COLUMN IF EXISTS price_list_id;
DROP TABLE IF EXISTS email_messages, document_events, document_items, sales_orders, quotation_versions, quotations,
  deal_items, price_list_items, price_lists, products, product_categories, tax_rates, tax_categories,
  sales_settings CASCADE;
