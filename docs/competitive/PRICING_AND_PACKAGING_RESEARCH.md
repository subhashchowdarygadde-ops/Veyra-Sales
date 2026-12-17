# Pricing and packaging research

Last updated: 17 December 2026. Sources: `COMPETITOR_SOURCE_REGISTER.md`. All competitor prices are list prices as shown on the official page on the retrieval date; re-check before publishing anything.

## 1. Competitor price points

### HubSpot (USD per seat per month) — S01, S03
| Product | Free | Starter | Professional | Enterprise |
|---|---|---|---|---|
| Sales Hub | $0, up to 2 users | $7 and $20 shown (page does not label annual vs monthly) | $90 and $100 shown; **$1,500 one-time onboarding** | $150; **$3,500 onboarding** |
| Revenue Hub (quotes, invoices, subscriptions, payments) | $0, up to 2 users; 100 products | — | "Starts at $85" ($95 struck through); $57 promotion for new customers buying with Sales Hub | $140 |
| Payments | 0% platform fee for the first year, then 0.5% per transaction; 2.9% card processing (S03). HubSpot payments in US, UK, Canada; Stripe elsewhere (S02) |

### Pipedrive (USD per seat per month, billed annually) — S07, S09
Lite $14 · Growth $39 · Premium $59 · Ultimate $79. Monthly prices not shown. Smart Docs, Projects, LeadBooster are add-ons below Premium (S08); add-on prices not stated on pages read. Leads + deals per user: 2,500 Lite, 5,000 Growth; 15,000 per company on Premium (S09).

### Freshsales (USD per user per month, billed annually) — S12
Growth $9 · Pro $39 · Enterprise $59. Add-ons: Branded documents $19/user/month; Freddy AI Agent $49 per 100 sessions. Annual saves 20%. 14-day trial; no free plan shown.

### Zoho (India, INR, billed annually, taxes extra) — S16, S19, S22
| Product | Plans |
|---|---|
| Zoho CRM (per user) | Free 3 users · Standard ₹800 · Professional ₹1,400 · Enterprise ₹2,400 · Ultimate ₹2,600 |
| Zoho Books (per organisation) | Standard ₹749 (3 users, 5,000 invoices/yr) · Professional ₹1,499 (5 users) · Premium ₹2,999 (10) · Elite ₹4,999 (15) · Ultimate ₹7,999 (25) |
| Zoho Billing (per organisation, USD on Indian page) | Standard $39 (3 users) · Premium $79 (10 users; subscriptions, dunning) · extra users $7.5 |

### Salesforce (USD per user per month, billed annually) — S23, S24
Starter $25 · Pro $100 · Core $195 · Advanced $395 · Max $550 (contact us). Revenue Cloud Billing: price on request.

## 2. Worked comparison for the benchmark company

Kestrel Industrial Supplies: 7 people who sell (6 reps + 1 manager), 2 finance, 1 owner = 10 users needing quote-to-cash; India. Monthly list cost, cheapest combination that covers quotes + invoices + payments, from the sources above. Currency conversion is not applied; figures are shown in the vendor's currency.

| Stack | Calculation | Monthly list cost | Notes |
|---|---|---|---|
| Zoho CRM Professional (quotes, SO, invoices in CRM) | 10 × ₹1,400 | ₹14,000 | Inventory modules in CRM (S17); for GST e-invoicing, bank reconciliation and statements add Books |
| Zoho CRM Standard + Books Premium | 8 × ₹800 + ₹2,999 (10 Books users) | ₹9,399 | Two products; finance users in Books; two transaction sets if both paths are used (S20) |
| HubSpot Sales Hub Pro + Revenue Hub Pro | 10 × $90 + 7 × $85 + onboarding | ≈ $1,495 + $1,500 once | Seat counts are an assumption (quotes need a Revenue Hub seat, S05); payments fees on top |
| Pipedrive Premium + third-party invoicing | 10 × $59 + invoicing app | $590 + app | Invoicing app cost not included (S10) |
| Freshsales Pro + Branded documents + QuickBooks | 10 × $39 + 7 × $19 + QuickBooks | $523 + QuickBooks | Integration one-way (S14) |
| Salesforce Pro Suite + Revenue Cloud Billing | 10 × $100 + Billing | $1,000 + quote | Billing price on request (S24) |

These are list prices for illustration only; discounts, seat mixes and taxes change them.

## 3. Packaging patterns observed

1. **Commerce behind a second product or add-on** (HubSpot Revenue Hub, Freshsales documents, Pipedrive Smart Docs below Premium, Salesforce Billing).
2. **Governance at the top tier**: audit logs and field-level permissions only on Freshsales Enterprise (S12); permission sets on Pipedrive Premium+ (S08); advanced approvals on HubSpot Revenue Hub Enterprise (S03).
3. **Volume caps on lower tiers**: Pipedrive leads+deals per user (S09); Zoho storage 100,000 records on Standard (S16); Zoho Books invoices per year (S19).
4. **Onboarding fees** at HubSpot Pro and Enterprise (S01).
5. **Per-organisation billing for finance tools** (Zoho Books, Zoho Billing) versus **per-seat for CRM**.

## 4. Recommended VEYRA packaging (proposal, needs approval and validation)

Principles, each tied to a pattern above:
- Everything needed for customer-to-cash in every paid plan: quotations, sales orders, invoices, credit notes, payments, receivables, statements, portal, recurring (counters pattern 1).
- Audit log and custom roles in every paid plan; VEYRA already has them (counters pattern 2).
- No onboarding fee; self-serve setup (UX-02) (counters pattern 4).
- No VEYRA platform fee on online payments; sellers connect their own Stripe/Razorpay keys, as already decided (ADR-0007).
- Charge per **selling** seat; finance, viewer and accountant seats free up to a fair limit, because the product's value is shared between sales and finance and per-seat pricing discourages giving finance access.

| Plan | Who | Includes | Price hypothesis (to test) |
|---|---|---|---|
| Free | 1–2 sellers trying it | CRM, quotations, up to 20 invoices/month, VEYRA footer on documents | ₹0 |
| Growth | Teams up to ~25 | Full customer-to-cash, portal, online payments, recurring, 9 built-in automations, reports, custom roles, audit log, imports | ₹999 per selling seat/month billed annually; 3 free finance/viewer seats |
| Business | Teams needing control | Growth + quote approvals, custom fields and rules beyond Growth limits, API keys and webhooks, multiple GSTINs, IRN e-invoicing, priority support | ₹1,999 per selling seat/month billed annually; 10 free finance/viewer seats |
| Add-ons (later) | — | AI assist credits; extra e-invoice volume if the GSP charges per IRN | Pass-through cost + margin |

Why these numbers are hypotheses: they sit between Zoho CRM Standard/Professional (₹800/₹1,400 per user) and the cost of CRM + Books for the same team (§2), and below HubSpot or Salesforce. **No willingness-to-pay research has been done.** Before publishing:
1. Interview 10–15 target businesses using a CRM + invoicing pair (Van Westendorp or simple price-ladder questions).
2. Model gross margin from AWS, SES and GSP costs on staging (unknown today; V04).
3. Decide whether invoices beyond the Free cap are counted per month or per year.

## 5. Risks

- Free finance seats could be abused as selling seats; mitigate with role templates (finance seats cannot own deals).
- If the GSP charges per IRN, Business-plan e-invoicing needs a volume allowance.
- Price-led positioning against Zoho is fragile; lead with the single-record story (D1–D4) and use price as a supporting point.
