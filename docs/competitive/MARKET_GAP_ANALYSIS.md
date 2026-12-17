# Market gap analysis and executive summary

Last updated: 17 December 2026.
Companion documents (all in `docs/competitive/`): `COMPETITIVE_LANDSCAPE.md`, `FEATURE_COMPARISON_MATRIX.md`, `CUSTOMER_TO_CASH_BENCHMARK.md`, `UX_BENCHMARK.md`, `PRODUCT_DIFFERENTIATION_STRATEGY.md`, `COMPETITIVE_ROADMAP.md`, `PRICING_AND_PACKAGING_RESEARCH.md`, `COMPETITOR_SOURCE_REGISTER.md`.

**How to read this:** "Verified" means the capability exists in the code **and** its automated tests were re-run and passed on 17 Dec 2026 (310 of 310 tests: 47 money, 15 country packs, 4 contracts, 52 database, 174 API, 18 browser; V02). Everything labelled "proposed" does not exist yet. Competitor statements come only from official vendor pages; no competitor was used hands-on.

---

## Executive summary

### 1. Where VEYRA is already competitive (verified)
- **One record from lead to statement.** Lead → deal → quotation → customer acceptance → sales order → invoice → payment → credit note → receivables → statement → customer portal runs in one product and one database, with no re-typing, in about 28 user actions across 9 screens (browser tests E2E-003/005/006). None of the five competitors documents this path inside a single product at a single price: HubSpot needs a Revenue Hub seat for quotes (S05), Zoho splits CRM and Books into "two separate sets of transactions" when both are used (S20), Pipedrive and Freshsales invoice through third-party apps (S10, S14), and Salesforce billing is a separate product (S24).
- **Financial correctness and auditability.** A dedicated money engine (cross-checked against an independent integer implementation on 3,000 random documents), immutable issued invoices enforced in the database, append-only ledgers and audit log. Audit logs are Enterprise-only at Freshsales (S12). No comparative accuracy claim is made, because competitor accuracy was not measured.
- **Customer 360 with money.** Outstanding, overdue and last payment on the customer page natively; competitors that show this do so through integrations (S14, S20).
- **Plain-language access control.** Custom roles across 15 modules with own/team/all record scope and an escalation guard, verified by 27 tests. Pipedrive restricts permission sets to Premium+ (S08).
- **Multi-country foundations.** GST, VAT and US sales tax; per-document currency (UK, UAE, US browser tests).

### 2. Where competitors are stronger
- **Running service.** Every competitor is live. VEYRA has never been deployed, has no monitoring, no MFA, no pen test, and its tax rules are not yet reviewed by a chartered accountant (V04). This outweighs every feature gap.
- **CRM depth.** All five have custom fields, email/calendar sync, forecasting and mobile access; VEYRA has none of these. Zoho and Salesforce lead decisively on configuration (custom modules, blueprints, flows, validation rules; S16, S26).
- **Indian compliance depth.** Zoho Books uploads IRN e-invoices directly as a GSP from its Standard plan, has e-way bills and bank reconciliation (S19, S21). VEYRA has none of these, and no debit notes.
- **Internal approvals.** HubSpot (S03) and Zoho (S16, S18) have quote/discount approvals; VEYRA does not.
- **Productivity and AI.** Sequences, scoring, built-in calling and AI agents at HubSpot, Freshsales, Zoho and Salesforce (S01, S12, S16, S23).

### 3. Market gaps VEYRA can realistically fill
1. **Customer-to-cash for 5–100 person B2B sellers who today pay for a CRM plus an invoicing tool** and reconcile them (D1, D2). Realistic because VEYRA already has the verified core.
2. **Sales and finance on one customer page** (D3, D4), with free finance seats so finance is not priced out (pricing proposal).
3. **Governance without an admin**: audit log, roles and approvals in every paid plan, set up in guided screens (D5, D8).
4. **India-first GST correctness with a path to other countries** (D10), once CA review and IRN are done.

### 4. What must be built before commercial launch (P0, `COMPETITIVE_ROADMAP.md`)
R-08 production service (staging, monitoring, SES, restore drill, pen test) · R-01 CA review of tax rules · R-05 GST e-invoice (IRN) · R-02 custom fields · R-04 import wizard with opening balances · R-06 MFA · R-03 quote approval · R-07 real gateway test-mode runs · R-09 Customer 360 documents + setup checklist.

### 5. Features that can create long-term differentiation
D1 single authoritative record, D3 financial Customer 360, D4 funnel from lead to collected cash, D6 understandable automation (sentence preview, dry run, run history), D8 calculation breakdown and auditor export, D9 AI assists that show their sources and never move money on their own.

### 6. Recommended pricing and packaging (hypothesis; see pricing document)
Free (1–2 sellers, 20 invoices/month) · Growth ≈ ₹999 per selling seat/month (annual) with full customer-to-cash, portal, payments, recurring, roles and audit log · Business ≈ ₹1,999 with approvals, API/webhooks, multiple GSTINs, IRN. Finance/viewer seats free within limits; no onboarding fee; no platform fee on payments. **Not yet validated with customers.**

### 7. Prioritised roadmap
P0 launch gate (above) → pilot with 3–5 customers → P1 by pilot demand, defaulting to reporting/forecast (R-10), email and calendar sync (R-14), subscription auto-collection (R-16), API keys and webhooks (R-17), rule builder (R-18), UX items (R-19) → P2 AI, scoring, sequences, other countries' e-invoicing.

### 8. Top ten product decisions requiring approval

| # | Decision | Recommendation | Why it needs you |
|---|---|---|---|
| 1 | Approve AWS staging and production spend in ap-south-1 (R-08) | Approve staging now, production after the restore drill and load test pass there | Commercial cost; rule against provisioning without approval |
| 2 | Engage a chartered accountant for the [Verify] tax items (R-01) | Engage now; India first | Cost and external party |
| 3 | Choose a GST Suvidha Provider for IRN e-invoicing (R-05) | Shortlist two, decide on per-IRN cost and API quality | Contract and recurring cost |
| 4 | Target segment and positioning | 5–100 person B2B sellers replacing CRM + invoicing pair; India first | Shapes every later choice |
| 5 | Pricing model: per selling seat with free finance seats vs per organisation | Per selling seat + free finance/viewer seats | Revenue model |
| 6 | Price points and plan boundaries | Test ₹999 / ₹1,999 hypotheses in 10–15 interviews before publishing | Needs customer research |
| 7 | Custom fields design (columns vs JSONB, limits per plan) (R-02) | Typed fields stored as JSONB with a typed definition table and indexes on chosen fields; no per-plan cap below 100 per object | Large, hard-to-reverse data-model change |
| 8 | Scope of approvals for launch (R-03) | Single-step approval on discount % and margin %; multi-step later | Defines governance promise |
| 9 | AI provider and policy (R-23, P2) | Defer until after pilot; when started, assists only with sources shown and human send | Data-processing terms and cost |
| 10 | Allow trial accounts at the five competitors to complete the hands-on benchmark | Approve, using a dedicated work mailbox and no real customer data | Creates accounts and accepts third-party terms |

---

## 1. VEYRA capability assessment (repository inspection, 17 Dec 2026)

Method: code read at commit `4453e64`; every test suite re-run (V02); code searches for absent capabilities (V05). Searches that returned **no** code: `custom_field`, `debit_note`, `approval`, `round_robin`/`assignment_rule`/`auto_assign`, `mfa`/`totp`/`two_factor`, `forecast`, `scoring`/`lead_score`, `tds`/`withholding`, AI provider SDKs. The OpenAPI document's only security schemes are a staff session cookie and a CSRF header, so there is no API-key access for third parties.

| Area | Capability | Status | Evidence | Limitation |
|---|---|---|---|---|
| CRM | Leads | Verified | crm.test.ts, E2E-003 | Fixed statuses; no scoring |
| CRM | Companies and accounts | Verified | company-service, duplicate checks | — |
| CRM | Contacts | Verified | contact-service | — |
| CRM | Deals and multiple pipelines | Verified | pipeline-service (`POST /pipelines`), E2E-004 | Multi-currency not converted |
| CRM | Activities | Verified | activity-service; reminder rule (E2E-AUT-001) | No email/calendar sync |
| CRM | Lead assignment | Implemented (manual, Verified via ACC-SCOPE-002) · Not Started (rules) | Assign action, "assigned" notification | No round-robin or routing |
| CRM | Customer 360 | Verified | company overview incl. receivables | Not all document types listed |
| CRM | Data import | Verified for leads only · Not Started for others | `/leads/import` | No companies/contacts/products/opening balances |
| CRM | Data export | Verified | export-service, injection guard | 50,000-row cap |
| CRM | Custom fields | Not Started | V05 | — |
| Sales | Products and services | Verified | product-service | No inventory (by design) |
| Sales | Pricing (price lists, customer pricing) | Verified | price-list-service | No quantity breaks |
| Sales | Quotations | Verified | quotation-service (7 tests), E2E-005 | — |
| Sales | Quote approval (internal) | Not Started | V05 | — |
| Sales | Quote acceptance (customer) | Verified | public link and portal (E2E-005, E2E-PRT-001) | Typed name, no e-signature |
| Sales | Sales orders | Verified | sales-order-service | — |
| Sales | Document generation and versioning | Verified | quotation versions; PDFs for quotation, invoice, credit note, statement; branding settings | One layout per type |
| Billing | One-time billing | Verified | invoice-service, E2E-006 | — |
| Billing | Recurring billing | Verified (schedules, subscriptions) · Not Started (auto-charge) | subscriptions tests (15), E2E-SUB-001 | Invoices only, no card/mandate charging |
| Billing | Invoice lifecycle | Verified | DB immutability, void + replacement | — |
| Billing | Tax calculations | Verified (engine) · **Blocked** (professional review) | 47 money tests; GLB tests | [Verify] items need a CA |
| Billing | Discounts | Verified | line and document discounts | No guardrail without approvals |
| Billing | Credit notes | Verified | credit-note-service | One invoice per note; time limit not enforced |
| Billing | Debit notes | Not Started | V05 | — |
| Billing | Payment recording and allocation | Verified | payment-service | — |
| Billing | Receivables and statements | Verified | receivables-service, statement PDF | — |
| Billing | Payment gateways (Stripe, Razorpay) | **Testing** | 22 API tests + 2 browser tests against local stand-ins | Not run in real test mode |
| Billing | GST e-invoice (IRN), e-way bill | Not Started | out of MVP scope (V03) | — |
| Billing | Bank reconciliation | Not Started | — | Gateway reconciliation only |
| Platform | Organisation management | Verified | org tests | Single legal entity |
| Platform | User invitations and onboarding | Verified (in app) · **Blocked** (real email needs SES domain) | ACC-INV-001…006, E2E-ACC-001 | No setup checklist |
| Platform | Custom roles and permissions | Verified | ACC-ROLE, ACC-CAT | No field-level permissions |
| Platform | Team and record-level access | Verified | ACC-SCOPE-001…003, RLS tests | "Own" = assigned |
| Platform | Audit logs | Verified | append-only, ACC-SEC-003 | No viewer export |
| Platform | Notifications | Verified | automation tests | No push or mute |
| Platform | API | Implemented (internal REST, OpenAPI validated in tests) · Not Started (third-party keys) | API-OAS tests; V05 | Session-cookie auth only |
| Platform | Webhooks | Testing (inbound gateway webhooks) · Not Started (outbound) | ONL/RZP tests | — |
| Platform | Customer portal | Verified | portal tests (9), E2E-PRT-001 | — |
| Platform | Reporting and analytics | Verified (12 reports, dashboard) | reports tests, E2E-RPT-001, E2E-DSH-001 | No charts, custom reports or forecast |
| Platform | Workflow automation | Verified (9 built-in rules) · Not Started (builder) | automation tests | — |
| Platform | MFA / SSO | Not Started | V04 | — |
| Platform | Production deployment | **Blocked** | V04 (no AWS account) | — |
| Platform | AI assistance | Not Started | V05 | — |
| Platform | Mobile | Not Started | single-column fallback only | — |

## 2. Gap register

| Gap | Type | Who has it (source) | Severity for launch | Roadmap |
|---|---|---|---|---|
| Not deployed; no monitoring; no pen test | Operational | All five | Critical | R-08 |
| Tax rules not professionally reviewed | Financial risk | n/a | Critical | R-01 |
| No IRN e-invoice / e-way bill | Compliance (India) | Zoho Books (S21) | Critical for Indian sellers above the threshold | R-05 |
| No custom fields | Product | All five | High | R-02 |
| Import limited to leads | Switching cost | All five | High | R-04 |
| No MFA | Security | (not compared) | High | R-06 |
| No internal approval | Governance | HubSpot (S03), Zoho (S16) | High | R-03 |
| Gateways not run in real test mode | Financial risk | — | High | R-07 |
| No forecasting, charts, custom reports | Product | All five | Medium | R-10 |
| No email/calendar sync | Productivity | All five | Medium | R-14 |
| No subscription auto-charge | Revenue | HubSpot (S04), Zoho Billing (S22), Salesforce (S24) | Medium | R-16 |
| No third-party API keys or outbound webhooks | Ecosystem | HubSpot, Zoho, Pipedrive (S09, S17) | Medium | R-17 |
| No rule builder | Product | All five | Medium | R-18 |
| No debit notes, bank reconciliation | Finance depth | Zoho Books (S19) | Medium | R-13, R-12 |
| No mobile layout | Productivity | Zoho (S17) | Medium | R-20 |
| No AI | Differentiation | All five | Low for launch | R-23 |

## 3. Customer problems VEYRA addresses, with confidence

| Problem | Evidence it exists | VEYRA answer today | Confidence |
|---|---|---|---|
| Two tools for CRM and invoicing, data re-typed or synced | Vendors' own integration docs (S10, S14, S20) | Verified single record | High |
| Sales can't see unpaid invoices | Vendors build integrations to show it (S14, S20) | Verified Customer 360 tiles | High |
| Commerce features cost extra seats or add-ons | Pricing pages (S03, S05, S08, S12) | No pricing yet | Medium (depends on pricing decision) |
| Paid onboarding | S01 | No checklist yet (UX-02) | Medium |
| Needing an admin to configure | S16, S26 (inferred from model complexity) | Guided role wizard verified; no custom fields yet | Medium |
| Customer review data | Not gathered (no review sites used as evidence) | — | Low: run customer interviews |

## 4. Open research

1. Hands-on benchmark of the scenario in all five products (needs decision 10).
2. 10–15 customer interviews on tools, pain and willingness to pay.
3. Confirm the unverified items listed in the source register.
4. GSP shortlist and per-IRN pricing.
