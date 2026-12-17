# Product differentiation strategy

Last updated: 17 December 2026. Sources: `COMPETITOR_SOURCE_REGISTER.md`.

Each differentiator below separates **what VEYRA has today (verified, V02)** from **what is proposed**. A differentiator is only claimed in marketing once its success metric has been measured.

## Positioning statement (proposed)

> One record from first enquiry to final payment, with tax-correct documents, for growing businesses that today run a CRM and an invoicing tool side by side.

Target customer: 5–100 person B2B sellers of goods and services that quote, invoice and chase payment themselves (India first; UK, UAE, US packs exist). Not targeted: enterprises needing custom objects and territory planning (Salesforce, Zoho Enterprise), or pure accountants' tools (Zoho Books).

## D1. One authoritative customer and transaction record

- **Customer problem:** customer, tax ID and product details are kept in two systems and drift.
- **Competitor evidence:** Zoho states CRM-native and Books-synced transactions become "two separate sets of transactions" (S20). Freshsales' QuickBooks integration is one-way and lists invoices only for contacts who are already QuickBooks customers (S14). Pipedrive creates invoices in a third-party app (S10).
- **VEYRA today:** Verified. One PostgreSQL database; lead conversion creates company, contact and deal; documents are converted in place; Customer 360 reads the same ledger (E2E-003/005/006).
- **Proposed:** opening-balance import and an accounting export so the record stays authoritative after migration (R-04, R-12).
- **Customer value:** no re-typing; one place to answer "what does this customer owe and what are we selling them?"
- **Complexity:** Low for the import (pattern exists); Medium for accounting export.
- **Success metric:** in onboarding interviews, % of pilot customers who retire their second tool within 60 days (target ≥ 50%); zero customer-record duplicates created by conversion in production (measured by the duplicate check).

## D2. Seamless CRM-to-billing conversion

- **Customer problem:** quote, order and invoice are re-keyed; mismatches cause disputes.
- **Competitor evidence:** HubSpot quotes need a Revenue Hub seat (S05); Pipedrive documents are an add-on below Premium (S08); Freshsales quotes need the CPQ add-on (S12, S13); Salesforce billing is a separate product (S24).
- **VEYRA today:** Verified. Deal products → quotation (versioned) → customer acceptance → sales order → invoice, using one money engine (≈ 28 actions end to end, `CUSTOMER_TO_CASH_BENCHMARK.md` §3).
- **Proposed:** internal approval (R-03); milestone/advance invoicing from an order (e.g. 50/50); IRN e-invoice at issue (R-05).
- **Value:** faster quote-to-invoice, fewer credit notes for errors.
- **Complexity:** Medium.
- **Metric:** median time from quotation acceptance to first invoice issued (target: same day for ≥ 80% of pilot orders); credit notes issued for "pricing error" reason ≤ 2% of invoices.

## D3. Customer 360 with financial context

- **Customer problem:** sales pitch more to customers with overdue invoices; finance chases without knowing a renewal is in negotiation.
- **Competitor evidence:** Zoho shows Books summaries inside CRM via the integration (S20); Freshsales shows QuickBooks invoices on the contact (S14). Both depend on a sync.
- **VEYRA today:** Verified tiles for outstanding, overdue and last payment on the company page (`screenshots/35`).
- **Proposed:** UX-01 (all documents on the page, configurable tiles) and the overdue badge on deal cards (UX-03).
- **Metric:** share of won deals where the customer had overdue invoices at won date (expect a fall after release; baseline first); DSO for pilot customers after 90 days versus their first 30.

## D4. End-to-end customer-to-cash visibility

- **Customer problem:** owners cannot see pipeline, billed and collected on one screen.
- **Competitor evidence:** HubSpot Revenue Hub advertises "quoted, billed, and collected" reporting (S02) as part of a paid hub.
- **VEYRA today:** Verified role-aware dashboard with sales and billing metrics and 12 reports (E2E-DSH-001, E2E-RPT-001).
- **Proposed:** a single funnel report Lead → Won → Quoted → Ordered → Invoiced → Collected with drill-down and leakage at each step; charts (R-10).
- **Metric:** weekly active owners viewing the funnel (target ≥ 60% of paying orgs); time to answer "how much of last month's won value is collected?" under 10 seconds (task test).

## D5. Easy organisation-level customisation

- **Customer problem:** CRMs need an administrator; small firms cannot afford one.
- **Competitor evidence:** Zoho's depth (blueprints, 10–500 custom modules, validation rules) is sized by edition (S16); Salesforce layers profiles, permission sets and groups (S26); HubSpot charges onboarding fees on Pro and Ent (S01).
- **VEYRA today:** Verified guided role wizard and plain-language permissions; no custom fields.
- **Proposed:** typed custom fields (R-02), configurable lead statuses, required fields per pipeline stage, approval thresholds: each set up in a guided screen, not a designer.
- **Complexity:** Medium–High (custom fields touch reports, exports, imports, API).
- **Metric:** median time for a new admin to add a field and use it in a report (target < 3 minutes in usability tests); % of orgs that customise something in week 1.

## D6. Powerful but understandable automation

- **Customer problem:** automation builders are powerful but opaque; rules fire unexpectedly.
- **Competitor evidence:** HubSpot sizes workflows by tier (50 restricted on Starter, 300 Pro, 1,000 Ent) (S01); Salesforce Pro Suite allows 5 flows per org (S23); Zoho 30–150 rules per module (S16).
- **VEYRA today:** Verified 9 built-in rules with on/off, email copy and days settings (ADR-0012).
- **Proposed:** a rule builder limited to "When [VEYRA event] and [conditions] then [create task / notify / send email / assign]", with a plain-English sentence preview, a dry run against last 30 days ("would have fired 12 times"), and a run history per rule.
- **Metric:** rules created per org; rules disabled within 7 days of creation (proxy for surprise; target < 15%).

## D7. Transparent pricing and packaging

- **Customer problem:** price jumps and add-ons for basic commerce features.
- **Competitor evidence:** HubSpot onboarding $1,500/$3,500 (S01) and a separate Revenue Hub seat for quotes (S05); Freshsales $19/user for documents (S12); Pipedrive add-ons below Premium (S08); Zoho Books priced per organisation separate from CRM (S19).
- **VEYRA today:** no pricing exists. Nothing to claim yet.
- **Proposed:** see `PRICING_AND_PACKAGING_RESEARCH.md`: quotations, invoicing, portal and payments in every paid plan; no onboarding fee; no platform fee on payments; free finance/viewer seats.
- **Metric:** trial-to-paid conversion; share of lost deals citing price (sales notes); expansion revenue without upgrade friction.

## D8. Reliable financial calculations and transaction auditability

- **Customer problem:** rounding and tax errors on invoices; edits to issued documents.
- **Competitor evidence:** Freshsales audit logs are Enterprise-only (S12); Salesforce Revenue Cloud Billing uses external tax engines for line tax (S24). No competitor's calculation accuracy was measured, so **no comparative accuracy claim is made**.
- **VEYRA today:** Verified. 47 money tests including FIN-010, which compares the engine with an independent integer-only implementation on 3,000 random documents; issued invoices immutable in the database; append-only ledgers and audit log in every plan.
- **Gap:** tax rules not yet reviewed by a chartered accountant (Blocked, V04).
- **Proposed:** CA review (R-01); a customer-visible "calculation breakdown" on every document; audit viewer with export (R-11).
- **Metric:** zero calculation defects reported in production; audit export used by ≥ 1 pilot customer's auditor.

## D9. Proactive AI assistance (P2)

- **Customer problem:** reps don't know what to do next; finance writes the same chase emails.
- **Competitor evidence:** HubSpot agents on credits (S01) and a Revenue agent for overdue invoices in beta (S02); Freshsales Freddy AI Agent $49 per 100 sessions (S12); Zoho Zia limits by edition (S16); Salesforce Agentforce from Core (S23).
- **VEYRA today:** Not Started.
- **Proposed:** narrow, checkable assists that never change money on their own: draft a payment-reminder email from the ledger; summarise a customer before a call; flag deals at risk using the existing quiet/overdue signals. Every AI output shows its source records and needs a human to send or save.
- **Complexity:** Medium; needs a provider decision, data-processing terms and cost controls.
- **Metric:** % of AI drafts sent with light edits; collection rate on AI-drafted reminders versus template reminders.

## D10. Multi-country billing architecture

- **Customer problem:** sellers who export or have customers abroad need correct tax and currency per document.
- **Competitor evidence:** HubSpot payments only in US, UK and Canada (S02); Zoho Books sells per-country editions (S19, S21). No other competitor multi-country tax claim was verified.
- **VEYRA today:** Verified country packs (IN, AE, GB, US, generic), GST/VAT/US manual sales tax, per-document currency with minor units enforced in the database (E2E-GLB-001…003).
- **Gap:** no e-invoicing for any country, no exchange-rate feed, single legal entity.
- **Proposed:** keep India deep first (IRN, e-way bill, debit notes, multiple GSTINs), then UAE/UK e-invoicing when those markets are opened.
- **Metric:** share of invoices issued in a non-home currency or tax regime among pilot customers; zero tax-regime defects.

## What not to differentiate on

- Breadth of CRM customisation (Zoho, Salesforce lead decisively; S16, S26).
- Built-in telephony and marketing (HubSpot, Freshsales; S01, S12): integrate instead.
- "Faster than X" claims until the hands-on benchmark is run.
