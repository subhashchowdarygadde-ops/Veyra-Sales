-- Reverse of 0006_online_payments. Refuses while any gateway payment or refund exists, because
-- dropping the columns would lose the link between a payment and the gateway that collected it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM payments WHERE gateway_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM refunds WHERE provider_refund_id IS NOT NULL) THEN
    RAISE EXCEPTION '0006_online_payments cannot be reverted: gateway payments exist';
  END IF;
END $$;

DROP FUNCTION app_orgs_with_gateway_work(timestamptz, timestamptz);
DROP FUNCTION app_find_gateway_by_webhook(text);
DROP INDEX refunds_provider_refund_uniq;
ALTER TABLE refunds DROP COLUMN provider_refund_id;
DROP INDEX payments_provider_payment_uniq;
ALTER TABLE payments DROP CONSTRAINT payments_gateway_check, DROP COLUMN provider_payment_id, DROP COLUMN gateway_id;
DROP TABLE gateway_events;
DROP FUNCTION app_gateway_event_immutable();
DROP TABLE online_payment_attempts;
DROP FUNCTION app_online_attempt_final();
DROP TABLE payment_gateways;
