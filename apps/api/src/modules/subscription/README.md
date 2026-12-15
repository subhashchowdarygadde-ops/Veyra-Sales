# Subscription module

Recurring billing: plans, recurring invoice schedules and subscription contracts (ADR-0008, migration `0007_subscriptions`).

- Public API: `index.ts`. Depends on `billing` (invoice drafting and issuing in the caller's transaction, share links, email queue) and `organization` (permissions). Nothing depends on it except `app.ts` and `jobs.ts`.
- `domain/schedule.ts`: pure date and money helpers. Periods are counted from the billing anchor (`periodStart(anchor, unit, count, index)`), so a 31st anchor gives 28 Feb then 31 Mar instead of drifting. Proration is by days, half-up, per tax category.
- `application/subscription-service.ts`:
  - Plans: list, create, update (currency and frequency are fixed once created).
  - Subscriptions: create, update, change lines (proration now or from the next period), pause, resume, cancel (now or at period end), undo cancel, bill now, detail with invoices, payment requests, history and the next invoices.
  - Engine `runDue`: locks due rows with `FOR UPDATE SKIP LOCKED`, raises at most 24 periods per subscription per run, one savepoint per period, records a failure once in `last_error`. Dunning marks a subscription past due, sends payment requests on the retry days and applies the final action after `DUNNING_GRACE_DAYS`.
- `presentation/routes.ts`: `/subscription-plans` and `/subscriptions` (see API_DOCUMENTATION, Phase 5c).
- Permissions: invoice read/write for subscriptions, product:write for plans. Sales reps see their own customers' subscriptions only.
- Rules that must not be broken: one invoice per subscription period (unique index); an ended subscription stays ended, and its kind, customer and currency never change (DB trigger); subscription history is append-only; money is decimal strings end to end. No card or UPI mandate is charged automatically: every period is an invoice that the customer pays.

Tests: `apps/api/test/subscriptions.test.ts`, `database/tests/subscription-schema.test.ts`, `apps/web/tests/subscriptions.spec.ts`.
