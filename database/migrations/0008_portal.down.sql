-- Reverse of 0008_portal. Portal decisions on quotations become customer-link decisions, because
-- the older constraint does not know the portal channel.
UPDATE quotations SET decision_channel = 'customer_link' WHERE decision_channel = 'portal';
ALTER TABLE quotations DROP CONSTRAINT quotations_decision_channel_check;
ALTER TABLE quotations ADD CONSTRAINT quotations_decision_channel_check
  CHECK (decision_channel IN ('internal','customer_link'));

DROP FUNCTION app_find_portal_session(bytea);
DROP FUNCTION app_find_portal_link(bytea);
DROP FUNCTION app_portal_access_for_email(citext);
DROP TABLE portal_sessions;
DROP TABLE portal_link_tokens;
DROP FUNCTION app_portal_link_once();
DROP TABLE portal_access;
DROP FUNCTION app_portal_access_guard();
