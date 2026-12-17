# VEYRA Sales API

- Base path: `/api/v1`. Machine-readable spec: `GET /api/v1/openapi.json`, committed as [`docs/api/openapi.json`](openapi.json) (OpenAPI 3.0.3, 226 operations). Interactive docs (non-production): `/api/docs`.
- Every operation in the spec has a summary, a stable `operationId`, its security (`staffSession`, `portalSession`, plus `csrfToken` on state-changing calls, or none for public routes) and its error responses. After changing a route, run `pnpm --filter @veyra-sales/api openapi`; API-OAS-001 fails while the committed file is stale or a route has no summary (ADR-0013).
- An anonymous call to any route that needs a staff or portal session gets `401 unauthenticated` before its body is parsed or validated.
- Staff sessions end after 60 minutes without a request and after 12 hours in all. After 10 wrong passwords in a row, `POST /auth/login` answers 401 for that account for 15 minutes even with the right password (ADR-0014).
- Events: [`docs/integration-contracts/event-catalogue.md`](../integration-contracts/event-catalogue.md).
- Conventions (envelopes, errors, pagination, money, time, idempotency): `docs/integration-contracts/api-standards.md`.
- Auth: session cookie from `/auth/signup`, `/auth/login` or `/invitations/accept`. Non-GET requests must send `X-CSRF-Token` equal to the `veyra_csrf` cookie.

## Endpoints (Phase 1)

| Method & path | Permission | Notes |
|---|---|---|
| `POST /auth/signup` | public, rate-limited | `{ email, name, password(12–128) }` → 201, sets cookies |
| `POST /auth/login` | public, rate-limited | 401 `unauthenticated` for any wrong email/password |
| `POST /auth/logout` | signed in | Revokes the session server-side |
| `POST /auth/password` | signed in, rate-limited | `{ current_password, new_password(12–128) }` → `{ changed, other_sessions_ended }`. 422 with field `current_password` when it is wrong, `new_password` when unchanged. Ends every other session (Phase 7b) |
| `POST /auth/password-reset/request` | public, rate-limited | `{ email }` → 202 `{ sent: true }` for any address; emails a one-time link only to an active account with a password, at most 3 per 15 minutes |
| `POST /auth/password-reset` | public, rate-limited | `{ token, new_password }` → `{ reset: true }`; 422 with field `token` when the link is expired or used. Ends every session of the user |
| `GET /me` | signed in | User, active organization, organizations list |
| `POST /organizations` | signed in | Onboarding; caller becomes Owner; session switches to it |
| `POST /session/organization` | signed in | Switch active org; 404 if not an active member |
| `GET /organization` | any active member | Profile (editing needs `org:manage`) |
| `PATCH /organization` | `org:manage` | `legal_name, display_name, country, timezone, default_currency, fy_start_month` |
| `GET /me/permissions` | member | `{ "deal:read": "own", "invoice:void": null, ... }` |
| `GET /tax-registrations` | `org:read` | Replaces `/gst-registrations` (Global foundation) |
| `POST /tax-registrations` | `org:manage` | Tax ID validated by the organization's country pack (GSTIN format, state code and checksum in India; VAT number in the UK; TRN in the UAE; EIN in the US) |
| `POST /tax-registrations/{id}/make-default` | `org:manage` | |
| `GET /members` | `member:read` | With roles |
| `PATCH /members/{id}` | `member:manage` | `status`, `role_ids`; owner changes need an owner; last active owner protected |
| `GET /invitations` | `member:read` | See access control section |
| `POST /invitations` | `member:invite` | One invitation, emailed. See access control section |
| `DELETE /invitations/{id}` | `member:invite` | Revoke |
| `POST /invitations/accept` | public or signed in | `{ token, name?, password? }`; signed-in users must match the invited email |
| `GET /permissions` | `role:read` | Catalogue |
| `GET /roles` | `role:read` | Roles with grants |
| `POST /roles`, `PATCH /roles/{id}`, `DELETE /roles/{id}` | `role:manage` | Owner and Administrator are read-only; see access control section |
| `GET /teams`, `POST /teams` | `team:read` / `team:manage` | |
| `PUT /teams/{id}/members` | `team:manage` | Replace membership |
| `GET /audit-logs` | `audit:read` | `entity_type`, `entity_id`, `limit`, `cursor` |
| `GET /health/live`, `GET /health/ready` | public | Liveness, readiness (DB) |

Cross-tenant ids return `404 not_found` (never `403`) so existence is not revealed.

## Endpoints (Phase 2: CRM)

Lists take `limit` (≤100), `cursor`, `q`, `tag`, `owner_member_id`, `archived=true` and return `meta.has_more` / `meta.next_cursor`. Record scope applies everywhere: rows outside the caller's own/team/all scope are filtered from lists and return `404` by id. Amounts are decimal strings (`"125000.50"`); numbers are rejected.

Duplicates: `409 conflict` with `details[].code = "duplicate"` (hard: same GSTIN or contact email) or `"possible_duplicate"` (soft: similar company name, same website domain, lead with same email/phone). Each detail has `ref: { type, id, label }`. Resend with `confirm_duplicate: true` to accept a soft duplicate.

| Method & path | Permission | Notes |
|---|---|---|
| `GET/POST /companies`, `GET/PATCH /companies/{id}` | `company:read` / `company:write` | GST fields validated together; `tags: string[]` |
| `GET /companies/{id}/overview` | `company:read` | Customer 360: company, addresses, contacts, deals with open/won totals, timeline, `billing.available=false` |
| `POST /companies/{id}/archive`, `/restore` | `company:write` | Archive refused while open deals exist |
| `POST /companies/{id}/addresses`, `PATCH/DELETE /addresses/{id}` | `company:write` | |
| `GET/POST /contacts`, `GET/PATCH /contacts/{id}`, `POST /contacts/{id}/archive`, `/restore` | `contact:read` / `contact:write` | |
| `GET/POST /leads`, `GET/PATCH /leads/{id}` | `lead:read` / `lead:write` | `status` new/contacted/qualified/unqualified/lost; converted leads are read-only (`409 invalid_state_transition`) |
| `POST /leads/{id}/archive`, `/restore` | `lead:delete` | |
| `POST /leads/{id}/convert` | `lead:convert` (+ write on records created) | `{ company: {mode:"existing",id} \| {mode:"new",...}, contact: {mode:"existing",id} \| {mode:"new"}, deal?: {...}, confirm_duplicate? }`; lead must be `qualified` |
| `POST /leads/import` | `crm:import` + `lead:write` | `{ csv, dry_run (default true), source? }` → summary and per-row results |
| `GET/POST /pipelines`, `PATCH /pipelines/{id}` | `deal:read` / `pipeline:manage` | |
| `POST /pipelines/{id}/stages`, `PATCH /pipeline-stages/{id}`, `POST /pipeline-stages/{id}/archive` | `pipeline:manage` | |
| `GET /pipelines/{id}/board` | `deal:read` | Stages with `deal_count`, `totals: [{currency, value, weighted_value}]` (one entry per currency, never converted) and up to `per_stage` deals |
| `GET/POST /deals`, `GET/PATCH /deals/{id}` | `deal:read` / `deal:write` | Stage changes only via `move` |
| `POST /deals/{id}/move` | `deal:write` | `{ stage_id, lost_reason? }`; won needs value > 0; lost needs reason; events `deal.stage_changed`, `deal.won`, `deal.lost` |
| `GET /deals/{id}/history`, `POST /deals/{id}/archive`, `/restore` | `deal:read` / `deal:write` | |
| `GET /activities` | `activity:read` | `view` = my/today/overdue/upcoming/completed/all; `company_id` includes its contacts' and deals' activities |
| `GET /activities/summary` | `activity:read` | Caller's overdue/today/upcoming/open counts |
| `POST /activities`, `GET/PATCH /activities/{id}`, `POST /activities/{id}/complete` \| `reopen` \| `cancel` | `activity:write` | Notes are `type: "note"` |
| `GET /tags` | member | |
| `GET /exports/{leads\|companies\|contacts\|deals}` | `crm:export` + read | CSV (UTF-8 with BOM); cells starting with `= + - @` are prefixed with `'` |

## Endpoints (Phase 3: Sales enablement)

Amounts, quantities and rates are decimal strings. Quotation and order totals are computed on the server by `packages/money`; clients never send totals. Record scope (own/team/all) applies to quotations and sales orders the same way as to deals.

| Method & path | Permission | Notes |
|---|---|---|
| `GET/POST /products`, `GET/PATCH /products/{id}` | `product:read` / `product:write` | `kind` goods/service; HSN 4/6/8 digits, SAC `99xxxx`; `cost_price` only with `product:read_cost`; `is_active` archives |
| `GET /products/{id}/price?company_id=` | `product:read` | Price from the customer's price list, else selling price |
| `GET/POST /product-categories` | `product:read` / `product:write` | |
| `GET/POST /tax-categories`, `POST /tax-categories/{id}/rates`, `/archive`, `/restore` | `product:read` / `tax:manage` | A new rate must start after the latest one and closes it; rates never overlap |
| `GET/POST /price-lists`, `GET/PATCH /price-lists/{id}`, `PUT /price-lists/{id}/items` | `product:read` / `product:write` | `PUT items` replaces the whole list; assign to a customer with `price_list_id` on the company |
| `GET/PUT /deals/{id}/items` | `deal:read` / `deal:write` | Open deals only; the deal value becomes the sum of its lines, rounded to the deal currency's minor units. Returns `{items, value, currency}` |
| `POST /quotations/preview` | `quotation:write` | Same calculation as saving; nothing is stored |
| `GET/POST /quotations`, `GET/PATCH /quotations/{id}` | `quotation:read` / `quotation:write` | `status` filter includes `expired` (derived: sent and past `valid_until` in the org timezone). Create from a deal copies its lines. Only drafts can be edited |
| `GET /quotations/{id}/versions/{version}`, `GET /quotations/{id}/history` | `quotation:read` | Every version stays readable |
| `GET /quotations/{id}/pdf?version=&download=1` | `quotation:read` | PDF rendered from the version snapshot |
| `POST /quotations/{id}/send` | `quotation:send` | Locks the version, issues the customer link, and with `email` queues a message. **Email delivery is not connected yet**: messages stay queued |
| `POST /quotations/{id}/share-link` | `quotation:send` | Rotates the link; the old one stops working |
| `POST /quotations/{id}/revise` | `quotation:write` | New draft version; earlier versions are preserved |
| `POST /quotations/{id}/accept`, `/reject`, `/cancel` | `quotation:send` / `quotation:write` | Records the customer's decision on their behalf; reject needs a reason |
| `POST /quotations/{id}/sales-order` | `sales_order:write` | Accepted quotations only; `409` if a live order exists or orders are switched off |
| `GET /sales-orders`, `GET/PATCH /sales-orders/{id}`, `POST /sales-orders/{id}/status` | `sales_order:read` / `sales_order:write` | confirmed → in_progress → fulfilled; cancel needs a reason |
| `GET/PATCH /settings/sales` | `org:read` / `org:manage` | Prefixes, validity days, default terms, round-off, sales orders on/off |
| `GET /reports/sales?from=&to=` | `report:read` | Funnel, win rate, orders, top products, by salesperson |
| `GET /public/quotations/{token}`, `/pdf`, `POST /accept`, `/reject` | none (customer link) | Rate limited; token stored only as a hash; link expires 30 days after `valid_until`; decisions are audited as `portal_customer` |

## Endpoints (Phase 4: Billing)

Totals are computed on the server. Amounts are decimal strings with two decimals. `POST /payments` and both refund endpoints accept an `Idempotency-Key` header (8–100 letters, digits, `-`, `_`): a retry with the same key and body returns the first response; the same key with a different body is refused with `409`. Invoice record scope (own/team/all) follows the owner, like quotations.

| Method & path | Permission | Notes |
|---|---|---|
| `GET /invoices` | `invoice:read` | Filters `q`, `status` (draft, issued, partially_paid, paid, void, `overdue`, `open`), `company_id`, `owner_member_id`, `sales_order_id`, `quotation_id`, `issued_from`, `issued_to`; cursor pagination. Each row has `effective_status`, `is_overdue`, `days_overdue` |
| `POST /invoices`, `POST /invoices/preview` | `invoice:write` | Same line format as quotations; `payment_terms_days` or `due_date`; `customer_po_number`; preview stores nothing |
| `GET /invoices/{id}`, `PATCH`, `DELETE` | `invoice:read` / `invoice:write` | Detail includes payments, credit applications, credit notes, reminders, replacements. Only drafts can change or be deleted |
| `POST /sales-orders/{id}/invoice`, `POST /quotations/{id}/invoice` | `invoice:write` | Copies the order or accepted version exactly; `409` if a live invoice exists (or, for a quotation, if it has a sales order) |
| `POST /invoices/{id}/issue` | `invoice:issue` | `{ issue_date?, email? }`; allocates the number; returns `{ invoice, share_url? }` |
| `POST /invoices/{id}/send`, `/remind` | `invoice:issue` | Queues an email with the PDF and a fresh customer link |
| `POST /invoices/{id}/share-link` | `invoice:issue` | `{ revoke_existing? }` → `{ share_url, expires_at }` (180 days) |
| `POST /invoices/{id}/void` | `invoice:void` | `{ reason }`; refused once paid, credited or with an issued credit note |
| `POST /invoices/{id}/duplicate` | `invoice:write` | New draft; for a void invoice it is a replacement that links back |
| `GET /invoices/{id}/pdf?download=1`, `/history` | `invoice:read` | |
| `GET /invoices/{id}/creditable`, `POST /invoices/{id}/credit-notes` | `credit_note:read` / `credit_note:write` | Lines `{ invoice_item_id, amount? or quantity? }`; no lines = credit everything remaining; reason required |
| `GET /credit-notes`, `GET/DELETE /credit-notes/{id}`, `/pdf` | `credit_note:read` / `credit_note:write` | |
| `POST /credit-notes/{id}/issue` | `credit_note:write` | `{ apply_to_invoice? = true }` |
| `POST /credit-notes/{id}/apply`, `/void` | `credit_note:write` | Void only while nothing is applied or refunded |
| `POST /credit-notes/{id}/refunds` | `payment:reverse` | Idempotent |
| `GET /payments`, `GET /payments/{id}` | `payment:read` | Filters `q`, `company_id`, `method`, `status`, `unallocated`, `from`, `to` |
| `POST /payments` | `payment:record` | `{ company_id, amount, method, payment_date?, reference?, notes?, allocations? }`; the unallocated rest is customer credit. Idempotent |
| `POST /payments/{id}/allocations` | `payment:record` | Apply unused credit later |
| `POST /payments/{id}/reverse`, `/refunds` | `payment:reverse` | Reversal removes allocations and reopens invoices |
| `GET /receivables/ageing?as_of=&company_id=&format=json or csv` | `receivable:read` | Buckets current, 1–30, 31–60, 61–90, 90+; rebuilt from ledger dates as of the date |
| `GET /companies/{id}/statement?from=&to=&format=json, csv or pdf` | `receivable:read` | Opening balance, entries with running balance, closing balance |
| `GET /companies/{id}/billing-summary` | `invoice:read` or `receivable:read` | Customer 360 figures |
| `POST /receivables/reminders/run` | `billing_settings:manage` | Runs today's scheduled reminders for the caller's organization now |
| `GET/PATCH /settings/billing` | `invoice:read` / `billing_settings:manage` | Numbering, terms, branding, reminders. The logo is never written to the audit log |
| `GET /public/invoices/{token}`, `/pdf` | none (customer link) | Rate limited; issued, unvoided invoices only; unknown, expired or revoked tokens return `404` |

## Global foundation changes (ADR-0006)

| Endpoint | Change |
|---|---|
| `POST /organizations`, `PATCH /organization` | Take `country`, `default_currency`, `timezone`, `locale`, `fy_start_month` and `tax_regime`; the regime must be allowed by the country pack (`in_gst` only for India). |
| `GET/POST /sales-tax-rates`, `POST /sales-tax-rates/{id}/make-default` | US jurisdiction rates: `name`, `region_code`, `components` (1–5 `{code, rate}`), `is_default`. Read with `product:read`, write with `tax:manage`. |
| `GET/POST/PATCH /tax-categories` | Rates carry `components` instead of `gst_rate`/`cess_rate`; categories carry `reporting_code`. |
| Companies, leads, addresses | `tax_id`, `tax_id_type`, `tax_status`, `tax_detail`, `other_tax_ids`, `tax_exempt`, `default_currency`, `country`, `region_code` replace `gstin`, `gst_treatment`, `pan` and `state_code`. Postal codes, regions and phones are checked by the country pack. |
| Products | `item_code` replaces `hsn_sac`; `currency` is required. |
| Quotations, sales orders, invoices, credit notes | `currency`, `exchange_rate` (required when the pack reports tax in the base currency and the document currency differs: UAE, UK), `tax_treatment` per regime, `place_of_supply_region`, `place_of_supply_country`, `sales_tax_rate_id`; lines return `tax_rates` (the configured components) and `taxes` (the amount of each component). |
| `POST /payments` | Optional `currency` (defaults to the customer's billing currency); allocations only to invoices in that currency. |
| `GET /receivables/ageing`, `GET /companies/{id}/statement` | Optional `currency` filter; ageing returns `totals[]` per currency and the statement one currency at a time (default: the customer's billing currency). |
| `GET /companies/{id}/billing-summary` | Returns `currencies[]`, one block per currency; amounts are never converted. |

Amounts are decimal strings at the currency's precision (`"1050.00"`, `"900"` for JPY, `"12.345"` for KWD). A value with more decimals than the currency allows is a validation error.

## Endpoints (Phase 5a: online payments)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /payment-gateways` | `billing_settings:manage` or `payment:read` | Connected gateways (keys shown only as hints), webhook URL, `configured` (server has `GATEWAY_SECRETS_KEY`) |
| `POST /payment-gateways` | `billing_settings:manage` | `{provider, secret_key, public_key?, webhook_secret?}`. `provider` is `stripe` or `razorpay`; for Razorpay `public_key` is the key id and is required (error field `public_key`, code `invalid_key_id`). Keys are verified with the gateway first; a second call for the same provider replaces the keys |
| `PATCH /payment-gateways/{id}` | `billing_settings:manage` | `webhook_secret`, `public_key`, `status` (active/disabled). A Razorpay key id cannot be changed here (422 `reconnect_required`): connect again |
| `POST /payment-gateways/{id}/test` | `billing_settings:manage` | Re-verifies the stored keys |
| `POST /invoices/{id}/checkout-link` | `payment:record` | Hosted checkout for the balance due (staff payment link). Reuses an open checkout with 10+ minutes left |
| `GET /online-payments?status=&needs_review=&invoice_id=&limit=` | `payment:read` | Checkouts with gateway ids, receipt, review reason; summary of failed and pending webhook events |
| `POST /online-payments/{id}/refresh` | `payment:record` | Reads the checkout back from the gateway now |
| `POST /online-payments/{id}/resolve-review` | `payment:record` | `{note}`; clears the review flag (audited) |
| `POST /payments/{id}/gateway-refund` | `payment:reverse` | `{amount, reason}` and a required `Idempotency-Key`. Up to the payment's unallocated amount |
| `GET /public/invoices/{token}/pay` | customer link | Whether online payment is offered, amount, provider, test mode, a payment still being confirmed |
| `POST /public/invoices/{token}/pay` | customer link | Starts (or reuses) a hosted checkout; returns `checkout_url` |
| `GET /public/invoices/{token}/pay/{attempt}` | customer link | Return page: reads the checkout back from the gateway and returns its status. Never settles from the redirect itself |
| `POST /webhooks/{provider}/{token}` | gateway signature | Raw body; 200 for stored and duplicate events (`duplicate: true`), 400 `invalid_signature`, 404 unknown endpoint |

With Stripe and Razorpay both active, an invoice in INR is offered through Razorpay and any other currency through Stripe. Razorpay webhooks: `X-Razorpay-Signature` (hex HMAC-SHA256 of the raw body) and `X-Razorpay-Event-Id`; subscribe to `payment_link.paid`, `payment_link.expired` and `payment_link.cancelled`.

Online payments are recorded as `method: "online"` with `reference` = the gateway payment id, `gateway_provider`, and `recorded_by: null` (the system). Audit actions: `payment_gateway.connected|keys_replaced|updated|disabled|verified`, `online_payment.checkout_created|succeeded|failed|expired|flagged|review_resolved`; outbox event `payment.online_succeeded`.

## Endpoints (Phase 5c: recurring billing, ADR-0008)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /subscription-plans?status=` | `product:read` or `invoice:read` | Plans with `frequency_label`, `amount_before_tax` and `live_subscriptions` |
| `POST /subscription-plans` | `product:write` | `{name, description?, currency, interval_unit, interval_count, trial_days?, items[]}`. Items: `{name, quantity, unit_price, tax_category_id, product_id?, description?, discount?}` |
| `PATCH /subscription-plans/{id}` | `product:write` | Name, description, trial days, items, `status` active/archived. Currency and frequency cannot change (422 `immutable`) |
| `GET /subscriptions?kind=&status=&company_id=&q=&limit=&cursor=` | `invoice:read` (scoped) | `status=live` = trialing, active, past due or paused |
| `POST /subscriptions` | `invoice:write` (+ `invoice:issue` unless `auto_issue: false`) | `kind` schedule/subscription, `company_id`, `plan_id` or `currency` + `interval_unit` + `interval_count` + `items`, `start_date` (default: the organization's today; not in the past), schedules: `end_date`, `max_occurrences`; subscriptions: `trial_days`, `term_periods`, `auto_renew`, `dunning_retry_days`, `dunning_final_action`; `auto_issue`, `auto_email`, `email_to`, `payment_terms_days`, `notes`. The lines are checked by building an invoice (tax categories, currency, exchange rate) |
| `GET /subscriptions/{id}` | `invoice:read` (scoped) | With `upcoming` (next 3 periods), `invoices` (period and proration, with balance and `is_overdue`), `payment_requests`, `events` |
| `PATCH /subscriptions/{id}` | `invoice:write` | Name, contact, owner, end date, count, renewal, invoice options, failed-payment settings, notes |
| `PUT /subscriptions/{id}/items` | `invoice:write` (+ `invoice:issue` to prorate) | `{items, proration: "now" \| "next_period"}`. Returns `proration_invoice_id` when an increase was invoiced |
| `POST /subscriptions/{id}/pause` | `invoice:write` | `{resume_on?}` (a future date). Not during a trial (409) |
| `POST /subscriptions/{id}/resume` | `invoice:write` | Continues the paid period, or restarts the calendar today |
| `POST /subscriptions/{id}/cancel` | `invoice:write` | `{at_period_end?, reason?}` |
| `POST /subscriptions/{id}/undo-cancel` | `invoice:write` | Withdraws a cancellation scheduled for the period end |
| `POST /subscriptions/{id}/bill-now` | `invoice:issue` | Runs the job's rules for this subscription now; returns the detail and `run` |

A state change that is not allowed (resume an active subscription, cancel an ended one) returns 409 `invalid_state_transition`. Audit actions: `subscription_plan.created|updated|archived`, `subscription.created|updated|items_changed|paused|resumed|cancel_scheduled|cancel_unscheduled|cancelled|renewed|invoice_generated|cancelled_for_non_payment|paused_for_non_payment`. Outbox events: `subscription.created`, `subscription.cancelled`, `subscription.past_due`, plus `invoice.issued` for each invoice raised.

## Endpoints (Phase 5d: customer portal, ADR-0009)

Staff (normal session):

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /companies/{id}/portal-access` | `company:read` (scoped) | Contacts with access, active first: status, invited, last signed in, revoked |
| `POST /contacts/{id}/portal-access` | `contact:write` + `receivable:read` + company visible | Gives access and emails an invitation link (7 days); for an active access, sends a new invitation. 422 without an email address; 409 for an archived contact |
| `POST /portal-access/{id}/revoke` | same | Ends the access and every portal session at once. 409 if already revoked |
| `GET /payments/{id}/receipt.pdf?download=1` | `payment:read` | Payment receipt PDF (completed payments) |

Customer portal (`/portal/*`): authenticated by the `veyra_portal` cookie (path `/api/v1/portal`); state-changing requests need `X-CSRF-Token` equal to the `veyra_portal_csrf` cookie. Staff cookies are ignored here. A missing, expired (12 h), idle (60 min) or revoked session answers 401.

| Endpoint | Notes |
|---|---|
| `POST /portal/sign-in/request` | `{email}`. Always 202 `{sent: true}`. Emails a 15-minute sign-in link to each active access with that address (at most 3 per 15 minutes). Sign-in rate limit per IP |
| `POST /portal/sign-in` | `{token}` from the link. Uses the link once, starts a session, sets the cookies. 401 if expired, used or revoked |
| `POST /portal/sign-out` | Ends the session and clears the cookies |
| `GET /portal/me`, `PATCH /portal/me` | Seller, company and contact. PATCH accepts only `first_name`, `last_name`, `phone`, `job_title` (others: 422) |
| `GET /portal/overview` | Outstanding and overdue per currency, open and overdue invoice counts, quotations awaiting an answer |
| `GET /portal/invoices?status=all\|open\|paid` | Issued invoices of the customer; `status` shows `overdue` when past due |
| `GET /portal/invoices/{id}`, `GET /portal/invoices/{id}/pdf?download=1` | Same view and PDF as the customer invoice link |
| `POST /portal/invoices/{id}/pay` | Returns `{url, token}` of a fresh customer link with the pay page. 409 when nothing is due. Records no payment |
| `GET /portal/quotations`, `GET /portal/quotations/{id}`, `GET /portal/quotations/{id}/pdf` | Quotations that were sent |
| `POST /portal/quotations/{id}/accept` `{note?}`, `POST /portal/quotations/{id}/reject` `{reason, note?}` | Decision in the contact's name, channel `portal`. 409 if not open or expired |
| `GET /portal/payments` | Completed payments with what they were applied to |
| `GET /portal/payments/{id}/receipt.pdf` | Receipt PDF |
| `GET /portal/credit-notes`, `GET /portal/credit-notes/{id}/pdf` | Issued credit notes |
| `GET /portal/statement?from=&to=&currency=&format=json\|pdf` | Statement of account (default: this month) |

Documents of other customers, drafts and void documents answer 404. Audit actions: `portal.access_granted`, `portal.invitation_resent`, `portal.access_revoked`, `portal.signed_in`, `portal.signed_out`, `invoice.portal_pay_link_created`, `quotation.accepted|rejected` (actor `portal_customer`), `contact.updated_by_customer`.

## Endpoints (Phase 6a: reports, ADR-0010)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /reports` | `report:read` | The 12 reports with `key`, `title`, `category` (Sales or Billing) and `available` for the caller |
| `GET /reports/{key}` | `report:read` + the report's data permission | Query: `from`, `to` (YYYY-MM-DD; default the 1st of this month to today), `owner_member_id`, `company_id`, `currency`, `status`, `group_by` (`owner`, `source` or `lost_reason`, for win/loss), `pipeline_id`, `format=json\|csv`. Returns `{key, title, description, period, columns[{key,label,type}], rows, totals, link?, notes}`. 404 for an unknown key, 403 without the data permission, 422 when `from` is after `to` |

Report keys and data permissions:
- `lead_sources` and `lead_conversion`: `lead:read`.
- `pipeline`, `win_loss` and `sales_performance`: `deal:read`.
- `quotation_conversion`: `quotation:read`.
- `invoice_register` and `recurring_billing`: `invoice:read`. In the invoice register, `status` filters by status, including `overdue`.
- `payment_register`: `payment:read`. Here `status` filters by payment method.
- `receivables`, `ageing` and `customer_revenue`: `receivable:read`. Receivables and ageing are as of `to`.

Rows are limited to the caller's record scope. Totals are one row per currency. CSV (`format=csv`) has the column labels as headers, then the rows and the totals, and writes the audit action `report.exported`.

## Endpoints (Phase 6b: dashboard, ADR-0011)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /dashboard?from=&to=&owner_member_id=&team_id=&pipeline_id=` | Any member. Each block needs its own read permission | Returns `period`, `today` (organization's date), `base_currency`, `leads`, `deals` (with `by_currency`), `invoices` (with `by_currency`), `actions` and `thresholds`. 422 when `from` is after `to` or the team is unknown |

The blocks:
- `leads` (`lead:read`): `{total, qualified, new, converted, conversion_rate}`.
- `deals` (`deal:read`): `{open, won, lost, win_rate, sales_cycle_days, by_currency[{currency, open_deals, pipeline_value, weighted_value, won_deals, won_value, average_deal_size}]}`.
- `invoices` (`invoice:read`): `{issued, paid, partially_paid, unpaid, overdue, by_currency[{currency, invoiced, collected, outstanding, overdue}]}`.
- `actions.*`: each is `{count, items}` (first 5 items) or `null` without the permission:
  - `deals_without_next_activity`, `stale_deals` and `recently_won` need `deal:read`;
  - `quotations_awaiting_response` needs `quotation:read`;
  - `invoices_due_soon` and `overdue_invoices` need `invoice:read`.

Every block is limited to the caller's record scope. The owner, team and pipeline filters only narrow it. The pipeline filter applies to deals.

## Endpoints (Phase 6c: notifications and automation, ADR-0012)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /notifications?unread=true\|false&cursor=&limit=` | Any member (own only) | Newest first, cursor pages (`meta.has_more`, `meta.next_cursor`). Items: `id, rule_key, title, body, link_path, created_at, read_at` |
| `GET /notifications/unread-count` | Any member | `{unread}` |
| `POST /notifications/{id}/read` | Recipient only | Idempotent. 404 for anyone else's |
| `POST /notifications/read-all` | Any member | `{marked}`; audited |
| `GET /automation/rules` | `org:read` | The 9 built-in rules with `title, description, kind (event\|scheduled), recipients, enabled, email, days, days_label` |
| `PATCH /automation/rules/{key}` | `org:manage` | `{enabled?, email?, days?}` (days 1–365, only on rules that have days). Audited as `automation_rule.updated` |
| `POST /automation/run` | `org:manage` | Runs the rules now for this organization: `{events, notifications, emails, errors}` |

New outbox events: `lead.assigned` and `deal.assigned` (`{from, to}` member ids) when a lead's or deal's owner changes.

## Endpoints (organization-managed access control, ADR-0015)

Overview and rules: [`docs/security/ACCESS_CONTROL.md`](../security/ACCESS_CONTROL.md). Refusals answer 403 `forbidden` with a message naming the missing action in words and `details.code = missing_permission`.

| Method & path | Permission | Notes |
|---|---|---|
| `GET /access/catalogue` | `role:read` | Modules with plain-language actions (label, description, permissions, requires, sensitive, scoped), record access choices and role templates |
| `GET /roles` | `role:read` | Each role with `status`, `template_key`, `is_system`, `member_count`, `open_invitation_count` and grants |
| `GET /roles/{id}` | `role:read` | One role |
| `POST /roles` | `role:manage` | `{ name, description?, template_key?, key?, grants: [{ permission, scope? }] }`. Key is derived from the name when omitted; required permissions are added; 409 on a duplicate name (case ignored); 403 when granting more than the caller holds |
| `PATCH /roles/{id}` | `role:manage` | Name, description and grants, edited in place; holders get the new access on their next request; audit lists added, removed and scope-changed permissions |
| `POST /roles/{id}/duplicate` | `role:manage` | `{ name?, description? }` → a new active copy ("Copy of …" by default) |
| `POST /roles/{id}/deactivate`, `/reactivate` | `role:manage` | 409 while members hold the role; Owner and Administrator refused |
| `DELETE /roles/{id}` | `role:manage` | 409 while in use or when invitations used the role (deactivate it instead) |
| `GET /members/directory` | `member:read` | `search, status (active/inactive/all), role_id, page, limit` → members with role, status, date added and last sign-in, plus `counts` and `total` |
| `PATCH /members/{id}` | `member:manage` | `{ status?, role_ids? }`. Escalation guard; no change to your own role unless Owner; last active Owner protected |
| `GET /invitations` | `member:read` | `status (open/pending/expired/accepted/revoked/all), search` → email, name, role, inviter, sent, expiry, send count, status, accepted by |
| `POST /invitations/preview` | `member:invite` | Exactly one of `{ text }` (pasted list), `{ csv }` or `{ entries: [{ email, name?, role_id? }] }`, plus `default_role_id?` → each row with `status`, a plain `message`, `warnings` (such as `shared_mailbox`) and `role_issue`. Sends nothing |
| `POST /invitations/bulk` | `member:invite` | `{ invitations: [{ email, name?, role_id }], personal_message?, resend_existing? }` (max 500) → `{ batch_id, sent, skipped, results: [{ email, status: sent|resent|skipped, reason? }] }`; one email and link per person; duplicates, members and open invitations (unless `resend_existing`) are skipped |
| `POST /invitations` | `member:invite` | One invitation (same rules) |
| `POST /invitations/{id}/resend` | `member:invite` | New link and expiry, old link stops working; 409 within 60 seconds of the last send |
| `DELETE /invitations/{id}` | `member:invite` | Revoke (kept in the list as revoked) |
| `POST /invitations/inspect` | public, rate-limited | `{ token }` → organization, role, inviter, email, status, whether an account exists. Unknown tokens answer `invalid` |
| `POST /invitations/accept` | public or signed in, rate-limited | `{ token, name?, password? }`. Creates the account once (name and password required for a new account) or joins with the existing one; single use. Used, expired, revoked or unknown links answer 404; a signed-in user with another email gets 403; a deactivated role gets 409 |

`accept_url` and `token` are only included in invitation responses when `EMAIL_TRANSPORT=none` outside production.
