-- Reverse of 0009_automation.
DROP FUNCTION app_orgs_for_automation();
DROP TABLE outbox_consumptions;
DROP TABLE automation_rules;
DROP TABLE notifications;
DROP FUNCTION app_notification_guard();
