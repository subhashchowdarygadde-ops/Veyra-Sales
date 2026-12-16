# Testing Strategy

Layers and tools: see `docs/BLUEPRINT.md` §13. Results: `docs/testing/TEST_REPORT.md`.

| Layer | Location | Runs against | Command |
|---|---|---|---|
| Unit (money/GST) | `packages/money/test` | pure functions | `pnpm --filter @veyra-sales/money test` |
| Database (RLS, constraints, migrations) | `database/tests` | real PostgreSQL, fresh DB per run | `pnpm --filter @veyra-sales/database test` |
| API integration (auth, authz, tenant isolation, contracts) | `apps/api/test` | Fastify `inject` + real PostgreSQL | `pnpm --filter @veyra-sales/api test` |
| E2E | `apps/web/tests` | Playwright | India E2E-001…006, UK/UAE/US E2E-GLB-001…003, payments E2E-PAY-001/002, recurring billing E2E-SUB-001, customer portal E2E-PRT-001 |

Rules:
- Real database, no mocks, for anything touching persistence, permissions or money.
- Time-dependent behaviour uses `TestClock` (`apps/api/src/shared/clock.ts`), never `sleep`.
- Every test has an id (`AUTH-001`, `TEN-001`, `FIN-002`, …) used in the report and in defect references.
- Every new endpoint gets: happy path, validation failure, permission denied, cross-tenant access.
- Never weaken an assertion or skip a test to get green; record the defect instead.
- Status vocabulary: written / executed / passed / failed / not tested.

Environment: `TEST_DATABASE_OWNER_URL` (superuser on a disposable server). Test databases `veyra_sales_*test` are dropped and recreated each run.

## Running the browser tests

`cd apps/web && npx playwright test --trace off`. The config starts the API and the web app itself. It uses the installed Chrome channel by default; set `PLAYWRIGHT_EXECUTABLE_PATH` to use another Chromium binary (for example `/opt/pw-browsers/chromium` in cloud sandboxes). The API started for these tests sets `RATE_LIMIT_PER_MINUTE=5000`, because every browser test comes from one IP; production keeps the default limit. Tests that back-date documents compute dates in the organization's time zone (Asia/Kolkata for the India suite), as the API does.

## Online payments

API and browser tests run against a local stand-in for the Stripe API (`apps/api/test/support/stripe-standin.ts`): Checkout Sessions, PaymentIntents, refunds, a hosted checkout page and signed webhooks with real HMAC-SHA256. Playwright starts it on port 4200 and points the API at it (`STRIPE_API_BASE`). The stand-in is not Stripe, so before go-live run this checklist with Stripe test-mode keys and the Stripe CLI (`stripe listen --forward-to <API>/api/v1/webhooks/stripe/<token>`), and record the result in TEST_REPORT.md:

1. Connect with a restricted key (Checkout Sessions write, PaymentIntents read, Refunds write): connection succeeds and shows test mode.
2. Pay with card 4242 4242 4242 4242: invoice paid, receipt reference `pi_…`.
3. Card 4000 0000 0000 0002 (declined): invoice stays open, failure shown on the online payments list.
4. `stripe events resend <event>`: acknowledged as duplicate, no second payment.
5. A delayed method (for example SEPA or ACH test account): "Being confirmed", then paid or failed.
6. Refund part of an overpayment: refund appears in Stripe and on the payment.

Razorpay runs against `apps/api/test/support/razorpay-standin.ts` (Payment Links, refunds, a hosted payment page and signed webhooks), started by Playwright on port 4201 (`RAZORPAY_API_BASE`). Before go-live, with Razorpay test-mode keys (`rzp_test_…`) and a webhook added in the Razorpay dashboard (Test mode) pointing at a public HTTPS URL for `/api/v1/webhooks/razorpay/<token>`, with the secret entered in VEYRA Sales and the events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`:

1. Connect with the key id and key secret: shows test mode; a wrong secret is refused.
2. Pay an INR invoice through the link with Razorpay's test card or test UPI id (`success@razorpay`): invoice paid, receipt reference `pay_…`.
3. A failing test payment (`failure@razorpay`): invoice stays open, link still payable.
4. Resend the webhook from the dashboard: acknowledged as duplicate, no second payment.
5. Let a link expire (or cancel it in the dashboard): the attempt shows Expired; paying again creates a new link.
6. Refund part of an overpayment: refund appears in Razorpay (`rfnd_…`) and on the payment.
7. With Stripe also connected: an INR invoice offers Razorpay, a USD invoice offers Stripe.

## Recurring billing

`apps/api/test/subscriptions.test.ts` (SUB-*) and `database/tests/subscription-schema.test.ts` (DB-SUB-*) drive the billing engine (`SubscriptionService.runDue`) directly with a `TestClock`; move time with the `at(date)` helper rather than waiting for the 15-minute job. Expected amounts and dates are worked by hand in comments. Cases every change to the engine must keep passing:

1. Month-end anchors clamp and recover (31 Jan, 28 Feb, 31 Mar).
2. Downtime catch-up raises each missed period once, at most 24 per run.
3. Two engine runs at the same moment raise one invoice per period (unique index plus `FOR UPDATE SKIP LOCKED`).
4. A failing period is recorded once in `last_error` and does not block other subscriptions.
5. Proration is by days, rounded half-up per tax category, and only increases are charged now.
6. Dunning: past due on the due date, payment requests on the retry days, the final action after the grace period, recovery when the invoice is paid.

E2E-SUB-001 covers the screens: plan, subscription, first invoice, pause, resume and cancel at period end. Before go-live, on staging with jobs enabled, let a monthly test subscription run across a month end and confirm the invoice number, dates, email and payment link of each period.

## Customer portal

`apps/api/test/portal.test.ts` (PRT-*) and `database/tests/portal-schema.test.ts` (DB-PRT-*) read sign-in links from the outgoing email queue, the way a customer receives them, and move the `TestClock` to test link expiry (7 days, 15 minutes), the 60-minute idle limit and the 12-hour session limit. Cases every change to the portal must keep passing:

1. A link works once; an expired, used or made-up link answers 401.
2. A staff session cannot read `/portal/*`, and a portal session cannot read staff routes.
3. Asking for a link answers the same for any address and stops after 3 links in 15 minutes.
4. Revoking access ends every session at once.
5. Drafts, void documents and other customers' (or organizations') documents answer 404.
6. Starting to pay online records no payment.

E2E-PRT-001 runs the whole journey in two browsers (seller and customer). It reads the invitation email from the E2E database with the owner connection (`E2E_DATABASE_OWNER_URL`). Before go-live, with the production email provider, send a real invitation and sign-in link and check they arrive and open the portal.

## Reports

`apps/api/test/reports.test.ts` (RPT-*) builds leads, deals, quotations, invoices, payments, credit notes and subscriptions through the API, and checks every report against figures worked out by hand in the test's comments. Lead creation times are set directly in the database to place leads inside or outside the period. The `TestClock` is moved to check overdue invoices, ageing buckets and quotations that have expired. Cases every change to reports must keep passing:

1. Each role sees only the reports its permissions allow; the others answer 403.
2. A sales rep's figures cover only their own records, and the owner filter narrows a manager's.
3. Amounts are totalled per currency, void invoices and reversed payments are not totalled, and money has the currency's minor units.
4. CSV has label headers, rows then totals, and writes `report.exported` to the audit log.

E2E-RPT-001 runs the catalogue, the invoice register (totals, status filter, CSV download, drill-down to the invoice) and customer revenue in the browser.

## Dashboard

`apps/api/test/dashboard.test.ts` (DSH-*) creates leads, deals in two currencies, invoices, payments, quotations and activities, sets the creation times that PostgreSQL stamps itself, and checks every figure against hand-worked values. It moves the `TestClock` to check overdue amounts, deals going quiet, lapsed quotations and the end of "recently won". Cases every change to the dashboard must keep passing:

1. A block the role cannot read is `null` (a billing executive gets no lead or deal figures).
2. A sales rep sees only their own records, and an owner or team filter cannot widen that.
3. Period figures change with the dates; today figures (pipeline, outstanding, action lists) do not.
4. Amounts stay per currency.

E2E-DSH-001 checks the tiles, the action center, the period filter and a drill-down from the action center in the browser.

## Notifications and automation

`database/tests/automation-schema.test.ts` (DB-AUT-*) checks forced row-level security, one notification per recipient and dedupe key, read-once, and one consumption per outbox event. `apps/api/test/automation.test.ts` (AUT-*, NTF-*) runs the engine directly (`AutomationService.runForOrg`) on a real database. Outbox events are stamped by PostgreSQL with real time, so "later" in these tests is measured from the real time, not from the fixed test date. Cases every change must keep passing:

1. Each rule notifies the right people, never the person who acted.
2. Running twice adds nothing, and old or disabled events are not announced later.
3. A new quiet spell or a new due date notifies again; the same one does not.
4. Email copies are queued only for rules with email on, and link to `WEB_PUBLIC_URL`.
5. Nobody can read or mark another member's notifications.

E2E-AUT-001 turns on an email copy, checks the rules now, follows the unread badge to Notifications, opens the reminder and sees the badge clear.

## API and event contracts

`packages/contracts/test/contracts.test.ts` (CON-*) checks the event catalogue itself: names, versions, closed payloads, that bad payloads (unknown type, wrong version or subject, money as a number or with a thousands separator, missing or extra fields) are refused, and that the published JSON Schema file and `event-catalogue.md` match the code. `apps/api/test/contracts.test.ts` checks the API side:

1. API-OAS-001: the committed `docs/api/openapi.json` equals what the routes generate, is valid OpenAPI 3.0.3 (`@apidevtools/swagger-parser`), and every operation has a summary, a unique operationId and its security; no summary is left for a removed route.
2. API-OAS-002: every operation that needs a staff or portal session answers an anonymous call with 401, even with an invalid body.
3. API-CON-001: every event type the code writes is in the catalogue, every catalogued type is written somewhere, and nothing inserts into `outbox_events` except the checked writer.

Because `enqueueEvent` checks every event, the whole API suite also checks the payloads it writes: it writes all 31 event types at least once (measured on 16 Dec 2026). After changing a route or an event, regenerate with `pnpm --filter @veyra-sales/api openapi` and `pnpm --filter @veyra-sales/contracts generate`.

## Security

`database/tests/security-schema.test.ts` (DB-SEC-*) checks the whole schema, so it also covers future migrations: every table except the global identity tables has forced row-level security and a policy; the app role cannot bypass RLS, create objects or delete identity and audit records; every SECURITY DEFINER function pins `search_path` and is not executable by PUBLIC. `apps/api/test/security.test.ts` (SEC-*) moves the test clock to check the idle limit, the lockout and its expiry, password change, the reset link (single use, expiry, per-account limit, no enumeration, only the hash stored), that system emails are invisible to organizations, and the production start-up checks. E2E-SEC-001 runs change, forgot and reset in the browser under the production build's Content Security Policy, which every other browser test also runs under. The findings these tests guard are listed in `docs/security/SECURITY_REVIEW.md`.

## Performance, backup and containers

`database/tests/performance-schema.test.ts` (DB-PERF-*) checks query plans as the app role with row-level security on: the email and phone duplicate checks use their indexes with the looked-up value in the index condition (and the old `citext` comparison does not), stored emails must be lower case, and list pages read from the `(created_at, id)` index. `database/tests/backup-drill.test.ts` (DB-BKP-*) runs the backup and restore drill on a real database and proves it detects a changed or deleted row.

The load test is not part of `pnpm test` (it takes several minutes and needs a large dataset): run `apps/api/test/perf/seed-volume.ts` then `load-test.ts` as described in `docs/performance/PERFORMANCE_REPORT.md`.

The CI `containers` job builds the three images in `infra/docker`, runs the migrations into a fresh PostgreSQL, starts the API in production mode and the web app, and checks readiness, the security headers, that the web server proxies the API, and that both containers report healthy.
