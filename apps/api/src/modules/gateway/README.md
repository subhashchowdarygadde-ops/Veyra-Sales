# Gateway module (online payments)

Connected payment gateways, hosted checkout for invoices, signed webhooks, reconciliation and gateway refunds. Decision record: `docs/decisions/ADR-0007-online-payments.md`.

- Public API: `index.ts`. Depends on `billing` (invoice share links, `recordPaymentTx`, invoice loading), `organization` (permissions), `sales` (document history) and `catalogue` (`orgToday`). Billing does not depend on this module.
- `domain/adapter.ts`: the provider-independent `PaymentGatewayAdapter` contract and its errors.
- `infrastructure/stripe.ts`: Stripe Checkout Sessions, read-back with the PaymentIntent expanded, refunds, webhook signature verification. `infrastructure/razorpay.ts`: Razorpay Payment Links, read-back, cancel, refunds and webhook signature verification. `infrastructure/http.ts`: form encoding and error mapping.
- `application/gateway-service.ts`: connect (verify keys, encrypt, store), update (webhook secret, on/off), test.
- `application/online-payment-service.ts`: start a checkout (customer link or staff payment link), `reconcile` (the only place money is recorded), webhook receipt and processing, background retries (`runPending`, run by `jobs.ts`), the customer return page status, the reconciliation list, review resolution, gateway refunds.
- Rules that must not be broken: money is recorded only from the gateway's read-back, under the attempt row lock; webhook bodies are verified on the exact raw bytes; secrets are never returned or logged.

Tests: `apps/api/test/online-payments.test.ts` (against `test/support/stripe-standin.ts`), `apps/api/test/razorpay-payments.test.ts` (against `test/support/razorpay-standin.ts`), `database/tests/rls.test.ts` (migration round trip), `apps/web/tests/online.spec.ts` and `razorpay.spec.ts`.
