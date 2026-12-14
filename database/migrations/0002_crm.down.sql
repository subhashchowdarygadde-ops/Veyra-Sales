-- Reverts 0002. Destroys CRM data: development and test databases only.
ALTER TABLE IF EXISTS leads DROP CONSTRAINT IF EXISTS leads_organization_id_converted_deal_id_fkey;
DROP TABLE IF EXISTS entity_tags, tags, activities, deal_stage_history, deals, leads, pipeline_stages, pipelines,
  contacts, addresses, companies, record_sequences CASCADE;
DELETE FROM role_permissions WHERE permission_key IN ('crm:export', 'crm:import');
DELETE FROM permissions WHERE key IN ('crm:export', 'crm:import');
