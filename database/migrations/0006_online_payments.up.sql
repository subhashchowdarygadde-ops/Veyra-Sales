-- VEYRA Sales: online payments (Phase 5a).
-- Each organization connects its own gateway account (Stripe first, Razorpay next) with keys that are
-- stored encrypted by the API (AES-256-GCM, key outside the database). A customer pays an invoice on
-- the gateway's hosted checkout; the invoice is settled only from the gateway's authoritative state
-- (a signed webhook followed by a read-back of the checkout from the gateway API), never from a
-- browser redirect. Webhook events are stored once per gateway event id, so duplicates are no-ops.

-- ---------------------------------------------------------------- connected gateways
CREATE TABLE payment_gateways (
  id                  uuid PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id),
  provider            text NOT NULL CHECK (provider IN ('stripe','razorpay')),
  mode                text NOT NULL CHECK (mode IN ('test','live')),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  -- Not secret: Stripe publishable key or Razorpay key id.
  public_key          text CHECK (length(public_key) <= 200),
  -- Ciphertext of the secret API key and the webhook signing secret (see apps/api/src/shared/secrets.ts).
  secret_key_enc      bytea NOT NULL,
  webhook_secret_enc  bytea,
  secret_key_hint     text NOT NULL CHECK (secret_key_hint ~ '^[A-Za-z0-9_]{0,12}…[A-Za-z0-9]{4}$'),
  -- Random path segment of this gateway's webhook URL. Routing only: every event is also signature-checked.
  webhook_path_token  text NOT NULL UNIQUE CHECK (webhook_path_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  -- Account id read back from the gateway when the keys were verified.
  account_id          text,
  verified_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, provider)
);
CREATE TRIGGER payment_gateways_updated_at BEFORE UPDATE ON payment_gateways FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- checkout attempts
-- One attempt = one hosted checkout for one invoice. Status follows the gateway:
-- open -> processing (bank debits, UPI collect) -> succeeded | failed; open -> expired | cancelled.
CREATE TABLE online_payment_attempts (
  id                   uuid PRIMARY KEY,
  organization_id      uuid NOT NULL REFERENCES organizations(id),
  gateway_id           uuid NOT NULL,
  provider             text NOT NULL CHECK (provider IN ('stripe','razorpay')),
  invoice_id           uuid NOT NULL,
  company_id           uuid NOT NULL,
  amount               numeric NOT NULL CHECK (amount > 0),
  currency             char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status               text NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open','processing','succeeded','failed','expired','cancelled')),
  provider_session_id  text,
  provider_payment_id  text,
  checkout_url         text,
  expires_at           timestamptz,
  -- What the gateway reported as paid, when it differs from `amount` (flagged for review).
  amount_received      numeric,
  needs_review         boolean NOT NULL DEFAULT false,
  review_reason        text,
  failure_code         text,
  failure_message      text,
  payment_id           uuid,
  initiated_by         text NOT NULL CHECK (initiated_by IN ('customer','user')),
  initiated_by_user    uuid REFERENCES users(id),
  last_checked_at      timestamptz,
  completed_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, gateway_id) REFERENCES payment_gateways (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  FOREIGN KEY (organization_id, company_id) REFERENCES companies (organization_id, id),
  FOREIGN KEY (organization_id, payment_id) REFERENCES payments (organization_id, id),
  CHECK ((status = 'succeeded') = (payment_id IS NOT NULL)),
  CHECK (status IN ('open','processing') OR completed_at IS NOT NULL),
  CHECK (NOT needs_review OR review_reason IS NOT NULL)
);
CREATE UNIQUE INDEX online_payment_attempts_session_uniq ON online_payment_attempts (provider, provider_session_id)
  WHERE provider_session_id IS NOT NULL;
CREATE INDEX online_payment_attempts_invoice_idx ON online_payment_attempts (organization_id, invoice_id, created_at DESC);
CREATE INDEX online_payment_attempts_open_idx ON online_payment_attempts (organization_id, status)
  WHERE status IN ('open','processing');
CREATE TRIGGER online_payment_attempts_updated_at BEFORE UPDATE ON online_payment_attempts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER online_payment_attempts_scale_money BEFORE INSERT OR UPDATE ON online_payment_attempts
  FOR EACH ROW EXECUTE FUNCTION app_scale_money('amount','amount_received');

-- A settled attempt is final.
CREATE FUNCTION app_online_attempt_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('succeeded','failed','expired','cancelled') AND
     (NEW.status IS DISTINCT FROM OLD.status OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
      OR NEW.amount IS DISTINCT FROM OLD.amount) THEN
    RAISE EXCEPTION 'online payment attempt % is already %', OLD.id, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'online payment attempt % amount, currency and invoice cannot change', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER online_payment_attempts_final BEFORE UPDATE ON online_payment_attempts
  FOR EACH ROW EXECUTE FUNCTION app_online_attempt_final();

-- ---------------------------------------------------------------- webhook inbox
-- Every signature-verified event, once per gateway event id. Processing is retried with backoff
-- until it succeeds; the payload is kept for audit and replay.
CREATE TABLE gateway_events (
  id                 uuid PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organizations(id),
  gateway_id         uuid NOT NULL,
  provider           text NOT NULL CHECK (provider IN ('stripe','razorpay')),
  provider_event_id  text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 200),
  event_type         text NOT NULL,
  object_id          text,
  livemode           boolean NOT NULL,
  payload            jsonb NOT NULL,
  status             text NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','ignored','failed')),
  attempts           integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error         text,
  next_attempt_at    timestamptz,
  received_at        timestamptz NOT NULL DEFAULT now(),
  processed_at       timestamptz,
  FOREIGN KEY (organization_id, gateway_id) REFERENCES payment_gateways (organization_id, id),
  UNIQUE (organization_id, provider, provider_event_id),
  CHECK ((status IN ('processed','ignored')) = (processed_at IS NOT NULL))
);
CREATE INDEX gateway_events_retry_idx ON gateway_events (next_attempt_at) WHERE status IN ('received','failed');

CREATE FUNCTION app_gateway_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id
     OR NEW.event_type IS DISTINCT FROM OLD.event_type OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'gateway event % cannot be changed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gateway_events_immutable BEFORE UPDATE ON gateway_events FOR EACH ROW EXECUTE FUNCTION app_gateway_event_immutable();

-- ---------------------------------------------------------------- payments and refunds from a gateway
ALTER TABLE payments
  ADD COLUMN gateway_id uuid,
  ADD COLUMN provider_payment_id text,
  ADD FOREIGN KEY (organization_id, gateway_id) REFERENCES payment_gateways (organization_id, id),
  ADD CONSTRAINT payments_gateway_check CHECK ((gateway_id IS NULL) = (provider_payment_id IS NULL));
-- The same gateway payment can never be recorded twice.
CREATE UNIQUE INDEX payments_provider_payment_uniq ON payments (organization_id, gateway_id, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
ALTER TABLE refunds ADD COLUMN provider_refund_id text;
CREATE UNIQUE INDEX refunds_provider_refund_uniq ON refunds (organization_id, provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;

-- ---------------------------------------------------------------- lookups without a tenant
-- Webhooks arrive without a session: find the gateway (and so the tenant) by its webhook path token.
CREATE FUNCTION app_find_gateway_by_webhook(p_token text)
RETURNS TABLE (organization_id uuid, gateway_id uuid, provider text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT g.organization_id, g.id, g.provider FROM payment_gateways g
   WHERE g.webhook_path_token = p_token AND g.status = 'active'
$$;
-- Background jobs: organizations with webhook events to retry or open checkouts to check.
CREATE FUNCTION app_orgs_with_gateway_work(p_now timestamptz, p_stale timestamptz)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM gateway_events
   WHERE status IN ('received','failed') AND (next_attempt_at IS NULL OR next_attempt_at <= p_now)
  UNION
  SELECT organization_id FROM online_payment_attempts
   WHERE status IN ('open','processing') AND coalesce(last_checked_at, created_at) <= p_stale
$$;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_find_gateway_by_webhook(text)', 'app_orgs_with_gateway_work(timestamptz, timestamptz)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO veyra_app', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- RLS + grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_gateways','online_payment_attempts','gateway_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO veyra_app', t);
  END LOOP;
END $$;
