# Competitive landscape

Last updated: 17 December 2026. Sources: `COMPETITOR_SOURCE_REGISTER.md` (IDs S01–S26, V01–V06).

VEYRA Sales is a customer-to-cash product: CRM, quotations, sales orders, invoicing, payments, receivables and a customer portal on one record, for growing businesses (India first, with UK, UAE and US tax packs). This document describes how the five benchmark competitors are put together, so the other documents can compare like with like.

## 1. How each competitor covers customer-to-cash

| Vendor | CRM product | Quote product | Billing / invoicing product | How they connect | Source |
|---|---|---|---|---|---|
| HubSpot | Sales Hub (Free, Starter, Professional, Enterprise) | Revenue Hub Professional/Enterprise ("quotes"); legacy quotes no longer offered to new users | Revenue Hub (invoices, payment links, subscriptions on all plans incl. Free) | Same platform and records; quotes need a Revenue Hub seat | S01–S05 |
| Zoho | Zoho CRM (Free, Standard, Professional, Enterprise, Ultimate) | CRM inventory modules (Professional+) **or** Zoho Books estimates via the Zoho Finance module | Zoho Books (per organisation) and Zoho Billing for subscriptions | Separate apps joined by an integration; CRM-native and Books-synced transactions are kept as "two separate sets of transactions" | S16, S17, S19–S22 |
| Pipedrive | Pipedrive (Lite, Growth, Premium, Ultimate) | Smart Docs (included Premium+, add-on below) | None native; invoices are created in a third-party app from the deal | Marketplace integration (e.g. QuickBooks) | S07–S10 |
| Freshworks | Freshsales (Growth, Pro, Enterprise) | CPQ / "Branded documents" add-on, $19/user/month | None native in the sources read; QuickBooks integration is one-way and shows invoices on the contact | Marketplace integration | S12–S14 |
| Salesforce | Sales Cloud (Starter, Pro, Core, Advanced, Max) | Standard Quotes from opportunities; Pro Suite lists "sales quoting" | Revenue Cloud Billing, a separate product, price on request | Same platform; separate licence | S23–S25 |
| **VEYRA Sales** | Built in | Built in (versions, customer link, accept/reject) | Built in (invoices, credit notes, payments, receivables, recurring, portal) | One database, one customer record, documents converted in place | V01–V03 |

**Pattern supported by the sources:** none of the five sells CRM and invoicing-with-receivables as one product at one price. HubSpot and Salesforce keep them on one platform but behind a second paid product (Revenue Hub, Revenue Cloud Billing). Zoho sells two products and integrates them. Pipedrive and Freshsales rely on third-party accounting tools.

## 2. Competitor profiles

### HubSpot
- **Packaging:** Sales Hub Starter lists $7 and $20 per seat per month (the page does not say which is annual and which monthly); Professional $90/$100 with a $1,500 onboarding fee; Enterprise $150 with $3,500 onboarding (S01). Revenue Hub Professional "starts at $85/mo/seat" ($95 struck through; a $57 promotion for new customers buying with Sales Hub); Enterprise $140 (S03).
- **Strengths (evidenced):** one platform with a configurable record page: header with up to five chosen properties, tabbed main workspace, associated records in the right sidebar (S06). Up to 15 pipelines on Starter, 100 on Professional, 350 on Enterprise (S01). Revenue Hub adds CPQ guardrails, contracts, subscriptions, sales tax automation and revenue reporting (S02, S03).
- **Constraints (evidenced):** quotes need a Revenue Hub Professional/Enterprise seat (S05); advanced approvals (up to 10 approvers, 5 steps) only on Revenue Hub Enterprise (S03); payment schedules are not available on the new quotes (S05); HubSpot payments is available in the US, UK and Canada; elsewhere Stripe is used (S02); 0.5% platform fee after the first year plus 2.9% card processing (S03). No Indian GST invoicing appears on any page read (not claimed as missing).

### Zoho (CRM + Books + Billing)
- **Packaging (India, per user/month billed annually):** CRM Standard ₹800, Professional ₹1,400, Enterprise ₹2,400, Ultimate ₹2,600; Free for 3 users (S16). Books per organisation: Standard ₹749 (3 users), Professional ₹1,499 (5), Premium ₹2,999 (10), Elite ₹4,999 (15), Ultimate ₹7,999 (25) (S19). Billing Standard $39, Premium $79 per organisation, subscriptions and dunning on Premium (S22).
- **Strengths:** breadth and configuration: blueprints (Professional 3, Enterprise 50, Ultimate 100), approval processes on every paid edition, up to 500 custom modules, up to 50 pipelines, validation rules, CPQ price rules (S16, S18). Books is a GST Suvidha Provider that uploads e-invoices to the IRP directly, from the Standard plan (S21), with bank reconciliation, customer portal and sales orders on entry plans (S19).
- **Constraints:** CRM and Books are separate applications. Transactions created in CRM's own Quotes/Sales Orders/Invoices modules "will not sync" with those created through the Zoho Finance module, so "two separate sets of transactions will be created" (S20). Inventory modules (quotes, sales orders, invoices) start at CRM Professional (S17).

### Pipedrive
- **Packaging:** Lite $14, Growth $39, Premium $59, Ultimate $79 per seat per month billed annually (S07).
- **Strengths:** pipeline-first selling; per-stage "rotting" marks idle deals red on the board (S11); product catalogue on all plans (S08); automations from Growth (S08).
- **Constraints:** leads + deals capped at 2,500 per user on Lite and 5,000 on Growth (S09); permission sets and visibility groups only on Premium and Ultimate (S08); documents/e-signature (Smart Docs) is an add-on below Premium (S08); invoices are created in a third-party app and "third-party apps may involve extra costs" (S10).

### Freshsales
- **Packaging:** Growth $9, Pro $39, Enterprise $59 per user per month billed annually; Branded documents $19/user/month; Freddy AI Agent $49 per 100 sessions (S12).
- **Strengths:** built-in chat, email and phone from Growth; contact scoring, deal insights, territory management and sequences from Pro (S12); role scopes All / Territory / Owned per action (S15).
- **Constraints:** quotes/documents need the CPQ add-on (S12, S13); field-level permissions, custom modules, sandbox and audit logs only on Enterprise (S12); the QuickBooks integration is one-way and "Invoices are listed only for those leads or contacts who are customers in Quickbooks" (S14).

### Salesforce Sales Cloud
- **Packaging:** Starter $25, Pro $100, Core $195, Advanced $395, Max $550 per user per month billed annually (S23). Revenue Cloud Billing priced on request (S24).
- **Strengths:** the deepest permission model: profiles for baseline access, permission sets and permission set groups layered on top, with muting (S26); quote sync back to the opportunity and PDF templates (S25); Revenue Cloud Billing covers schedule-based invoicing, payment application, usage models and collections (S24).
- **Constraints:** Pro Suite limits Flow Builder to "5 flows per org" (S23); billing is a separate product with external tax engines for invoice-line tax (S24); configuration typically needs an administrator (inferred from the model in S26; not a measured claim).

## 3. Where VEYRA sits

| Dimension | VEYRA today (verified, V02) | Market position |
|---|---|---|
| Scope | Lead → deal → quotation → sales order → invoice → payment → credit note → receivables → statement → portal, one database | Only Zoho matches the scope, with two to three products; HubSpot and Salesforce need a second paid product |
| Depth of CRM | Leads, companies, contacts, multiple pipelines, activities, tags, Customer 360, CSV export, lead CSV import | Behind all five on custom fields, email/calendar sync, lead routing, scoring, sequences, mobile |
| Depth of finance | Precise money engine (47 tests incl. 3,000-document cross-check), GST/VAT/US sales tax, immutable issued documents, append-only ledgers, credit notes, ageing, statements | Ahead of the four CRMs on GST receivables; behind Zoho Books on IRN e-invoicing, e-way bills, debit notes and bank reconciliation |
| Configurability | Custom roles over 15 modules with own/team/all scope, 9 built-in automation rules | Far behind Zoho and Salesforce (custom modules, blueprints, flows, validation rules) |
| Production readiness | Not deployed; tax rules not reviewed by a CA; no MFA; no monitoring (V04) | Every competitor is a live service. This is the largest gap |

The full feature comparison is in `FEATURE_COMPARISON_MATRIX.md`; the workflow comparison in `CUSTOMER_TO_CASH_BENCHMARK.md`.
