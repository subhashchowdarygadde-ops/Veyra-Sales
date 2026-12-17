# Changelog

All notable changes to VEYRA Sales. Format: [Keep a Changelog](https://keepachangelog.com/), versions follow SemVer.

## [Unreleased]

### Added

- Organization-managed access control (ADR-0015, `docs/security/ACCESS_CONTROL.md`):
  - Settings → Roles & Permissions: create, edit, duplicate, deactivate, reactivate and delete roles with a five-step guided editor (name, modules, actions, record access, review). Permissions are shown as plain module actions with explanations; codes are never shown. Starts from 11 templates; Owner and Administrator stay locked, every other role is editable in place.
  - Record access per module: only their records, their team's records or all records. Assigning records to others is its own action.
  - Settings → Users & Access: active users with search, filters, paging, last sign-in, role change, deactivate and reactivate; pending invitations with status, expiry, resend and revoke.
  - Bulk invitations by typing, pasting a list or uploading a CSV, with a role per person and validation before sending (invalid, duplicate, existing member, already invited, shared mailboxes). One email and one single-use link per person; HTML invitation email with the inviter as reply-to.
  - New invitation page: account created once with a password, or an existing account joins; clear messages for expired, revoked, used and wrong-account links.
  - No escalation: people who manage users can only grant access they have. Changes apply on the next request and are audited.
  - Migration `0012_access_control`; new permissions `dashboard:read`, `report:export` and `<record>:assign`, backfilled so nobody loses access.
  - Permission errors now name the missing action in words.

- Performance, backup and production readiness (Phase 7c):
  - Load test of 20 screens with a year of data for a busy organization (`docs/performance/PERFORMANCE_REPORT.md`); seeding and load scripts in `apps/api/test/perf`.
  - Migration `0011_performance`: email and phone duplicate checks use indexes under row-level security (lead import of 1,000 rows: 18 s to 0.4 s); every paged list reads from an index in its order (owner's leads list: 23 ms to 2 ms). Emails on leads and contacts must be stored in lower case.
  - Backup and restore drill (`pnpm --filter @veyra-sales/database backup:drill`) that proves a restored copy is identical and still isolated (`docs/operations/BACKUP_AND_RESTORE.md`).
  - Container images for the API and worker, migrations and web app (`infra/docker`), built, migrated, started and smoke-tested together in CI.
  - `docs/deployment/PRODUCTION_CHECKLIST.md` and `docs/deployment/RELEASE_READINESS.md` (not ready for production yet: what is verified and what is open).

- Security review and hardening (Phase 7b, ADR-0014, `docs/security/SECURITY_REVIEW.md`):
  - Change password on "Your account" (click your name in the sidebar); other sessions end.
  - "Forgot your password?": a one-time reset link by email (30 minutes, single use, same answer for any address); every session ends.
  - Staff sessions end after 60 minutes without activity; an account pauses sign-in for 15 minutes after 10 wrong passwords in a row and its owner is emailed.
  - Content Security Policy and Cross-Origin-Opener-Policy on web pages, HSTS in production.
  - Migration `0010_security`; system emails that belong to no organization.
  - Whole-schema security tests (DB-SEC-*).

- Checked API and event contracts (Phase 7a, ADR-0013):
  - `packages/contracts`: the catalogue of all 31 events VEYRA Sales writes, each with a versioned, closed schema. Every event is checked before it is written; published as JSON Schema (`packages/contracts/events/catalogue.schema.json`) and as `docs/integration-contracts/event-catalogue.md`.
  - The OpenAPI document now gives every one of the 226 operations a summary, a stable operationId, its security and its error responses, and is committed as `docs/api/openapi.json`. Tests fail when either contract file is stale or invalid.
  - `docs/integration-contracts/hub-readiness.md`: what a future integration can rely on and what is not built (documents only; the Hub stays deferred).

- Notifications and workflow automation (Phase 6c, ADR-0012):
  - Nine built-in rules: follow-up reminders, deals going quiet, quotations about to expire or lapsed, overdue invoices, inactive customers, leads and deals assigned, deals won or lost, quotation answers, and payments received.
  - Each rule can be turned on or off, can send an email copy, and can change its number of days where it has one (Settings → Automation, owners and administrators). Changes are audited.
  - Notifications page with unread and all views, mark read and mark all read, and an unread badge in the sidebar.
  - The background job runs the rules every 5 minutes, and owners can check them now. Each situation notifies a person once, and nobody is told about their own action.
  - Migration `0009_automation`. New outbox events `lead.assigned` and `deal.assigned`.
- Role-aware dashboard (Phase 6b, ADR-0011):
  - Sales metrics: total, new and qualified leads, conversion, open deals, pipeline and weighted value, deals won and lost, win rate, average deal size and sales cycle.
  - Billing metrics: invoices issued, paid, partly paid, unpaid and overdue; invoiced, collected, outstanding and overdue amounts per currency.
  - Action center: overdue invoices, invoices due within 7 days, quotations awaiting an answer, deals without a next step, deals with no activity for 14 days, and deals won in the last 7 days.
  - Filters for period, owner, team and pipeline. Each role sees only the blocks and records it may read. Tiles link to the matching report.
- Reports (Phase 6a, ADR-0010):
  - 12 reports: lead source, lead conversion, sales pipeline, deal win/loss, sales performance, quotation conversion, invoice register, payment register, outstanding receivables, ageing, customer revenue and recurring billing.
  - Date ranges in the organization's timezone, filters (owner, customer, currency, status or method, pipeline, grouping), totals per currency, links from rows to the record, and audited CSV export.
  - Reports screens: a catalogue under Overview → Reports and a viewer for each report.
- Customer portal (Phase 5d, ADR-0009):
  - Sellers give a customer contact access from the customer's page (Customer portal panel: give access, resend, revoke). The contact gets an invitation email.
  - Passwordless sign-in with one-time email links; separate portal sessions with their own cookie, CSRF value, 12-hour lifetime and 60-minute idle limit.
  - Portal screens: overview of what is owed, invoices (view, PDF, pay online), quotations (view, PDF, accept or decline), payments with receipts, credit notes, statement (any period, PDF) and My details.
  - Payment receipt PDF, also for staff (`GET /payments/{id}/receipt.pdf`).
  - Migration `0008_portal`; quotation decisions can come from the portal.
- Recurring billing (Phase 5c, ADR-0008):
  - Subscription plans.
  - Subscriptions: trials, terms that renew or expire, pause and resume (optionally on a date), cancellation now or at the end of the period, and proration of mid-period increases. Decreases apply without a refund.
  - Failed-payment follow-up: past due, payment request emails with a Pay link on a retry schedule, then a final action (none, pause or cancel).
  - Recurring invoice schedules that repeat until an end date or a number of invoices.
  - Invoices are raised in advance on each period's first day (organization timezone) by the background job or Bill now, once per period. They are issued and optionally emailed, or kept as drafts.
  - Billing history and an append-only event log.
  - Migration `0007_subscriptions`.
  - Screens: Recurring billing (list, new, detail with actions and history) and Subscription plans.
- Razorpay (Phase 5b, ADR-0007): organizations connect their own Razorpay account (key id, key secret and webhook secret, verified with Razorpay and stored encrypted); customers pay an invoice's balance through a Razorpay Payment Link (cards, UPI, netbanking and wallets as enabled on the seller's account); signed webhooks with duplicate protection by event id; settlement only from the link read back from Razorpay; expired and cancelled links; refunds through Razorpay; with Stripe also connected, INR invoices go to Razorpay and other currencies to Stripe. The Payment gateways settings screen connects either provider. A local Razorpay stand-in for API and browser tests.
- Online payments (Phase 5a, ADR-0007): each organization connects its own Stripe account (secret or restricted key and webhook signing secret, verified with Stripe and stored encrypted with AES-256-GCM); customers pay an invoice's balance on Stripe's hosted checkout from the invoice link; staff can create payment links; signed webhooks (raw-body HMAC, 5-minute tolerance, several signatures while a secret is rolled) stored once per event id; invoices settled only from the checkout read back from Stripe, never from the browser redirect; declined cards, delayed bank debits and failed debits handled; amount differences and invoices settled another way recorded and flagged for review; webhook processing retried with backoff and quiet checkouts read back by the background job; refunds of online payments through Stripe with an Idempotency-Key; migration `0006_online_payments` with database guards against recording one gateway payment twice or reopening a settled checkout.
- Screens: Payment gateways settings (connect, webhook URL and events, test, turn off), Pay now and the return status on the customer invoice page, Online payments list (needs review, being confirmed, check status, mark reviewed), online payments panel and payment link on the invoice, Refund to customer on online payments.
- A local Stripe stand-in for API and browser tests (`apps/api/test/support/stripe-standin.ts`).

### Changed

- Production refuses to start with plain-http public URLs or a short or repetitive `SESSION_SECRET`.
- An anonymous call to a route that needs a staff or portal session is now refused with 401 before its body is parsed or validated (it used to get 422 for an invalid body). Checked for every such route by API-OAS-002.
- The customer portal's quotation decision now writes its event through the checked outbox writer like every other event.

- The Issue invoice dialog leaves the issue date empty (the organization's today) instead of the browser's date, which could be a day ahead of the organization's timezone and was refused as a future date (found by E2E-GLB-003, Phase 5d).

- Invoice, quotation, credit note, statement and payment services gained `portal*` methods that run in the portal's transaction and check the customer's company; the public invoice and quotation links use the same customer view as before (Phase 5d).
- The audit writer accepts the `portal_customer` actor (Phase 5d).

- The general payment reminder schedule skips subscription invoices that follow their subscription's own payment requests.
- The invoice service can create, preview and issue invoices inside another module's transaction, and records the system as the actor when the background job does it.
- The browser test server raises the sign-in and sign-up rate limit (all tests share one IP); the limit itself is tested in the API suite (PLT).
- Database schema tests revert to a named migration (`revertTo`) instead of counting steps.
- Audit and outbox entries can be written by the system (verified webhooks, jobs) as well as users.

- Global foundation (ADR-0006): `packages/country-packs` with packs for India, UAE, UK, US and a generic pack (regions, postal codes, tax ID types and validation, phone formats, payment method hints, tax reporting currency); a regime-neutral tax engine (India GST unchanged, VAT, US manual sales tax by jurisdiction components, no tax); per-document currency with exchange rate where required; configurable document number patterns; late-fee terms; amount in words as an option; migration `0005_global` moving existing organizations to India / INR / GST with identical totals.
- Global web UI: onboarding by country (currency, financial year and tax registration question from the pack), tax registrations for any country (`/settings/tax-registrations`; `/settings/gst` redirects), country and region fields only where the pack has a list, tax categories by component and US sales tax rates, currency on deals, quotations, invoices, payments and credit notes, totals per currency on the deals board, dashboard, receivables, statements and reports, locale-aware number and date formatting, and a first i18n catalogue (`apps/web/src/i18n`) for shared vocabulary (navigation, tax treatments and statuses, payment methods); the remaining screen text moves into it incrementally.
- End-to-end tests for a UK seller (VAT in pounds), a UAE seller (US dollar invoice with AED rate) and a US seller (state and district sales tax).

### Changed

- `GET /pipelines/{id}/board` returns `totals` per currency instead of `total_value` and `weighted_value`; deal products round to the deal currency's minor units and return the currency.
- `/gst-registrations` is now `/tax-registrations`; company, product and document fields use the neutral names listed in `docs/api/API_DOCUMENTATION.md`.

### Fixed

- Default dates in the web app (credit note, payment, refund, statement and ageing dates) now follow the organization's timezone, not the browser's; near midnight they could be a day off and be refused.

- The deals board added deal values in different currencies together.
- Deal products rounded every currency to 2 decimals (wrong for JPY).

- Phase 4 billing: migration `0004_billing` (billing settings, invoices, invoice customer links, credit notes, payments, payment allocations, credit applications, refunds, invoice reminders) with forced RLS, composite tenant keys, immutability triggers on issued invoices, credit notes and payments, append-only ledgers, and SECURITY DEFINER functions for the email queue and customer links.
- Invoices: drafts entered directly or created from a sales order or an accepted quotation (copied exactly), live totals from the shared money engine, numbers allocated only at issue (`INV/26-27/00001`, per financial year or continuous, configurable prefix and first number), issue-date rules (not in the future, not before the latest issued invoice), CGST Rule 46(e) address check for unregistered customers at ₹50,000 or more [Verify], immutable once issued, void only while nothing is paid or credited, replacement drafts that link back, duplicate, PDF with logo, accent colour, payment instructions, amount in words, balance and PAID/VOID/OVERDUE stamp.
- Payments received (bank transfer, UPI, cheque, cash, card, other) with receipt numbers, allocation across invoices, overpayments kept as customer credit, later allocation, refunds, reversal that reopens invoices, and `Idempotency-Key` on payments and refunds.
- Credit notes against one invoice at its tax rates (by taxable amount per line, by quantity or for everything remaining, with exact tax reversal), draft → issued (applied to the invoice by default) → void, applying remaining credit to other invoices, refunds; `packages/money` `calculateCreditNote`.
- Receivables: ageing as of any date rebuilt from ledger dates (by customer and by invoice, CSV), customer statement with opening and closing balance (JSON, CSV, PDF), billing summary on Customer 360; derived overdue status with days overdue.
- Email delivery: a worker sends queued quotation and invoice emails over SMTP (Amazon SES SMTP in production) with retries and backoff; scheduled payment reminders relative to the due date (default −3, 1, 7, 15, 30 days), never sent twice for the same step; manual reminders; each email carries a fresh invoice link.
- Customer invoice link (`/i/<token>`, 180 days, hashed, rate limited, revocable) showing the invoice, balance, how to pay, payments and credits, and the PDF.
- Billing screens: invoices list and detail, invoice builder (shared with quotations), payments, credit notes, receivables, customer statement, billing settings (numbering, terms, payment instructions, logo, colour, reminders), Create invoice on sales orders and accepted quotations, Billing section in the sidebar.

### Changed

- Customer 360 no longer returns a `billing` placeholder from the CRM API; the web app reads `GET /companies/{id}/billing-summary` from the billing module instead.
- The quotation builder component became a shared document builder (`components/sales/document-builder.tsx`).

- Phase 3 sales enablement: migration `0003_sales` (sales settings, tax categories with effective-dated rates, product categories, products and services, price lists and items, deal line items, quotations with immutable versions, sales orders, document lines, document history, queued emails) with forced RLS; seeds GST categories (rates effective 22 Sep 2025, flagged [Verify]) for new and existing organizations.
- Catalogue API and screens: products and services (SKU, unit, HSN/SAC validation, selling and cost price with `product:read_cost`, discount eligibility, categories, archive), tax categories with rate changes that close the previous period, price lists with customer assignment.
- Quotations: builder with live totals from the shared money engine, place of supply and supply type resolution (CGST/SGST, IGST, SEZ, export with LUT, unregistered supplier), versions locked on send, revise keeps every earlier version, derived expiry, PDF (Noto Sans, Indian digit grouping, amount in words), customer link (hashed token, rate limited) where the customer accepts or rejects, email queued to the outbox table, full history.
- Sales orders from accepted quotations (one live order per quotation), statuses confirmed → in progress → fulfilled or cancelled with reason, history.
- Deal products panel (deal value follows its lines), sales report (quotation funnel, win rate, orders, top products, by salesperson), sales settings (prefixes, validity, default terms).
- Phase 2 CRM: migration `0002_crm` (companies, addresses, contacts, leads, pipelines and stages, deals and stage history, activities and notes, tags, per-org record numbers) with forced RLS; `crm:export` and `crm:import` permissions.
- CRM API: companies with GSTIN validation and duplicate detection, addresses, Customer 360; contacts; leads with duplicate warnings, status rules, cursor pagination, CSV import (dry run first); lead conversion to company + contact + optional deal in one transaction; pipelines and stages with a seeded default pipeline; deals with a Kanban board, stage moves, won/lost rules and stage history; activities with today/overdue/upcoming views in the organization's timezone; tags; CSV export with formula-injection protection; outbox events `lead.*`, `company.created`, `contact.created`, `deal.*`, `activity.completed`.
- CRM screens: leads (list, detail, import, conversion), companies and Customer 360, contacts, deals board and list, deal detail, activity center, pipeline settings, dashboard action center.
- Phase 0 blueprint, competitor analysis, GST and calculation rules, ecosystem integration contracts, ADRs 0001–0005.
- Monorepo (pnpm workspaces), strict TypeScript, ESLint, Prettier, GitHub Actions CI with PostgreSQL 16.
- `packages/money`: decimal document calculation engine (line and document discounts, tax-exclusive and tax-inclusive pricing, round-off), GST component resolution (CGST/SGST/UTGST/IGST/cess, SEZ/export/LUT), GSTIN validation, pro-rata allocation, invoice balance/overdue/ageing helpers, financial-year numbering.
- `database`: migration runner (up/down/reset, checksum protection), platform schema (users, organizations, sessions, members, roles, permissions, teams, invitations, GST registrations, audit log, outbox, idempotency keys), row-level security on every tenant table.
- `apps/api`: Fastify API with sign-up/login/logout, server-side sessions, CSRF protection, rate limiting, organization onboarding with seeded system roles, invitations, member role/status management with owner protection, custom roles, teams, GST registrations, audit log API, OpenAPI document, health checks, standard error envelope.
- `apps/web`: Next.js app with VEYRA design tokens and components, sign-in, sign-up, invitation acceptance, onboarding, permission-aware sidebar with organization switcher, dashboard setup checklist, settings for organization, GST registrations, users and invitations, teams, roles (read-only) and audit log.
- Playwright end-to-end tests (system Chrome) and a CI job for them.
- Project boundary document (VEYRA Sales independent of VEYRA Desk; Hub deferred) and a guard so database resets only touch `veyra_sales*` databases.
