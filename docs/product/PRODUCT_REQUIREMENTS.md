# VEYRA Sales: Product Requirements

Scope, modules, journeys, priorities and open decisions are defined in `docs/BLUEPRINT.md` (approved direction: global B2B for startups and mid-size companies, per `docs/decisions/ADR-0006-global-first.md`; CRM + basic and advanced billing, manual and online payments, AWS Mumbai). This document records the acceptance criteria per delivered phase. It is updated as each phase ships.

## Phase 1: Platform foundation

| ID | Requirement | Acceptance criteria | Status |
|---|---|---|---|
| PR-1.1 | Sign up, sign in, sign out | Email + password (≥12 chars); duplicate emails rejected case-insensitively; wrong credentials give one generic error; sessions revocable and expiring | Verified (AUTH-001…008) |
| PR-1.2 | Create organization (onboarding) | Creator becomes Owner; 7 system roles seeded; defaults India / Asia/Kolkata / INR / FY April | Verified (ORG-001, ORG-002) |
| PR-1.3 | Organization settings | Editable profile with validation; changes audited | Verified (ORG-003) |
| PR-1.4 | Invite users | Invitation with role, single-use, expiring (72 h), email must match when signed in | Verified (MEM-001, MEM-002, TEN-002) |
| PR-1.5 | Roles and permissions | System roles read-only; custom roles with own/team/all scopes; changes effective immediately | Verified (ORG-004, AUTHZ-001, AUTHZ-003) |
| PR-1.6 | Owner protection | Only owners change owner access; last active owner cannot be removed or disabled; no self-disable | Verified (AUTHZ-002) |
| PR-1.7 | Teams | Create teams, set members and managers (feeds `team` record scope) | Implemented (covered in AUTHZ-003, TEN-001) |
| PR-1.8 | GST registrations | GSTIN validated (format, state, checksum); one default | Verified (ORG-005) |
| PR-1.9 | Tenant isolation | No cross-tenant read/write via ids, sessions or payloads; enforced in DB | Verified (DB-RLS-001…006, TEN-001, TEN-002) |
| PR-1.10 | Audit log | Every change audited in the same transaction; append-only; paginated API | Verified (DB-AUD-001, AUD-001) |
| PR-1.11 | Multi-org users | One user in several orgs; switch active org | Verified (TEN-002) |
| PR-1.12 | App shell and design system | Login, sign-up, invitation, onboarding, permission-aware sidebar, settings screens (organization, GST, users, teams, roles, audit) | Verified (E2E-001, E2E-002) |

## Phase 2: CRM

| ID | Requirement | Acceptance criteria | Status |
|---|---|---|---|
| PR-2.1 | Companies | Name, GST treatment, GSTIN (format, state, checksum; state and PAN derived), addresses with one default per kind; same GSTIN blocked; similar name or domain warns | Verified (CRM-CO-001…004) |
| PR-2.2 | Contacts | Linked to a company or standalone; first contact is primary; one primary per company; email unique per organization | Verified (CRM-CT-001, DB-CRM-004) |
| PR-2.3 | Leads | Numbered LD-00001 per organization; duplicate warning on email/phone; lost needs a reason; search, filters, tags, cursor pagination | Verified (CRM-LD-001, 002, 005) |
| PR-2.4 | Lead conversion | Only qualified leads; existing or new company and contact; optional deal; no duplicate records; lead becomes read-only; activities follow | Verified (CRM-LD-003, 004, E2E-003) |
| PR-2.5 | Pipelines | Default "New Business" pipeline; one won and one lost stage; stages with deals cannot be removed; managed by `pipeline:manage` | Verified (CRM-PIPE-001…003) |
| PR-2.6 | Deals | Company required; contact must belong to it; decimal values only; won needs value > 0; lost needs reason; history and events on every move; board totals | Verified (CRM-DL-001…003, E2E-004) |
| PR-2.7 | Activities and notes | Always linked to a record; today/overdue/upcoming in org timezone; completing a call stamps last contact | Verified (CRM-ACT-001, 002) |
| PR-2.8 | Customer 360 | Contacts, deals with totals, timeline; billing figures from the billing module (outstanding, overdue, credit, invoices) | Verified (CRM-360-001, BIL-REC-001, E2E-006) |
| PR-2.9 | Record visibility | Reps own, managers team, owners all; out-of-scope ids return 404; assignment limited to scope | Verified (CRM-VIS-001) |
| PR-2.10 | Import / export | CSV import with dry run, row errors and duplicate skipping; CSV export of visible records with formula protection | Verified (CRM-CSV-001…003) |

## Phase 3: Sales enablement

| ID | Requirement | Acceptance criteria | Status |
|---|---|---|---|
| PR-3.1 | Products and services | SKU/code unique; unit; HSN/SAC validated; selling and cost price (cost needs permission); tax category; discount eligibility; categories; active/inactive; no inventory | Verified (SAL-CAT-002) |
| PR-3.2 | Tax categories | Default GST categories seeded; rates effective-dated; the rate in force on the document date applies | Verified (SAL-CAT-001, 003, DB-SAL-002, 003) |
| PR-3.3 | Price lists | Customer-specific prices with fallback to selling price | Verified (SAL-PL-001) |
| PR-3.4 | Quotations | Lines, line and document discounts, taxes, terms, validity, notes; CGST/SGST vs IGST by place of supply; SEZ/export/LUT; no GST for unregistered supplier | Verified (SAL-Q-001…004, 007) |
| PR-3.5 | Versions | Sending locks a version; revising creates a new one and keeps the original | Verified (SAL-Q-002) |
| PR-3.6 | Statuses | draft/sent/accepted/rejected/expired/cancelled; expired derived from validity | Verified (SAL-Q-002) |
| PR-3.7 | PDF | Generated from the version snapshot; Indian formatting and amount in words | Verified (SAL-Q-006) |
| PR-3.8 | Customer acceptance (scenario 2) | Customer link to view, download, accept or reject; full history | Verified (SAL-Q-001, E2E-005) |
| PR-3.9 | Email sharing | Email queued with the link | Verified: delivered over SMTP by the email worker (BIL-EMAIL-001) |
| PR-3.10 | Sales orders (scenario 3 to the order) | From accepted quotations only, one live order per quotation, statuses and history | Verified (SAL-SO-001, 002); invoice step BIL-INV-001, E2E-006 |
| PR-3.11 | Sales reporting | Funnel, win rate, orders, top products, by salesperson | Verified (SAL-RPT-001) |

## Phase 4: Billing

| ID | Requirement | Acceptance criteria | Status |
|---|---|---|---|
| PR-4.1 | Invoices (scenario 3) | Draft entered directly or from a sales order or accepted quotation with identical values, customer details, taxes and references; one live invoice per order or quotation | Verified (BIL-INV-001, E2E-006) |
| PR-4.2 | Numbering | Allocated only at issue; per financial year (or continuous); ≤16 characters; configurable prefix and first number; consecutive under concurrency | Verified (BIL-INV-002, BIL-CON-001, DB-BIL-002) |
| PR-4.3 | Issue rules | Not future-dated; not before the latest issued invoice in the series; Rule 46(e) address for unregistered ≥ ₹50,000 [Verify]; immutable once issued | Verified (BIL-INV-002, DB-BIL-003) |
| PR-4.4 | Void and replacement | Only with no payments, credits or issued credit notes; reason required; number stays used; replacement draft links back | Verified (BIL-INV-003) |
| PR-4.5 | Payments (scenario 4) | Methods bank transfer/UPI/cheque/cash/card/other; allocation across invoices; partial and full settlement; overpayment kept as credit; refund; reversal reopens invoices; idempotent | Verified (BIL-PAY-001…003, E2E-006) |
| PR-4.6 | Overdue and reminders (scenario 5) | Overdue derived from due date and balance in the org timezone; scheduled reminders at configured offsets, never duplicated; manual reminder | Verified (BIL-OVD-001, E2E-006) |
| PR-4.7 | Credit notes (scenario 6) | Against one invoice at its rates; partial by amount or quantity; exact tax reversal; applied to the invoice or other invoices; refund; void only if unused | Verified (BIL-CN-001, 002, FIN-040…043, E2E-006) |
| PR-4.8 | Receivables | Ageing as of a date by customer and invoice (CSV); statement with opening/closing balances (CSV, PDF); Customer 360 summary | Verified (BIL-REC-001, E2E-006) |
| PR-4.9 | Customer invoice link (scenario 9, invoice part) | View, PDF, payments and credits without sign-in; only that invoice; revocable; expires | Verified (BIL-SEC-002, DB-BIL-005, E2E-006) |
| PR-4.10 | Access (scenarios 7, 8) | Own/team/all on invoices; billing roles enforced; other organizations see nothing | Verified (BIL-SEC-001, DB-BIL-001, 004) |
| PR-4.11 | Concurrency (scenario 10) | Parallel issues get distinct consecutive numbers; parallel payments never over-settle | Verified (BIL-CON-001) |
| PR-4.12 | Email delivery | Queued emails sent over SMTP with retry and backoff | Verified (BIL-EMAIL-001) |
| PR-4.13 | Debit notes | Increase an issued invoice | Deferred (documented limitation; void and replace, or a new invoice, meanwhile) |
