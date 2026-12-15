# ADR-0007: Online payments through the seller's own gateway account

Status: Accepted (16 Dec 2026). The product owner chose "seller pastes own API keys" over a platform account (Stripe Connect / Razorpay Route).

## Context

Phase 5 adds online payments (spec Module K): hosted checkout, webhooks, failed and pending payments, refunds, duplicate-event protection and reconciliation, provider-independent, Stripe first and Razorpay second. The spec also says a gateway's success response is not enough to mark an invoice paid: the authoritative gateway state must be verified.

## Decisions

1. **Each organization connects its own gateway account.** It pastes a secret or restricted key and the webhook signing secret. No VEYRA platform account, no Connect/Route onboarding, no money flowing through VEYRA. A platform model can be added later as another way to obtain credentials; invoices, payments and the adapter contract do not change.
2. **Keys are encrypted at rest** with AES-256-GCM (`apps/api/src/shared/secrets.ts`). The key (`GATEWAY_SECRETS_KEY`) lives outside the database, in the secret manager. The organization id is bound as additional authenticated data, so a ciphertext copied into another tenant's row does not decrypt. Keys are verified with the gateway before they are stored, never returned by the API (only a hint such as `sk_test_…4242`), and redacted in audit entries.
3. **Provider-independent adapter.** `modules/gateway/domain/adapter.ts` defines `PaymentGatewayAdapter`: verify credentials, create a hosted checkout, read a checkout back, expire it, refund, verify a webhook. Amounts cross the boundary as integer minor units in strings. Stripe is implemented (Checkout Sessions, API version `2026-11-18.endive`); Razorpay is next.
4. **Only the gateway's own record settles an invoice.** Every source of news (a signed webhook, the customer returning to the invoice page, the background job, a staff "check status") calls one `reconcile` function, which reads the checkout from the gateway API and applies it while holding a row lock on the attempt. A browser redirect never records money. A webhook only says "look again".
5. **Webhooks**: one URL per connected gateway (`/api/v1/webhooks/{provider}/{random token}`). The token routes the request to the tenant; the HMAC signature over the exact raw body authenticates it (5-minute tolerance; any of several `v1` signatures may match while a secret is rolled). Each event is stored once per gateway event id (unique constraint), so a repeated delivery is acknowledged and ignored. Processing failures are kept and retried with exponential backoff (1 minute doubling to 6 hours, 12 tries).
6. **Duplicate money is impossible at the database level.** A gateway payment id can be recorded once per gateway (`payments_provider_payment_uniq`); a settled attempt cannot be reopened (trigger).
7. **Differences are recorded and flagged, never hidden.** If the gateway reports a different amount or currency, or the invoice was settled another way meanwhile, the money actually received is recorded, allocated up to the invoice balance, any excess kept as customer credit, and the attempt is flagged "needs review" until a person marks it reviewed.
8. **Refunds** of online payments go through the gateway (`POST /payments/{id}/gateway-refund`), limited to the payment's unallocated amount, with a mandatory Idempotency-Key.
9. **Tests use a local stand-in for the Stripe API** (`apps/api/test/support/stripe-standin.ts`): it implements the endpoints we call, a hosted checkout page and signed webhook delivery with real HMAC. Our own code (signature checks, reconciliation, ledger, database) runs for real. Behaviour against Stripe itself must be confirmed with test-mode keys before go-live (docs/testing/TESTING.md); it has not been run from this environment, which cannot reach api.stripe.com.

## Consequences

- Sellers must add the webhook endpoint in their gateway dashboard; the settings page shows the URL and the events to send.
- Losing `GATEWAY_SECRETS_KEY` means every organization re-enters its keys. Rotation (a version byte is reserved) is a later task.
- Payment method choice (cards, UPI, wallets) is configured in the seller's gateway dashboard, not in VEYRA Sales.
