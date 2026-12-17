# Competitive roadmap

Last updated: 17 December 2026. Inputs: `FEATURE_COMPARISON_MATRIX.md`, `CUSTOMER_TO_CASH_BENCHMARK.md`, `UX_BENCHMARK.md`, `PRODUCT_DIFFERENTIATION_STRATEGY.md`.

This is a **proposal for approval**. Nothing here has been started. No item is counted as a VEYRA capability until it reaches "Verified" in `DEVELOPMENT_PROGRESS.md`.

## Scoring

Each item is scored 1 (low) to 5 (high):
- **Impact** on target customers · **Comp** competitive importance (how many of the five competitors have it, and how visibly) · **Rev** revenue potential (wins deals, enables a plan, or unblocks launch)
- **Cx** development complexity · **Risk** security or financial risk if done wrongly or left undone
- **Value = Impact + Comp + Rev** (max 15). Complexity and risk are shown separately rather than folded into one number, so a high-risk item is never hidden by a high value.
- Size: S (days), M (1–3 weeks), L (more than 3 weeks), for one experienced developer, before review. These are rough and should be re-estimated.

## P0: required for a commercially credible customer-to-cash product (launch gate)

| ID | Recommendation | Impact | Comp | Rev | Value | Cx | Risk | Size | Dependencies | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| R-08 | Production service: staging and production in ap-south-1, monitoring and error tracking, SES email with bounce handling, RDS restore drill, independent penetration test | 5 | 5 | 5 | 15 | 4 | 5 | L | **AWS account and spend approval**; choice of error-tracking provider; pen-test vendor | V04 items 12–15 |
| R-01 | Chartered-accountant review of all [Verify] tax rules (India GST first), then fix findings | 5 | 4 | 5 | 14 | 2 | 5 | M | **CA engagement (cost)** | V04 item 6; matrix "Tax calculation" |
| R-05 | GST e-invoice (IRN) at invoice issue, through a GST Suvidha Provider; e-way bill after | 5 | 4 | 5 | 14 | 4 | 4 | L | **GSP choice and contract**; R-01 | Zoho Books does this from Standard (S21) |
| R-02 | Typed custom fields on leads, companies, contacts, deals and products, usable in lists, filters, exports, imports, reports and API | 5 | 5 | 4 | 14 | 4 | 2 | L | Design decision on storage (columns vs JSONB) | All five competitors (matrix); "custom fields deferred" (V03) |
| R-04 | Import wizard: companies, contacts, products, open invoices, opening balances (UX-08) | 5 | 4 | 5 | 14 | 3 | 3 | M | R-02 for custom columns (can ship before, then extend) | Switching cost from any competitor |
| R-06 | MFA (TOTP) for owners and administrators, then optional for all | 4 | 4 | 4 | 12 | 2 | 5 | M | — | V04 recommendation 5 |
| R-03 | Quote approval when discount or margin crosses a threshold; single approver step first (UX-06) | 4 | 4 | 4 | 12 | 2 | 4 | M | Notifications (exists) | HubSpot (S03), Zoho (S16, S18) |
| R-07 | Run Stripe and Razorpay checklists in their real test modes, then live with a pilot seller | 4 | 3 | 4 | 11 | 1 | 4 | S | Seller test keys | V04; status "Testing" |
| R-09 | Customer 360 with all documents and configurable tiles (UX-01); guided setup checklist and sample data (UX-02) | 4 | 4 | 4 | 12 | 2 | 1 | M | — | S06, S01, S07 |

## P1: required to compete effectively with established CRMs

| ID | Recommendation | Impact | Comp | Rev | Value | Cx | Risk | Size | Dependencies | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| R-10 | Reporting: charts on the dashboard, customer-to-cash funnel report, weighted forecast with commit categories, scheduled email of reports | 4 | 5 | 4 | 13 | 3 | 2 | L | — | Forecasting at all five (matrix) |
| R-14 | Email logging and calendar sync (Google, Microsoft) | 4 | 5 | 4 | 13 | 4 | 3 | L | OAuth app verification with Google/Microsoft | All five (matrix) |
| R-16 | Automatic collection for subscriptions: card on file (Stripe), UPI Autopay / e-mandate (Razorpay) | 4 | 3 | 5 | 12 | 3 | 5 | M | R-07; gateway approvals for mandates | ADR-0008 §13 |
| R-17 | Scoped API keys with rate limits; signed outbound webhooks from the existing outbox | 4 | 4 | 4 | 12 | 3 | 4 | M | — | V05 (session-cookie auth only) |
| R-18 | Automation rule builder: event → conditions → action, with sentence preview, dry run and run history (D6) | 4 | 5 | 3 | 12 | 4 | 3 | L | R-02 for conditions on custom fields | S01, S16, S23 |
| R-19 | Deal cards with next step and idle warning (UX-03), global search (UX-04), role-based navigation (UX-05), Today view (UX-07) | 4 | 4 | 3 | 11 | 3 | 1 | M | — | S11, S12 |
| R-12 | Accounting export / sync (Tally, Zoho Books, QuickBooks, Xero) | 4 | 3 | 4 | 11 | 3 | 3 | M | Choice of first target with pilot customers | Bank reconciliation stays in accounting tools |
| R-15 | Lead assignment rules: round-robin, by territory/source | 3 | 4 | 3 | 10 | 2 | 1 | M | — | S07, S12, S23 |
| R-13 | Debit notes; enforce credit-note time limit after CA review | 3 | 2 | 3 | 8 | 2 | 4 | S | R-01 | V03 limitations |
| R-21 | Field-level permissions (cost, margin, bank details); multiple GSTINs per organisation | 3 | 3 | 3 | 9 | 3 | 4 | M | — | S12, S26; V03 |
| R-20 | Responsive mobile layout for leads, deals, activities, Customer 360; then PWA | 4 | 3 | 3 | 10 | 3 | 1 | M | — | Zoho mobile apps (S17) |
| R-22 | Quantity-break pricing, 2–3 more document layouts, acceptance evidence (IP, time, document hash), e-signature provider | 3 | 3 | 3 | 9 | 2 | 2 | M | — | S03, S05, S07 |
| R-11 | Audit-log viewer with filters and CSV export | 3 | 3 | 3 | 9 | 1 | 2 | S | — | Freshsales audit logs Enterprise-only (S12) |

## P2: advanced differentiation, AI and ecosystem

| ID | Recommendation | Impact | Comp | Rev | Value | Cx | Risk | Size | Dependencies |
|---|---|---|---|---|---|---|---|---|---|
| R-23 | AI assists with sources shown and human send: payment-reminder drafts, pre-call customer summary, at-risk deal flags (D9) | 4 | 4 | 3 | 11 | 3 | 3 | M | AI provider decision, data-processing terms, cost cap |
| R-24 | Lead scoring (rule-based first) and configurable lead statuses | 3 | 4 | 2 | 9 | 2 | 1 | S | R-02 |
| R-25 | Sequences / cadences | 3 | 3 | 2 | 8 | 4 | 3 | L | R-14 |
| R-26 | Role preview "view as" (UX-09) | 2 | 2 | 1 | 5 | 2 | 2 | S | — |
| R-27 | UAE and UK e-invoicing; exchange-rate feeds; multiple legal entities | 3 | 2 | 3 | 8 | 5 | 4 | L | Market entry decision |
| R-28 | Telephony and WhatsApp integrations (not built in) | 3 | 3 | 2 | 8 | 3 | 2 | M | Partner choice |
| R-29 | App marketplace / custom modules / sandbox | 2 | 3 | 2 | 7 | 5 | 3 | L | R-17 |

## Suggested sequence

1. **Launch gate (P0), in this order:** R-01 and R-08 start first because they wait on outside parties; R-06 and R-07 are small and lower risk; R-02 → R-04 (import benefits from custom fields); R-03; R-09; R-05 (after R-01 and a GSP choice).
2. **Pilot with 3–5 customers** on staging-quality production, then the P1 items those pilots ask for most, defaulting to R-10, R-14, R-16, R-17.
3. **P2** only after paying customers and usage data exist.

## Explicitly not recommended

- A general process designer like Zoho Blueprint or Salesforce Flow (complexity 5, against D5).
- Building telephony, marketing email or a bank-feed engine in-house.
- Any architecture change: every item above fits the existing modular monolith, outbox and money package (ADR-0001, ADR-0004, ADR-0005).
