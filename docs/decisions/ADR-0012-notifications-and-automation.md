# ADR-0012: Notifications and workflow automation

Status: Accepted (16 Dec 2026), Phase 6c.

## Context

Phase 6 of the spec includes notifications, reminders and workflow automation. Spec §3 (intelligent automation) lists follow-up reminders, stale opportunities, overdue quotations, invoice reminders, deal stage transitions, customer inactivity and payment status changes. Customer-facing invoice reminders by email already exist (Phase 4, Billing settings). What was missing is telling **the team**: in the app, and by email when they want it.

A full workflow builder (triggers, conditions and actions designed by each customer) is a large product in itself. It is easy to misconfigure, and the spec does not ask for one.

## Decisions

1. **Built-in rules with settings, not a rule builder.** Nine rules ship in code (`modules/automation/domain/rules.ts`). Each organization can turn a rule on or off and add an email copy, and where a rule has a number of days, change it. Rules and their recipients:

   | Rule | Kind | Who is told | Default |
   |---|---|---|---|
   | Follow-up reminders | scheduled | assignee, when the reminder time (or due time) passes | on |
   | Deals going quiet | scheduled | deal owner, after N days with no activity or stage change | on, 14 days |
   | Quotations about to expire | scheduled | quotation owner, N days before valid-until and again when it lapses unanswered | on, 3 days |
   | Overdue invoices | scheduled | invoice owner, once per due date | on |
   | Inactive customers | scheduled | customer's owner, after N days with no activity, invoice or payment | off, 60 days |
   | Leads and deals assigned | event | the new owner, when someone else gives them a lead or deal | on |
   | Deals won or lost | event | deal owner and the managers of the owner's teams | on |
   | Quotation answers | event | quotation owner | on |
   | Payments received | event | owner of each invoice the payment was applied to | on |

   Settings are stored in `automation_rules`. A missing row means the defaults. Viewing needs `org:read`; changing needs `org:manage` (owners and administrators). Every change is audited (`automation_rule.updated`).

2. **Event rules read the transactional outbox.** Domain events are already written in the same transaction as the change (ADR-0005). The automation job reads new `outbox_events` of the handled types, claimed with `FOR UPDATE SKIP LOCKED`, and records each one in `outbox_consumptions` (unique per consumer and event), so an event is handled once even with several workers. `lead.assigned` and `deal.assigned` were added for owner changes. Two cases mark an event as handled without notifying:
   - Events older than 48 hours when first seen, so turning the feature on in an existing organization does not announce old news.
   - Events whose rule is off. Turning the rule on later does not replay them.

   A failing event rolls back to a savepoint, is counted as an error and is marked handled, so it cannot block the events after it.

3. **Scheduled rules look at the records on every run, with a dedupe key.** Every notification has a `dedupe_key`, unique per recipient (database constraint). For example:
   - `invoice_overdue:<invoice>:<due date>`
   - `stale_deal:<deal>:<last touch>`
   - `follow_up:<activity>:<reminder time>`
   - `event:<event id>`

   So the same situation notifies a person once however often the job runs. A new situation notifies again: a new quiet spell after fresh activity, or a new due date. Follow-ups more than 7 days past due and quotations more than 30 days past expiry are left to the dashboard rather than announced late.

4. **Nobody is told about their own action.** Event notifications skip the member whose user caused the event (`outbox_events.actor_id`). Recipients must be active members.

5. **Notifications are private to the recipient.** `/notifications` endpoints only ever read and mark the signed-in member's rows. Another member, an administrator or another organization gets 404. Rows cannot be edited apart from setting `read_at` once, and cannot be deleted (trigger and column grants). Links are app paths only (`^/...`).

6. **Email copies use the existing email queue.** When a rule's email setting is on, the notification is also queued in `email_messages` (`related_type = 'notification'`) to the member's sign-in address, with a link built from `WEB_PUBLIC_URL`. Delivery, retries and SES configuration are those of Phase 4.

7. **The job.** `AutomationService.runDue()` runs every 5 minutes on the jobs worker, for every organization with active members (`app_orgs_for_automation()`, SECURITY DEFINER). Each organization runs inside its own tenant transaction. Owners can also press **Check rules now** (`POST /automation/run`).

## Consequences

- Teams get reminders without configuring anything, and owners can tune or silence each rule.
- Notification history grows with use. Phase 7 can add a retention job (for example, deleting read notifications after a year) if needed.
- Not built: a custom rule builder, actions other than notify and email (for example, creating tasks automatically), per-person mute settings, and push notifications. These can be added on the same tables.
