-- Reverse of 0007_subscriptions. Refuses while any subscription has generated an invoice, because
-- dropping the tables would lose which billing periods were already invoiced.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM subscription_invoices) THEN
    RAISE EXCEPTION '0007_subscriptions cannot be reverted: subscription invoices exist';
  END IF;
END $$;

DROP FUNCTION app_orgs_with_subscription_work();
DROP TABLE subscription_events;
DROP FUNCTION app_subscription_event_append_only();
DROP TABLE subscription_dunning;
DROP TABLE subscription_invoices;
DROP TABLE subscriptions;
DROP FUNCTION app_subscription_guard();
DROP TABLE subscription_plans;
