# Test Report

Execution date: 16 Dec 2026 (IST) · Environment: Linux, Node 22, PostgreSQL 16 (local server; CI uses the `postgres:16` service container), Chromium via Playwright 1.66 · Branch: `phase-7a-contracts`.

**Summary: 268 written · 268 executed · 268 passed · 0 failed** (47 money + 15 country packs + 4 contracts + 40 database + 146 API + 16 end-to-end in the browser). All six suites were run in full in one round on this branch. No tests skipped. The table below was generated from the JSON reporters of that run.

Financial verification: `FIN-010` compares the calculation engine with an independent integer-only (BigInt minor units) implementation on 3,000 seeded random documents; `FIN-001…006` use hand-computed expected values with the working in comments. India GST results are unchanged by the regime-neutral engine: the Phase 3 and 4 GST tests run unmodified in their assertions against the new tax model.

Global foundation coverage: country packs (IN, AE, GB, US, generic) for reference data, tax IDs, phones and addresses; VAT, US manual sales tax and no-tax regimes; per-document currency with currency minor units (JPY 0, USD 2, and so on) enforced by a database scale trigger; exchange rate required where the tax reporting currency is the base currency (UAE, UK); totals, receivables and pipeline values reported per currency and never converted. End-to-end: E2E-GLB-001 (UK seller, VAT invoice in pounds), E2E-GLB-002 (UAE seller, US dollar invoice with AED rate), E2E-GLB-003 (US seller, state and district sales tax), plus the India suite E2E-001…006.

Online payments (Phase 5a): `apps/api/test/online-payments.test.ts` (ONL-*) and E2E-PAY-001 cover a successful online payment, a failed one (declined card, failed bank debit), duplicate and concurrent webhooks, bad, stale and wrong-secret signatures, tenant isolation of webhooks, the redirect-is-not-payment rule, amount mismatches, an invoice settled another way, gateway outages with retry, gateway refunds with idempotency, and database guards against double recording. They run against a local stand-in for the Stripe API with real HMAC signatures; **they have not been run against Stripe itself** (this environment cannot reach api.stripe.com). The Stripe test-mode checklist in TESTING.md must be run before go-live.

Razorpay (Phase 5b): `apps/api/test/razorpay-payments.test.ts` (RZP-*) and E2E-PAY-002 cover connecting with a key id and secret, a paid payment link, duplicate webhooks with and without an event id, a failed attempt, an expired link, bad and wrong-secret signatures, refunds with idempotency, and INR routing when Stripe is also connected. They run against a local stand-in for the Razorpay API; **they have not been run against Razorpay itself** (this environment cannot reach api.razorpay.com). The Razorpay test-mode checklist in TESTING.md must be run before go-live. In this round the money, country-pack and database suites were not re-run (no file under them changed; last run 199/199 on Phase 5a). The API suite was run in full (105/105). The browser suite was run in full: 10 passed and E2E-PAY-002 failed on a duplicated key id in the settings panel; after the fix E2E-PAY-002 was re-run alone and passed. CI then failed E2E-006 (billing, not changed by this PR): the Record payment dialog could load the customer's open invoices twice (its effect depended on the company object, not its id), and the late answer put the prefilled amount back over what the user had typed. Fixed in `components/billing/billing.tsx` (keyed on the company id, stale answers dropped); afterwards the full browser suite passed 11/11 and E2E-006 passed in three further separate runs. The original failure did not reproduce locally, so the fix is verified by reasoning and by the CI run on this PR.

Recurring billing (Phase 5c): `database/tests/subscription-schema.test.ts` (DB-SUB-001…004) covers forced row-level security across organizations, the one-invoice-per-period unique index, the ended-stays-ended and immutable-field guards, and the append-only subscription history. `apps/api/test/subscriptions.test.ts` (SUB-UNIT-001/002, SUB-PLAN-001, SUB-001…012) covers period dates anchored on the start date with month-end clamping (31 Jan → 28 Feb → 31 Mar), proration by days with half-up rounding per tax category, plans, a recurring invoice schedule with a fixed number of occurrences, subscriptions with trials, catch-up after downtime without duplicate invoices, concurrent engine runs (one invoice per period), a failing period recorded once without blocking the others, pause and resume, cancel now and at period end, undo cancel, term renewal and expiry, dunning (past due, payment requests on retry days, final action after the grace period, recovery on payment), line changes with proration now or from the next period, and own/team/all visibility for sales reps. They run against a real PostgreSQL database with a test clock; nothing is mocked. E2E-SUB-001 creates a plan, a subscription and its first invoice, then pauses, resumes and cancels it at period end in the browser. Fixes found by E2E-SUB-001: the start date field defaulted to the browser's UTC date while the organization counts days in India time (now empty, meaning the organization's today); the cancel dialog kept an old default because it stayed mounted (dialogs now mount only when open); the browser suite hit the sign-up rate limit (the test server allows 200 sign-ups a minute; production is unchanged). Automatic re-charging of a saved card or UPI Autopay mandate is not built (ADR-0008 §13): each period's invoice is issued and emailed, and the customer pays it through the payment link.

Customer portal (Phase 5d): `database/tests/portal-schema.test.ts` (DB-PRT-001…003) covers forced row-level security on the portal tables, the lookups that work without a tenant and return only ids, one-time links (a used link cannot be reset or extended), one active access per contact, revoked access staying revoked, and the portal decision channel with its reverse migration. `apps/api/test/portal.test.ts` (PRT-001…009) covers giving access (only staff who can edit contacts and read receivables; another organization gets 404; audited), sign-in links read from the email queue (used once, invitation expires after 7 days, sign-in link after 15 minutes, made-up tokens refused), the same answer for any email address and the 3-links-in-15-minutes limit, sessions ending on sign-out, after 60 minutes idle, after 12 hours and on revoke, the portal CSRF check, staff and portal sessions never standing in for each other, invoices limited to the customer's own issued ones (drafts, other customers and other organizations 404) with PDFs and overdue status, paying online recording nothing until the gateway confirms, quotation accept and reject recorded with channel `portal` and actor `portal_customer`, payments with receipt PDFs, credit notes, the statement (11,800.00 − 5,000.00 − 1,180.00 = 5,620.00) as JSON and PDF, and contact detail changes limited to name, phone and job title. E2E-PRT-001 runs the journey in two browsers: the seller gives access on the customer's page, the customer opens the emailed link, sees ₹6,800.00 outstanding, opens the invoice and goes to the pay page, accepts a quotation, finds the receipt and statement, updates their phone and signs out. In this round two browser tests failed on the first full run and were fixed: E2E-PAY-002 because the new portal test used the same business name (organization URLs are unique), and E2E-GLB-003 because the Issue invoice dialog filled in the browser's date (16 Dec in UTC) while the US organization was still on 15 Dec, so the date was refused as in the future (a time-of-day defect in existing code, not in the portal). The dialog now leaves the date empty, which means the organization's today. The full browser suite then passed 13/13.

Reports (Phase 6a): `apps/api/test/reports.test.ts` (RPT-001, RPT-SAL-001…003, RPT-BIL-001/002) checks the 12 reports against figures worked out by hand from records created through the API: lead source and conversion counts and rates by creation and conversion date (including a lead outside the period and 12.0 days to convert), pipeline value and probability-weighted value per stage (40,000 × 10% + 120,000 × 50% = 64,000.00), win/loss by owner, source and lost reason, sales performance, quotation conversion with a sent quotation that expires (win rate 50.0% then 33.3%), the invoice register (void invoice listed but not totalled; overdue filter after the due date), the payment register, customer revenue (net revenue 15,000.00 − 1,000.00 credit = 14,000.00), receivables and ageing (1–30 days bucket), and monthly recurring amount (10,000 + 120,000 ÷ 12 + 30,000 ÷ 3 + 1,000 × 52 ÷ 12 = 34,333.33; trials not counted). It also checks which reports each role can open (403 otherwise), that a sales rep's figures cover only their own records, the owner filter, invalid dates and keys, and that CSV export has label headers, the totals row and a `report.exported` audit entry. Two defects were found by these tests and fixed before the PR: zero sums came back as `0` instead of `0.00`, and stage probabilities showed as `10.00` (money cells are now always formatted to the currency's minor units). E2E-RPT-001 runs the catalogue, the invoice register (totals, status filter, CSV download, drill-down to the invoice) and customer revenue in the browser. Multi-currency totals use the same per-currency grouping as the rest of the app; no report test uses a second currency yet.

Dashboard (Phase 6b): `apps/api/test/dashboard.test.ts` (DSH-001, DSH-002, DSH-ACT-001) checks the dashboard against hand-worked figures. Leads: 4 not archived, 3 new in December, 1 of 3 converted = 33.3%. Deals: win rate 2 ÷ 3 = 66.7%; sales cycle (4 + 10) ÷ 2 = 7.0 days; average INR deal 45,000.00; INR weighted pipeline 100,000 × 50% + 40,000 × 10% = 54,000.00, with a USD deal kept separate. Invoices: 18,880.00 invoiced, 13,800.00 collected, 5,080.00 outstanding, all overdue after the due date. It also checks that a billing executive gets no lead or deal blocks, that a sales rep sees only their own deals and that an owner filter cannot widen that, the owner and team filters, and the six action lists, including deals going quiet after 14 days, which a completed activity clears again. E2E-DSH-001 checks the tiles, the action center, the period filter and a drill-down from the action center in the browser. All tests passed on their first full run.

Notifications and automation (Phase 6c): `database/tests/automation-schema.test.ts` (DB-AUT-001..003) checks that row-level security is forced on the three new tables and hides other organizations' rows, that a recipient gets one notification per situation, that a notification can only be marked read once and nothing else on it changes, and that an outbox event is consumed once per consumer. `apps/api/test/automation.test.ts` (AUT-001..004, NTF-001) checks the 9 built-in rules and their defaults, that only members with org:manage change them and that changes are audited; that event rules (assignment, deal won or lost, quotation answered, payment received) notify the right people once, never the person who acted, and skip events older than 48 hours or for a disabled rule; that the scheduled rules (follow-ups due, deals quiet for 14 days, quotations expiring within 3 days, overdue invoices, inactive customers) fire once each and queue an email copy only when asked; that quiet deals and inactive customers notify once per quiet spell; and that each member reads and marks only their own notifications. E2E-AUT-001 checks in the browser that an owner can change a rule, that a due call becomes a notification with an unread badge, and that opening it marks it read. While writing them, two problems were found and fixed before this run: the rule checkboxes lagged a click behind in the browser (fixed with an optimistic state in the settings screen), and the first inactive-customer test wrongly ignored that deal activity also counts as customer activity (the test was corrected; the rule was right). All tests passed in this full run.API and event contracts (Phase 7a): `packages/contracts/test/contracts.test.ts` (CON-001..004) checks that the 31 catalogued events are well named, versioned and closed; that an unknown type, a wrong version or subject, money sent as a number or with a thousands separator, a missing field and an extra field are all refused; that the envelope refuses an unknown actor type; and that the published JSON Schema file and event catalogue match the code. `apps/api/test/contracts.test.ts` (API-OAS-001, API-OAS-002, API-CON-001) checks that the committed OpenAPI file matches the routes, is valid OpenAPI 3.0.3 and gives all 226 operations a summary, unique operationId and security; that every one of the operations needing a staff or portal session answers an anonymous call, even with an invalid body, with 401; and that every event the code writes is catalogued and goes through the checked writer. Because every event is now checked when written, the rest of the API suite also checks the payloads of all 31 event types. Two problems were found while writing these tests and fixed before this run: the new early sign-in check first blocked the public OpenAPI file and the non-production API explorer (they are now public), and accepting an invitation, which can create an account, was first classed as needing a session. All tests passed in this full run.Not yet covered (planned): automatic card or UPI Autopay re-charging for subscriptions; performance tests (k6); non-English locales and right-to-left layout (out of MVP scope). Critical scenarios: 1 (CRM-LD-003/004, E2E-003), 2 (SAL-Q-001, E2E-005), 3 (SAL-SO-001, BIL-INV-001, E2E-006), 4 (BIL-PAY-001, E2E-006), 5 (BIL-OVD-001 with a test clock, E2E-006 with a back-dated invoice), 6 (BIL-CN-001, E2E-006), 7 (CRM-VIS-001, BIL-SEC-001), 8 (TEN-001/002, CRM-TEN-001, DB-RLS, DB-BIL-001/004, BIL-SEC-001), 9 for invoices (BIL-SEC-002, DB-BIL-005, E2E-006), 10 (BIL-CON-001). Financial workflows are tested against a real PostgreSQL database with no mocks; BIL-EMAIL-001 delivers to a real local SMTP server.

Fixes found by tests in the Global foundation round: the pipeline board summed deal values across currencies (now totals per currency, CRM board test adds a USD deal); deal products rounded to 2 decimals (JPY test GLB-CUR-001 now expects whole yen); E2E-006 computed its back-dated invoice date in the container's UTC clock while the organization counts days in India time, so it failed between 00:00 and 05:30 IST (now computed in Asia/Kolkata, not loosened). The end-to-end web server raises the per-IP rate limit to 5,000 a minute because all nine browser tests share one IP; production keeps 300.

| File | Test | Result |
|---|---|---|
| `apps/api/test/automation.test.ts` | automation rules (AUT) > AUT-001 lists the 9 built-in rules with defaults; only org:manage changes them; changes are audited | Pass |
| `apps/api/test/automation.test.ts` | automation rules (AUT) > AUT-002 event rules notify the right people once, never the person who acted, and skip old or disabled events | Pass |
| `apps/api/test/automation.test.ts` | automation rules (AUT) > AUT-003 scheduled rules: follow-up reminders, quiet deals, expiring quotations, overdue invoices and inactive customers, once each, with email copies when asked | Pass |
| `apps/api/test/automation.test.ts` | automation rules (AUT) > AUT-004 quiet deals and inactive customers notify once per quiet spell | Pass |
| `apps/api/test/automation.test.ts` | notifications inbox (NTF) > NTF-001 each member reads and marks only their own notifications | Pass |
| `apps/api/test/billing.test.ts` | access and customer links (BIL-SEC) > BIL-SEC-001 reps see only their invoices; billing roles are enforced; other organizations see nothing | Pass |
| `apps/api/test/billing.test.ts` | access and customer links (BIL-SEC) > BIL-SEC-002 scenario 9 (invoice link): the customer sees only that invoice; revoked and unknown links fail | Pass |
| `apps/api/test/billing.test.ts` | concurrency (BIL-CON) — scenario 10 > BIL-CON-001 parallel issues get distinct, consecutive numbers; parallel payments never over-settle | Pass |
| `apps/api/test/billing.test.ts` | credit notes (BIL-CN) > BIL-CN-001 scenario 6: partial credit note, applied credit, outstanding balance and history | Pass |
| `apps/api/test/billing.test.ts` | credit notes (BIL-CN) > BIL-CN-002 remaining credit can be applied to another invoice or refunded; applied notes cannot be voided | Pass |
| `apps/api/test/billing.test.ts` | email delivery (BIL-EMAIL) > BIL-EMAIL-001 queued quotation and invoice emails are delivered over SMTP; failures are retried with backoff | Pass |
| `apps/api/test/billing.test.ts` | invoices (BIL-INV) > BIL-INV-001 scenario 3: accepted quotation -> sales order -> invoice with the same values, customer details, taxes and references | Pass |
| `apps/api/test/billing.test.ts` | invoices (BIL-INV) > BIL-INV-002 numbering: per financial year, configurable prefix and start, never for drafts, dates in number order | Pass |
| `apps/api/test/billing.test.ts` | invoices (BIL-INV) > BIL-INV-003 void only while unpaid; a replacement links back; payments block voiding | Pass |
| `apps/api/test/billing.test.ts` | overdue and reminders (BIL-OVD) > BIL-OVD-001 scenario 5: past the due date the invoice is overdue, keeps its balance, and a reminder is triggered once | Pass |
| `apps/api/test/billing.test.ts` | payments (BIL-PAY) > BIL-PAY-001 scenario 4: partial payment, outstanding balance, remaining payment, paid | Pass |
| `apps/api/test/billing.test.ts` | payments (BIL-PAY) > BIL-PAY-002 overpayment stays as customer credit; it can be allocated later or refunded; reversal reopens invoices | Pass |
| `apps/api/test/billing.test.ts` | payments (BIL-PAY) > BIL-PAY-003 the Idempotency-Key replays the first response and refuses a different request | Pass |
| `apps/api/test/billing.test.ts` | receivables (BIL-REC) > BIL-REC-001 ageing buckets, unapplied credits and a statement whose closing balance matches the open items | Pass |
| `apps/api/test/contracts.test.ts` | API and event contracts > API-CON-001 every event the code writes is in the catalogue, and every catalogued event is written somewhere | Pass |
| `apps/api/test/contracts.test.ts` | API and event contracts > API-OAS-001 the committed OpenAPI file is current, valid, and every operation has a summary, operationId and security | Pass |
| `apps/api/test/contracts.test.ts` | API and event contracts > API-OAS-002 every staff and portal operation turns away an anonymous call with 401, before reading the body | Pass |
| `apps/api/test/crm.test.ts` | CSV import and export (CRM-CSV) > CRM-CSV-001 exports visible records and neutralises spreadsheet formulas | Pass |
| `apps/api/test/crm.test.ts` | CSV import and export (CRM-CSV) > CRM-CSV-002 imports leads with a dry run, row errors and duplicate detection | Pass |
| `apps/api/test/crm.test.ts` | CSV import and export (CRM-CSV) > CRM-CSV-003 CSV helpers round-trip quotes, commas, newlines and prefix risky cells | Pass |
| `apps/api/test/crm.test.ts` | activities and Customer 360 (CRM-ACT / CRM-360) > CRM-360-001 shows the account's contacts, deals, totals and timeline, and no invented billing figures | Pass |
| `apps/api/test/crm.test.ts` | activities and Customer 360 (CRM-ACT / CRM-360) > CRM-ACT-001 groups open activities into today, overdue and upcoming in the organization's timezone | Pass |
| `apps/api/test/crm.test.ts` | activities and Customer 360 (CRM-ACT / CRM-360) > CRM-ACT-002 requires context, completes with outcome and stamps the lead's last contact | Pass |
| `apps/api/test/crm.test.ts` | companies and contacts (CRM-CO / CRM-CT) > CRM-CO-001 validates the GSTIN checksum and derives state code and PAN from it | Pass |
| `apps/api/test/crm.test.ts` | companies and contacts (CRM-CO / CRM-CT) > CRM-CO-002 blocks a second company with the same GSTIN and warns on similar names | Pass |
| `apps/api/test/crm.test.ts` | companies and contacts (CRM-CO / CRM-CT) > CRM-CO-003 updates with field-level audit and re-validates GST on change | Pass |
| `apps/api/test/crm.test.ts` | companies and contacts (CRM-CO / CRM-CT) > CRM-CO-004 manages addresses with one default per kind and Indian state validation | Pass |
| `apps/api/test/crm.test.ts` | companies and contacts (CRM-CO / CRM-CT) > CRM-CT-001 makes the first contact primary and rejects duplicate emails | Pass |
| `apps/api/test/crm.test.ts` | deals (CRM-DL) > CRM-DL-001 moves through stages with history; won needs a value, lost needs a reason | Pass |
| `apps/api/test/crm.test.ts` | deals (CRM-DL) > CRM-DL-002 rejects float-like or over-precise amounts and contacts from another company | Pass |
| `apps/api/test/crm.test.ts` | deals (CRM-DL) > CRM-DL-003 board shows per-stage counts, totals and weighted values computed in decimal | Pass |
| `apps/api/test/crm.test.ts` | leads (CRM-LD) > CRM-LD-001 numbers leads per organization and flags possible duplicates | Pass |
| `apps/api/test/crm.test.ts` | leads (CRM-LD) > CRM-LD-002 requires a reason to mark a lead lost and only converts qualified leads | Pass |
| `apps/api/test/crm.test.ts` | leads (CRM-LD) > CRM-LD-003 scenario 1: converts a qualified lead into a company, contact and deal without duplicates | Pass |
| `apps/api/test/crm.test.ts` | leads (CRM-LD) > CRM-LD-004 refuses to create a duplicate contact or company during conversion; existing records can be reused | Pass |
| `apps/api/test/crm.test.ts` | leads (CRM-LD) > CRM-LD-005 paginates with a cursor and filters by status, search and tag | Pass |
| `apps/api/test/crm.test.ts` | pipelines (CRM-PIPE) > CRM-PIPE-001 seeds the default 'New Business' pipeline when an organization is created | Pass |
| `apps/api/test/crm.test.ts` | pipelines (CRM-PIPE) > CRM-PIPE-002 validates pipeline structure and restricts configuration to pipeline:manage | Pass |
| `apps/api/test/crm.test.ts` | pipelines (CRM-PIPE) > CRM-PIPE-003 refuses to archive a stage that still holds deals | Pass |
| `apps/api/test/crm.test.ts` | record visibility and tenant isolation (CRM-VIS / CRM-TEN) > CRM-TEN-001 another organization cannot read or link to these records | Pass |
| `apps/api/test/crm.test.ts` | record visibility and tenant isolation (CRM-VIS / CRM-TEN) > CRM-VIS-001 scenario 7: reps see their own records, managers their team's, owners everything | Pass |
| `apps/api/test/dashboard.test.ts` | dashboard action center (DSH-ACT) > DSH-ACT-001 lists deals without a next step, stale deals, recent wins, quotations awaiting answer and invoices due soon or overdue | Pass |
| `apps/api/test/dashboard.test.ts` | dashboard metrics (DSH) > DSH-001 sales and billing metrics for the period, per currency, from hand-checked records | Pass |
| `apps/api/test/dashboard.test.ts` | dashboard metrics (DSH) > DSH-002 shows each role only its blocks and records, and filters by owner and team | Pass |
| `apps/api/test/global.test.ts` | UAE VAT (GLB-AE) > GLB-AE-001 VAT 5% invoice in AED with TRNs; a USD invoice needs the AED rate; numbers by calendar year | Pass |
| `apps/api/test/global.test.ts` | UK VAT (GLB-GB) > GLB-GB-001 standard and reduced rates, reverse charge to an EU business, EUR needs the GBP rate | Pass |
| `apps/api/test/global.test.ts` | US sales tax (GLB-US) > GLB-US-001 jurisdiction rate by component, exempt customers and non-taxable items | Pass |
| `apps/api/test/global.test.ts` | currencies and precision (GLB-CUR) > GLB-CUR-001 a yen invoice has no decimals; payments must match the invoice currency and precision | Pass |
| `apps/api/test/global.test.ts` | currencies and precision (GLB-CUR) > GLB-CUR-002 Kuwaiti dinars keep three decimals; org currency is fixed once documents exist | Pass |
| `apps/api/test/global.test.ts` | currencies and precision (GLB-CUR) > GLB-NUM-001 number patterns are checked against the country's length limit | Pass |
| `apps/api/test/online-payments.test.ts` | adapter units (ONL-UNIT) > ONL-UNIT-001 converts amounts to Stripe minor units by currency and refuses what Stripe cannot charge | Pass |
| `apps/api/test/online-payments.test.ts` | checkout and webhooks (ONL-PAY) > ONL-PAY-001 successful online payment: the redirect alone settles nothing; the signed webhook plus the gateway's record does | Pass |
| `apps/api/test/online-payments.test.ts` | checkout and webhooks (ONL-PAY) > ONL-PAY-002 duplicate webhooks: repeated, overlapping and concurrent deliveries record the payment once | Pass |
| `apps/api/test/online-payments.test.ts` | checkout and webhooks (ONL-PAY) > ONL-PAY-003 failed online payment: a declined card keeps the invoice open; a bank debit that fails later marks the attempt failed | Pass |
| `apps/api/test/online-payments.test.ts` | checkout and webhooks (ONL-PAY) > ONL-PAY-004 a delayed bank debit that clears settles the invoice when the gateway says so | Pass |
| `apps/api/test/online-payments.test.ts` | gateway connection (ONL-GW) > ONL-GW-001 verifies keys with the gateway, stores them encrypted, never returns them, and needs billing settings permission | Pass |
| `apps/api/test/online-payments.test.ts` | gateway connection (ONL-GW) > ONL-GW-002 without GATEWAY_SECRETS_KEY nothing can be connected and invoices offer no online payment | Pass |
| `apps/api/test/online-payments.test.ts` | reconciliation (ONL-REC) > ONL-REC-001 a gateway amount that differs from the invoice balance is recorded as received and flagged for review | Pass |
| `apps/api/test/online-payments.test.ts` | reconciliation (ONL-REC) > ONL-REC-002 an invoice settled another way: the open checkout is closed; money already paid becomes customer credit to refund | Pass |
| `apps/api/test/online-payments.test.ts` | reconciliation (ONL-REC) > ONL-REC-003 a gateway outage while processing a webhook: the event is kept and retried by the job with backoff | Pass |
| `apps/api/test/online-payments.test.ts` | reconciliation (ONL-REC) > ONL-REC-004 the database refuses to record the same gateway payment twice or reopen a settled attempt | Pass |
| `apps/api/test/online-payments.test.ts` | webhook security (ONL-SEC) > ONL-SEC-001 rejects bad, stale and wrong-secret signatures and unknown endpoints, storing nothing | Pass |
| `apps/api/test/online-payments.test.ts` | webhook security (ONL-SEC) > ONL-SEC-002 tenant isolation: an event about another organization's checkout changes nothing, even when correctly signed | Pass |
| `apps/api/test/online-payments.test.ts` | webhook security (ONL-SEC) > ONL-SEC-003 trusts the gateway's record over the event: a 'completed' event for an unpaid checkout records nothing | Pass |
| `apps/api/test/platform.test.ts` | audit and API conventions (AUD / API) > API-001 uses the standard error envelope for unknown routes and unauthenticated calls | Pass |
| `apps/api/test/platform.test.ts` | audit and API conventions (AUD / API) > API-002 publishes an OpenAPI document and health checks | Pass |
| `apps/api/test/platform.test.ts` | audit and API conventions (AUD / API) > AUD-001 records onboarding and membership events with pagination | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-001 signs up, sets session + CSRF cookies and returns /me | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-002 rejects a duplicate email (case-insensitive) | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-003 validates input with field-level errors | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-004 logs in only with the right password and does not reveal which part was wrong | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-005 logout revokes the session server-side | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-006 sessions expire | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-007 rejects state-changing requests without the CSRF token | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-008 rate-limits login attempts | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > AUTHZ-001 a sales rep cannot administer the organization | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > AUTHZ-002 owner access is protected: admins cannot change owners, the last owner stays | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > AUTHZ-003 role changes take effect on the next request | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > MEM-001 invitation accept creates an account and membership; tokens are single-use | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > MEM-002 expired invitations cannot be accepted | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-001 onboarding creates the org, seeds 7 system roles and makes the creator owner | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-002 rejects a taken slug | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-003 updates the profile with validation and audits the change | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-004 custom roles can be created; system roles cannot be edited | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-005 validates GSTINs and makes the first registration the default | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-006 fills settings from the country pack: UAE, UK, US and a generic country | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-007 country, currency and tax regime are fixed once documents exist | Pass |
| `apps/api/test/platform.test.ts` | tenant isolation through the API (TEN) > TEN-001 a user of org B cannot see or touch org A through ids, sessions or payloads | Pass |
| `apps/api/test/platform.test.ts` | tenant isolation through the API (TEN) > TEN-002 a member of two orgs sees each org's data only while it is active | Pass |
| `apps/api/test/portal.test.ts` | portal access and sign-in (PRT-AUTH) > PRT-001 the seller gives a contact access; the invitation is emailed; only permitted staff can do it | Pass |
| `apps/api/test/portal.test.ts` | portal access and sign-in (PRT-AUTH) > PRT-002 a link signs in once; portal and staff sessions never stand in for each other | Pass |
| `apps/api/test/portal.test.ts` | portal access and sign-in (PRT-AUTH) > PRT-003 asking for a sign-in link answers the same for any address and is throttled | Pass |
| `apps/api/test/portal.test.ts` | portal access and sign-in (PRT-AUTH) > PRT-004 sessions end on sign-out, after an hour idle, after 12 hours, and when access is revoked; CSRF is required | Pass |
| `apps/api/test/portal.test.ts` | what the customer sees and does (PRT) > PRT-005 invoices: only the customer's own issued invoices, with PDF, balances and overdue status | Pass |
| `apps/api/test/portal.test.ts` | what the customer sees and does (PRT) > PRT-006 paying online starts from a customer link; nothing is recorded until the gateway confirms | Pass |
| `apps/api/test/portal.test.ts` | what the customer sees and does (PRT) > PRT-007 quotations: the customer accepts or rejects through the portal, recorded as theirs | Pass |
| `apps/api/test/portal.test.ts` | what the customer sees and does (PRT) > PRT-008 payments with receipts, credit notes and the statement, all limited to this customer | Pass |
| `apps/api/test/portal.test.ts` | what the customer sees and does (PRT) > PRT-009 the customer updates their own name, phone and job title only; changes are audited | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay connection (RZP-GW) > RZP-GW-001 needs the key id and secret, verifies them, stores the secret encrypted, and refuses a key id change without reconnecting | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay connection (RZP-GW) > RZP-GW-002 live mode is read from the key id | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay payments (RZP-PAY) > RZP-PAY-001 a paid Payment Link settles the invoice only after the signed webhook and the read-back | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay payments (RZP-PAY) > RZP-PAY-002 duplicate webhooks, with and without an event id, record the payment once | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay payments (RZP-PAY) > RZP-PAY-003 a failed attempt keeps the link open; an expired or cancelled link closes the attempt with nothing recorded | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay refunds and routing (RZP-REF, RZP-ROUTE) > RZP-REF-001 refunds a duplicate online payment through Razorpay, once per Idempotency-Key | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay refunds and routing (RZP-REF, RZP-ROUTE) > RZP-ROUTE-001 with Stripe and Razorpay both connected, INR invoices go to Razorpay | Pass |
| `apps/api/test/razorpay-payments.test.ts` | Razorpay webhook security (RZP-SEC) > RZP-SEC-001 rejects missing, tampered and wrong-secret signatures, storing nothing | Pass |
| `apps/api/test/reports.test.ts` | billing reports (RPT-BIL) > RPT-BIL-001 invoice and payment registers, customer revenue, receivables and ageing agree with the documents, and CSV export is audited | Pass |
| `apps/api/test/reports.test.ts` | billing reports (RPT-BIL) > RPT-BIL-002 recurring billing turns each live plan into a monthly amount before tax | Pass |
| `apps/api/test/reports.test.ts` | report catalogue and access (RPT) > RPT-001 lists the 12 reports, marks what each role can open, and checks keys, dates and permissions | Pass |
| `apps/api/test/reports.test.ts` | sales reports (RPT-SAL) > RPT-SAL-001 lead source and lead conversion count leads by creation and conversion date | Pass |
| `apps/api/test/reports.test.ts` | sales reports (RPT-SAL) > RPT-SAL-002 pipeline, win/loss and sales performance add deal values per stage and owner, inside the caller's record scope | Pass |
| `apps/api/test/reports.test.ts` | sales reports (RPT-SAL) > RPT-SAL-003 quotation conversion counts quotations by first issue date and treats lapsed sent ones as expired | Pass |
| `apps/api/test/sales.test.ts` | catalogue (SAL-CAT) > SAL-CAT-001 seeds GST categories effective 22 Sep 2025 for every new organization | Pass |
| `apps/api/test/sales.test.ts` | catalogue (SAL-CAT) > SAL-CAT-002 validates products, keeps SKUs unique and hides cost price without product:read_cost | Pass |
| `apps/api/test/sales.test.ts` | catalogue (SAL-CAT) > SAL-CAT-003 applies the tax rate in force on the document date when a rate changes | Pass |
| `apps/api/test/sales.test.ts` | catalogue (SAL-CAT) > SAL-PL-001 uses the customer's price list, falling back to the selling price | Pass |
| `apps/api/test/sales.test.ts` | quotation preview (SAL-Q-007) > SAL-Q-007 previews totals with the same engine as saving, without creating anything | Pass |
| `apps/api/test/sales.test.ts` | quotations (SAL-Q) > SAL-Q-001 scenario 2: deal -> products -> quotation -> send -> customer acceptance, with full history | Pass |
| `apps/api/test/sales.test.ts` | quotations (SAL-Q) > SAL-Q-002 inter-state IGST, round-off, expiry and revision that preserves the original version | Pass |
| `apps/api/test/sales.test.ts` | quotations (SAL-Q) > SAL-Q-003 charges no GST for an unregistered supplier, exempt lines or LUT exports; exports use IGST and place 96 | Pass |
| `apps/api/test/sales.test.ts` | quotations (SAL-Q) > SAL-Q-004 enforces discount eligibility on lines and document discounts | Pass |
| `apps/api/test/sales.test.ts` | quotations (SAL-Q) > SAL-Q-005 scopes quotations by owner, role and tenant; customer links can be rotated | Pass |
| `apps/api/test/sales.test.ts` | quotations (SAL-Q) > SAL-Q-006 renders the quotation PDF from the version snapshot | Pass |
| `apps/api/test/sales.test.ts` | sales orders (SAL-SO) > SAL-SO-001 scenario 3: accepted quotation -> sales order with the accepted amounts, statuses and history | Pass |
| `apps/api/test/sales.test.ts` | sales orders (SAL-SO) > SAL-SO-002 a cancelled order frees the quotation; sales orders respect settings and scope | Pass |
| `apps/api/test/sales.test.ts` | sales reports (SAL-RPT) > SAL-RPT-001 summarises the quotation funnel, win rate, orders and top products | Pass |
| `apps/api/test/subscriptions.test.ts` | billing calendar and proration (SUB-UNIT) > SUB-UNIT-001 periods count from the anchor and keep its day where the month has it | Pass |
| `apps/api/test/subscriptions.test.ts` | billing calendar and proration (SUB-UNIT) > SUB-UNIT-002 prorates increases per tax category by remaining days and never refunds decreases | Pass |
| `apps/api/test/subscriptions.test.ts` | plans (SUB-PLAN) > SUB-PLAN-001 creates, lists and archives plans; name unique; currency and frequency fixed; needs product write | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-001 bills in advance on each period's first day, once per period, from a month-end anchor, and emails the invoice | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-002 a trial bills nothing until it ends; a cancelled trial never bills | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-003 pause stops billing; resuming continues the paid period or restarts the calendar; resume_on resumes by itself | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-004 cancellation at period end can be withdrawn; immediate cancellation is final | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-005 a term renews automatically, or expires without renewal | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-006 an increase mid-period is invoiced for the remaining days; a change for the next period waits | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-007 failed payments: past due, payment requests on the retry days, then the final action; paying makes it active again | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-008 a recurring invoice schedule repeats until its count or end date; drafts when review is wanted; no dunning | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-009 concurrent runs and Bill now raise each period once | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-010 record scope, permissions and tenant isolation | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-011 an invoice that cannot be issued is recorded and retried; nothing half-made is left | Pass |
| `apps/api/test/subscriptions.test.ts` | subscriptions (SUB) > SUB-012 validation: no past start, plan currency, contact of the customer, email needs issuing | Pass |
| `apps/web/tests/automation.spec.ts` | E2E-AUT-001 owner sets a rule, a due call becomes a notification, opening it marks it read | Pass |
| `apps/web/tests/billing.spec.ts` | E2E-006 scenarios 3 to 6 in the browser: order -> invoice -> issue -> part payment -> credit note -> paid; overdue; customer link | Pass |
| `apps/web/tests/crm.spec.ts` | E2E-003 scenario 1 in the browser: a lead becomes a customer with a deal that is won | Pass |
| `apps/web/tests/crm.spec.ts` | E2E-004 deals board: move a deal between stages and record why it was lost | Pass |
| `apps/web/tests/dashboard.spec.ts` | E2E-DSH-001 owner sees sales and billing metrics and the action center, filters by period and drills down | Pass |
| `apps/web/tests/global.spec.ts` | E2E-GLB-001 UK seller: onboarding by country, VAT number, customer with a postcode, VAT invoice in pounds paid in full | Pass |
| `apps/web/tests/global.spec.ts` | E2E-GLB-002 UAE seller: a US dollar invoice needs the AED rate; receivables stay in dollars | Pass |
| `apps/web/tests/global.spec.ts` | E2E-GLB-003 US seller: jurisdiction sales tax rate set up in the UI and charged by component | Pass |
| `apps/web/tests/online.spec.ts` | E2E-PAY-001 seller connects Stripe; customer pays an invoice online; a declined card and a cancelled checkout settle nothing | Pass |
| `apps/web/tests/platform.spec.ts` | E2E-001 owner onboards, adds a GSTIN, invites a rep; the rep sees a restricted workspace | Pass |
| `apps/web/tests/platform.spec.ts` | E2E-002 signed-out users are sent to login, and bad credentials show one generic error | Pass |
| `apps/web/tests/portal.spec.ts` | E2E-PRT-001 seller gives portal access; the customer signs in by link, pays, accepts, downloads and updates details | Pass |
| `apps/web/tests/razorpay.spec.ts` | E2E-PAY-002 seller connects Razorpay; customer pays an INR invoice through a payment link | Pass |
| `apps/web/tests/reports.spec.ts` | E2E-RPT-001 owner runs reports with totals per currency, filters, drill-down and CSV export | Pass |
| `apps/web/tests/sales.spec.ts` | E2E-005 scenario 2 in the browser: deal -> products -> quotation -> send -> customer accepts -> sales order | Pass |
| `apps/web/tests/subscriptions.spec.ts` | E2E-SUB-001 plan, subscription, first invoice, pause, resume and cancel at period end | Pass |
| `database/tests/automation-schema.test.ts` | automation schema (DB-AUT) > DB-AUT-001 forces row-level security on every new table and hides other organizations' rows | Pass |
| `database/tests/automation-schema.test.ts` | automation schema (DB-AUT) > DB-AUT-002 one notification per recipient and situation; read once; nothing else changes | Pass |
| `database/tests/automation-schema.test.ts` | automation schema (DB-AUT) > DB-AUT-003 an outbox event is consumed once per consumer, and the job's organization list needs no tenant | Pass |
| `database/tests/billing-schema.test.ts` | billing schema (0004) > DB-BIL-001 forces row level security on every billing table and seeds settings for existing organizations | Pass |
| `database/tests/billing-schema.test.ts` | billing schema (0004) > DB-BIL-002 keeps invoice amounts consistent: balance formula, numbers only when issued, unique numbers | Pass |
| `database/tests/billing-schema.test.ts` | billing schema (0004) > DB-BIL-003 issued invoices cannot be edited, reopened or deleted, even by direct SQL | Pass |
| `database/tests/billing-schema.test.ts` | billing schema (0004) > DB-BIL-004 ledger rows are append-only and cannot point at another tenant's invoice | Pass |
| `database/tests/billing-schema.test.ts` | billing schema (0004) > DB-BIL-005 the share-link lookup ignores revoked links and exposes nothing else without a tenant | Pass |
| `database/tests/crm-schema.test.ts` | CRM schema (DB-CRM) > DB-CRM-001 every CRM table is tenant-isolated by row-level security | Pass |
| `database/tests/crm-schema.test.ts` | CRM schema (DB-CRM) > DB-CRM-002 composite keys stop cross-tenant links and a deal's stage must belong to its pipeline | Pass |
| `database/tests/crm-schema.test.ts` | CRM schema (DB-CRM) > DB-CRM-003 enforces deal, lead, stage and activity invariants | Pass |
| `database/tests/crm-schema.test.ts` | CRM schema (DB-CRM) > DB-CRM-004 contact emails are unique per organization, case-insensitively, among active contacts | Pass |
| `database/tests/global-schema.test.ts` | global foundation schema (0005) > DB-GLB-001 carries India organizations, customers, invoices and lines into the new model unchanged | Pass |
| `database/tests/global-schema.test.ts` | global foundation schema (0005) > DB-GLB-002 stored amounts keep the currency's precision and never gain decimals silently | Pass |
| `database/tests/global-schema.test.ts` | global foundation schema (0005) > DB-GLB-003 tax treatments must belong to the document's regime; India GST is for Indian organizations | Pass |
| `database/tests/global-schema.test.ts` | global foundation schema (0005) > DB-GLB-004 the reverse migration refuses once non-India data exists | Pass |
| `database/tests/portal-schema.test.ts` | portal schema (0008) > DB-PRT-001 forces row level security on the portal tables; lookups without a tenant return only ids | Pass |
| `database/tests/portal-schema.test.ts` | portal schema (0008) > DB-PRT-002 a link is used once; revoked access stays revoked and never moves; one active access per contact | Pass |
| `database/tests/portal-schema.test.ts` | portal schema (0008) > DB-PRT-003 quotations accept the portal as a decision channel; the reverse migration maps it back | Pass |
| `database/tests/rls.test.ts` | audit log is append-only (DB-AUD-001) > even the owner role is blocked by the trigger | Pass |
| `database/tests/rls.test.ts` | audit log is append-only (DB-AUD-001) > the app role cannot update or delete audit rows | Pass |
| `database/tests/rls.test.ts` | constraints (DB-CON-001) > rejects a GSTIN whose state code differs from the registration state | Pass |
| `database/tests/rls.test.ts` | migrations (DB-MIG-001) > round-trips every migration down and back up on a fresh database | Pass |
| `database/tests/rls.test.ts` | project boundary (DB-BND-001) > refuses to reset a database that does not belong to VEYRA Sales | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > cannot insert rows for another tenant | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > cannot update or delete another tenant's rows (zero rows affected) | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > composite foreign keys stop cross-tenant references even for the owner role | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > membership lookup function returns only the given user's organizations | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > sees no tenant rows when no tenant is set | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > sees only its own tenant's rows | Pass |
| `database/tests/sales-schema.test.ts` | sales schema (0003) > DB-SAL-001 forces row level security on every sales table | Pass |
| `database/tests/sales-schema.test.ts` | sales schema (0003) > DB-SAL-002 seeds sales settings and the GST categories for organizations that existed before 0003 | Pass |
| `database/tests/sales-schema.test.ts` | sales schema (0003) > DB-SAL-003 rejects overlapping effective-dated rates for one tax category | Pass |
| `database/tests/sales-schema.test.ts` | sales schema (0003) > DB-SAL-004 keeps products tenant-scoped and refuses another tenant's tax category | Pass |
| `database/tests/sales-schema.test.ts` | sales schema (0003) > DB-SAL-005 requires exactly one parent per document line and a reason for rejection | Pass |
| `database/tests/sales-schema.test.ts` | sales schema (0003) > DB-SAL-006 resolves a share token to its tenant only through the definer function | Pass |
| `database/tests/subscription-schema.test.ts` | subscription schema (0007) > DB-SUB-001 forces row level security on every recurring billing table and isolates tenants | Pass |
| `database/tests/subscription-schema.test.ts` | subscription schema (0007) > DB-SUB-002 a billing period is invoiced once; events are append-only; an ended subscription stays ended | Pass |
| `database/tests/subscription-schema.test.ts` | subscription schema (0007) > DB-SUB-003 a schedule cannot carry contract features; states need their fields | Pass |
| `database/tests/subscription-schema.test.ts` | subscription schema (0007) > DB-SUB-004 the reverse migration refuses once subscription invoices exist | Pass |
| `packages/contracts/test/contracts.test.ts` | event catalogue > CON-001 every event is named entity.past_tense_verb, documented, at a positive version, with a closed data object | Pass |
| `packages/contracts/test/contracts.test.ts` | event catalogue > CON-002 accepts a valid payload and rejects unknown types, wrong versions, float money, missing and extra fields | Pass |
| `packages/contracts/test/contracts.test.ts` | event catalogue > CON-003 the envelope maps an outbox row and rejects unknown actor types | Pass |
| `packages/contracts/test/contracts.test.ts` | event catalogue > CON-004 the published JSON Schema file and the catalogue document are current | Pass |
| `packages/country-packs/test/packs.test.ts` | addresses and phones (ADDR-001..003, PHONE-001) > ADDR-001 India needs a GST state and a 6-digit PIN | Pass |
| `packages/country-packs/test/packs.test.ts` | addresses and phones (ADDR-001..003, PHONE-001) > ADDR-002 UAE has emirates and no postcode; UK needs a postcode and no region | Pass |
| `packages/country-packs/test/packs.test.ts` | addresses and phones (ADDR-001..003, PHONE-001) > ADDR-003 US needs a state and ZIP; other countries are permissive | Pass |
| `packages/country-packs/test/packs.test.ts` | addresses and phones (ADDR-001..003, PHONE-001) > PHONE-001 normalizes to E.164 with the default country, rejects invalid numbers | Pass |
| `packages/country-packs/test/packs.test.ts` | country list and packs (PACK-001..004) > PACK-001 lists every ISO 3166-1 country once | Pass |
| `packages/country-packs/test/packs.test.ts` | country list and packs (PACK-001..004) > PACK-002 dedicated packs are internally consistent | Pass |
| `packages/country-packs/test/packs.test.ts` | country list and packs (PACK-001..004) > PACK-003 country defaults match the market | Pass |
| `packages/country-packs/test/packs.test.ts` | country list and packs (PACK-001..004) > PACK-004 generic pack for other countries assumes no rates | Pass |
| `packages/country-packs/test/packs.test.ts` | locale formatting (FMT-001..002) > FMT-001 money follows locale and currency precision without floats | Pass |
| `packages/country-packs/test/packs.test.ts` | locale formatting (FMT-001..002) > FMT-002 dates follow locale; today is computed in the org timezone | Pass |
| `packages/country-packs/test/packs.test.ts` | tax ID validation (TAXID-001..006) > TAXID-001 GSTIN with derived state and PAN | Pass |
| `packages/country-packs/test/packs.test.ts` | tax ID validation (TAXID-001..006) > TAXID-002 UK VAT numbers: old and new check-digit series, branch and government formats | Pass |
| `packages/country-packs/test/packs.test.ts` | tax ID validation (TAXID-001..006) > TAXID-003 UAE TRN and Saudi VAT numbers | Pass |
| `packages/country-packs/test/packs.test.ts` | tax ID validation (TAXID-001..006) > TAXID-004 US EIN and EU VAT formats | Pass |
| `packages/country-packs/test/packs.test.ts` | tax ID validation (TAXID-001..006) > TAXID-005 PAN and free-form IDs | Pass |
| `packages/money/test/credit.test.ts` | calculateCreditNote (FIN-040..043) > FIN-040 credits part of a line at the original rates | Pass |
| `packages/money/test/credit.test.ts` | calculateCreditNote (FIN-040..043) > FIN-041 successive credit notes reverse exactly the tax of a tax-inclusive invoice | Pass |
| `packages/money/test/credit.test.ts` | calculateCreditNote (FIN-040..043) > FIN-042 a full credit with round-off matches the rounded invoice total | Pass |
| `packages/money/test/credit.test.ts` | calculateCreditNote (FIN-040..043) > FIN-043 refuses to credit more than is left on a line, zero amounts or sub-paise amounts | Pass |
| `packages/money/test/document.reference.test.ts` | calculateDocument vs integer reference implementation > matches on 3,000 random tax-exclusive documents | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > inter-state IGST with a fixed document discount allocated by largest remainder (FIN-002) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > intra-state with line discount, fractional quantity and round-off (FIN-001) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > percent document discount stacks after line discount (FIN-003) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > supports zero-tax lines and cess (FIN-004) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-inclusive > absorbs a rounding residual so the line still equals the inclusive price (FIN-006) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-inclusive > back-calculates an exact taxable value (FIN-005) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: validation > rejects floats, empty documents and invalid discounts (FIN-007) | Pass |
| `packages/money/test/global.test.ts` | amount in words (WORDS-001) > uses Indian or international grouping and the currency's unit names | Pass |
| `packages/money/test/global.test.ts` | currencies and multi-currency documents (CUR-001..003) > CUR-001 minor units follow ISO 4217 | Pass |
| `packages/money/test/global.test.ts` | currencies and multi-currency documents (CUR-001..003) > CUR-002 a 3-decimal currency rounds lines and totals to fils | Pass |
| `packages/money/test/global.test.ts` | currencies and multi-currency documents (CUR-001..003) > CUR-003 a zero-decimal currency and a UAE VAT document | Pass |
| `packages/money/test/global.test.ts` | currencies and multi-currency documents (CUR-001..003) > CUR-004 converts a tax total into the reporting currency | Pass |
| `packages/money/test/global.test.ts` | renderDocumentNumber (NUM-010..012) > NUM-010 renders the default pattern for April and calendar years | Pass |
| `packages/money/test/global.test.ts` | renderDocumentNumber (NUM-010..012) > NUM-011 enforces the pack's maximum length | Pass |
| `packages/money/test/global.test.ts` | renderDocumentNumber (NUM-010..012) > NUM-012 rejects unknown tokens and patterns without a sequence | Pass |
| `packages/money/test/global.test.ts` | resolveTax: India GST regime (TAX-IN-001..003) > TAX-IN-001 intra-state splits GST into CGST + SGST and adds cess | Pass |
| `packages/money/test/global.test.ts` | resolveTax: India GST regime (TAX-IN-001..003) > TAX-IN-002 inter-state gives IGST; export under LUT gives no tax and a note | Pass |
| `packages/money/test/global.test.ts` | resolveTax: India GST regime (TAX-IN-001..003) > TAX-IN-003 non-taxable categories carry no tax; VAT codes are rejected | Pass |
| `packages/money/test/global.test.ts` | resolveTax: US sales tax and no-tax regimes (TAX-US-001, TAX-NONE-001) > TAX-NONE-001 no tax | Pass |
| `packages/money/test/global.test.ts` | resolveTax: US sales tax and no-tax regimes (TAX-US-001, TAX-NONE-001) > TAX-US-001 applies jurisdiction components unless exempt | Pass |
| `packages/money/test/global.test.ts` | resolveTax: VAT regime (TAX-VAT-001..004) > TAX-VAT-001 standard supply charges the configured rate | Pass |
| `packages/money/test/global.test.ts` | resolveTax: VAT regime (TAX-VAT-001..004) > TAX-VAT-002 zero-rated category or supply shows VAT at 0 % | Pass |
| `packages/money/test/global.test.ts` | resolveTax: VAT regime (TAX-VAT-001..004) > TAX-VAT-003 reverse charge and out-of-scope supplies charge nothing and carry a note | Pass |
| `packages/money/test/global.test.ts` | resolveTax: VAT regime (TAX-VAT-001..004) > TAX-VAT-004 exempt has no tax line; invalid rates are rejected | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | allocateProRata (FIN-020) > allocates exactly with largest remainder and deterministic ties | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | allocateProRata (FIN-020) > sums to the total for awkward weights | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > buckets ageing | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > computes balance due from allocations and credits | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > derives stored status from balance | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > refuses over-settlement | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > treats a partially paid invoice past due as overdue while keeping its balance | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | numbering (NUM-001..003) > computes Indian financial years | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | numbering (NUM-001..003) > formats numbers within 16 characters of allowed characters | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > rejects unknown state codes and negative rates | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > splits intra-state supply into CGST + SGST | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > treats SEZ with payment as IGST even within the same state, and LUT as zero tax | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > uses IGST for inter-state supply | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > uses SGST in Delhi and Puducherry (UTs with legislature) | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > uses UTGST inside a union territory without legislature | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | validateGstin (GST-010) > accepts a structurally valid GSTIN and returns its state code | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | validateGstin (GST-010) > accepts the widely published sample GSTIN 27AAPFU0939F1ZV | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | validateGstin (GST-010) > rejects bad format, state code and checksum | Pass |
