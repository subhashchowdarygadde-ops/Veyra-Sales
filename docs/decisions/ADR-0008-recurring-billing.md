# ADR-0008: Recurring billing (schedules and subscriptions)

Status: Accepted (16 Dec 2026), Phase 5c.

## Context

Spec Module J asks for recurring plans, frequency, start and end, trials, recurring line items, automatic invoice generation, pause and resume, cancellation, renewal, proration, failed-payment handling, retry schedules and billing history. It also asks to keep a recurring invoice schedule distinct from a subscription contract, and to document the lifecycle.

## Decisions

1. **Two kinds, one engine.** A row in `subscriptions` has `kind`:
   - **Schedule (recurring invoice).** The same lines every N days, weeks, months or years, from a start date until an end date or a number of invoices. It has no plan, trial, term, proration or failed-payment handling. The database refuses those fields on a schedule.
   - **Subscription (contract).** A customer on a plan, or on its own lines, with an optional trial and an optional term. At the end of a term it renews or expires. Increases are prorated, cancellation is now or at period end, and failed payments are followed up.

   Both raise **ordinary invoices** through the invoice service (same numbering, tax engine, immutability, PDFs, customer links and online payment). Nothing about invoices is special-cased.

2. **Lifecycle.**

   ```
   Schedule:      active ⇄ paused        active → completed (end date or count)       active/paused → cancelled
   Subscription:  trialing → active ⇄ past_due        active/past_due ⇄ paused
                  active → expired (term ended, no renewal)       any live → cancelled (now, or at period end)
   ```

   `cancelled`, `expired` and `completed` are final (database trigger). Each change is written to `subscription_events`, which is append-only, and to the audit log. The job acts as the **system** actor.

3. **Billing in advance, from an anchor.** The invoice for a period is raised on the period's first day. Period *n* starts at `anchor + n × interval`, computed from the anchor and never by adding one interval to the previous period. A monthly anchor of 31 January therefore gives 28 February and then 31 March. A period is `[start, end)`. The invoice line says "Service period: 31 Jan 2027 – 27 Feb 2027". The anchor is the start date, or the trial end, and moves only when billing restarts after a pause.

4. **One invoice per period, guaranteed by the database.** `subscription_invoices` has a unique index on (subscription, period start) for period invoices. The engine also processes each subscription under `FOR UPDATE SKIP LOCKED`, so concurrent job runs and "Bill now" cannot both raise a period. After downtime the job catches up period by period: at most 24 per run, each dated the day it is raised, because invoice numbers follow dates.

5. **The organization's day.** "Due today" uses the organization's timezone (`orgToday`), not the server's. The job runs every 15 minutes in each API instance. A day's work is idempotent, so running it more often is harmless.

6. **Failures are recorded, not hidden.** Each period's invoice is built in a savepoint. If it cannot be raised, nothing half-made is left, and the error is stored on the subscription (shown on screen) with one `generation_failed` event. Examples: a customer without the address India requires above ₹50,000, or a deleted tax category. The next run tries again.

7. **Trials.** No invoice during the trial. The first invoice is raised on the day the trial ends. A trial cannot be paused; it can be cancelled, which bills nothing.

8. **Pause and resume.** No invoices while paused. On resume, if the period already invoiced has not ended, nothing changes. Otherwise the calendar restarts on the resume day, and periods during the pause are not billed. `resume_on` resumes by itself.

9. **Terms and renewal.** `term_periods` sets a term of N periods. When the next period would start on or after the term end, the subscription either renews (`renewals + 1`, new term end) or expires. A subscription with no term runs until it is cancelled.

10. **Proration (subscriptions).** A change of lines with `proration: now` during a billed period works like this:
    - For each tax category, the increase in the amount before tax is charged for the remaining days: increase × remaining days ÷ days in the period, rounded half-up to the currency's minor units.
    - The charge goes on a separate proration invoice, taxed in that category.
    - The new lines bill in full from the next period.
    - **Decreases are not refunded.** A refund for unused time is a credit note, raised by a person.

    `proration: next_period` keeps the change pending until the next period starts. Schedules always change from the next invoice.

11. **Cancellation.** "Now" stops all future invoices. "At period end" stops at the end of the period already invoiced, and can be withdrawn until then. No automatic refund or credit note is raised (see 10).

12. **Failed payments (subscriptions).** "Failed payment" means an issued subscription invoice that is still unpaid after its due date. It works like this:
    - The subscription becomes **past due**.
    - **Payment requests** are emailed on the retry days after the due date (default 1, 3 and 7). Each email has a fresh customer link with Pay now. One row per request is kept in `subscription_dunning`.
    - `DUNNING_GRACE_DAYS` (7) after the last request, the **final action** applies: none (stay past due), pause, or cancel.
    - Paying every overdue invoice makes the subscription active again.
    - Subscription invoices with a retry schedule are left out of the general reminder schedule, so customers do not get two sets of emails.

13. **No stored cards or mandates.** "Retry" is a new request for the customer to pay, not an automatic re-charge. Automatic charging would need a stored payment method:
    - Stripe: a customer and an off-session PaymentIntent.
    - Razorpay: tokens, or an e-mandate or UPI Autopay under the RBI e-mandate rules.

    That is a separate decision with its own compliance work. The spec says not to store card information unnecessarily. It is not part of this phase.

14. **Permissions.** Recurring billing uses the invoice permissions, with the same own, team or all scope on `owner_member_id`:
    - `invoice:read` to see it.
    - `invoice:write` to create and change it.
    - `invoice:issue` to issue automatically and to Bill now.

    Plans are catalogue data: `product:write` to manage them, `product:read` or `invoice:read` to list them. No new permissions or role changes were needed.

## Consequences

- An API instance must run the background jobs (it does by default) for invoices to be raised on time. "Bill now" is the manual fallback.
- Price changes to a plan do not change existing subscriptions. A subscription copies the plan's lines when it starts, and they change only through Change lines.
- Usage-based (metered) billing, coupons, automatic card or UPI Autopay charging, and a customer self-service subscription page are not covered. The customer portal (Phase 5d) shows the invoices.
