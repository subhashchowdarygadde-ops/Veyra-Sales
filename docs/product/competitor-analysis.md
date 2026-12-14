# VEYRA Sales: Competitor Analysis

Status: Phase 0 draft, 14 Dec 2026.
Scope: CRM (HubSpot, Pipedrive, Zoho CRM, Freshsales, Salesforce) and billing (Stripe Invoicing, Zoho Books, QuickBooks, FreshBooks).

## Method and limits

This analysis uses public product pages, public pricing pages and third-party pricing summaries, read in December 2026. No competitor product was signed into or used hands-on, so statements about in-product UX come from public documentation, marketing pages and widely known product patterns, not from inspection. Prices change often; treat them as indicative and re-check before any pricing decision. Sources are listed at the end.

## 1. Pricing and packaging snapshot

| Product | Entry paid tier | Mid tier | Notes |
|---|---|---|---|
| HubSpot Sales Hub | Starter from $7/seat/mo | Professional from $90/seat/mo + $1,500 onboarding | Enterprise from $150/seat/mo + $3,500 onboarding. Quotes/invoices/payments are pushed into a separate "Revenue Hub" add-on ($57–98/seat/mo). Free tier for 2 users. |
| Pipedrive | Lite €14/seat/mo (annual) | Growth €39, Premium €49 | Ultimate €79. Documents/e-signature ("Smart Docs") is an add-on below Premium. No native invoicing; relies on integrations. |
| Zoho CRM | Standard ₹800/user/mo (annual) | Professional ₹1,400 | Enterprise ₹2,400, Ultimate ₹2,600. Free for 3 users. Billing lives in separate Zoho Books / Zoho Billing products. |
| Freshsales | Growth $9/user/mo (annual) | Pro $39 | Enterprise $59. Branded quotes are a $19/user add-on. No free plan currently advertised. |
| Salesforce Sales Cloud | Enterprise-oriented | — | Heaviest configuration and admin burden; reference point for depth, not for simplicity. |
| Stripe Invoicing | Starter 0.4% per paid invoice | Plus 0.5% (adds quotes) | Plus normal payment processing fees. No CRM. |
| Zoho Books (India) | Standard ₹749/org/mo (annual) | Professional ₹1,499, Premium ₹2,999 | Elite and Ultimate above. Strong GST, e-invoice (IRN), e-way bill. No CRM pipeline. |
| QuickBooks / FreshBooks | Per-business subscription | — | Accounting/invoicing-first; CRM is minimal. |

**Pattern:** every major CRM charges per seat and either omits billing or sells it as a separate product/add-on. Every billing tool either omits CRM or offers a thin customer list. For an Indian SMB, getting pipeline + GST-correct invoicing + payment collection today usually means two subscriptions and an integration.

## 2. Capability comparison

Legend: ● strong / native, ◐ partial or add-on, ○ absent or via third party.

| Capability | HubSpot | Pipedrive | Zoho CRM | Freshsales | Stripe Inv. | Zoho Books | QB/FreshBooks |
|---|---|---|---|---|---|---|---|
| Leads & contacts | ● | ● | ● | ● | ○ | ◐ (customers) | ◐ |
| Visual pipeline (Kanban) | ● | ● (best-in-class) | ● | ● | ○ | ○ | ○ |
| Activities / follow-ups | ● | ● (activity-based selling) | ● | ● | ○ | ○ | ○ |
| Products & price lists | ● | ◐ | ● | ◐ | ● | ● | ● |
| Quotes | ◐ (add-on tier) | ◐ (Smart Docs) | ● | ◐ (add-on) | ◐ (Plus) | ● | ● |
| Sales orders | ○ | ○ | ● (inventory module) | ○ | ○ | ● | ◐ |
| GST invoicing (India) | ○ | ○ | ○ | ○ | ○ | ● | ◐ |
| E-invoice (IRN) / e-way bill | ○ | ○ | ○ | ○ | ○ | ● | ○ |
| Recurring billing / subscriptions | ◐ | ○ | ○ | ○ | ● (with Billing) | ● | ◐ |
| Payment collection & reconciliation | ◐ | ○ | ○ | ○ | ● | ● | ● |
| Customer portal | ◐ | ○ | ◐ | ○ | ● | ● | ◐ |
| Receivables ageing & statements | ○ | ○ | ○ | ○ | ◐ | ● | ● |
| Customer 360 incl. money owed | ◐ | ○ | ◐ | ◐ | ○ | ○ | ○ |

## 3. Strengths and weaknesses

**HubSpot.** Strengths: unified contact/company/deal record, association model between objects, strong timeline, very good onboarding and free tier. Weaknesses: price jumps sharply between Starter and Professional, onboarding fees, billing is a separate paid hub, no Indian GST.

**Pipedrive.** Strengths: the clearest Kanban pipeline in the market, "every deal has a next activity" discipline, fast list views. Weaknesses: shallow account management, no native invoicing, documents behind higher tiers.

**Zoho CRM.** Strengths: breadth, customization (custom modules, blueprints, validation rules), Indian pricing, strong ecosystem. Weaknesses: dense enterprise UI, configuration complexity, CRM and Books are separate apps with sync rather than one record.

**Freshsales.** Strengths: clean UI, built-in phone/email, contact scoring, good mid-market value. Weaknesses: quotes are an add-on, no billing, AI priced per session.

**Salesforce Sales Cloud.** Strengths: depth, territory and forecast models, permission model. Weaknesses: needs an admin, slow to adopt for SMBs, expensive. Useful as a reference for record-level access (own/team/all) and forecasting categories.

**Stripe Invoicing.** Strengths: invoice lifecycle clarity (draft → open → paid/void/uncollectible), hosted invoice page, smart retries, automatic reminders, clean financial UI. Weaknesses: no CRM, no Indian GST invoice format, payment-processor lock-in.

**Zoho Books (India).** Strengths: full GST support (CGST/SGST/IGST by place of supply, HSN/SAC), IRN e-invoicing, e-way bills, Indian gateways, customer portal, statements. Weaknesses: accountant-oriented UI, no sales pipeline, sales context lives elsewhere.

**QuickBooks / FreshBooks.** Strengths: simple invoice builder, receivables views, good for owner-operators. Weaknesses: CRM is minimal; India support is weaker than Zoho.

## 4. Useful UX patterns to adopt (as inspiration, not copies)

1. **Next-activity discipline (Pipedrive).** Every open deal and lead shows its next activity; records without one are flagged.
2. **Associations timeline (HubSpot).** One chronological timeline on a record that aggregates activities from related records.
3. **Document lifecycle clarity (Stripe).** Few, well-defined statuses with explicit transitions; issued documents are immutable and corrected through credit notes or voids.
4. **Hosted document page (Stripe).** A secure link to view, accept and pay a quote or invoice without the customer creating an account.
5. **Place-of-supply-driven tax (Zoho Books).** Tax components derived from supplier state vs place of supply, not chosen manually.
6. **Keyboard-first navigation and command palette (Linear).** Fast search across all records.
7. **Inline list editing and saved views (Pipedrive, HubSpot).**

## 5. Common customer problems (from public reviews and positioning)

- Paying for two or three tools (CRM + billing + payments) and reconciling them by hand.
- Re-typing customer, GSTIN and product data from CRM into the billing tool.
- Sales teams can't see whether a customer has overdue invoices before pitching more.
- Price jumps and onboarding fees at mid tiers.
- Heavy configuration before the tool is usable.
- Dashboards that show counts but not what to do next.

## 6. What VEYRA Sales should adopt

- Kanban pipeline with drag-and-drop and stage history.
- Next-activity enforcement and "deals with no next activity" alerts.
- One timeline per customer across CRM and billing events.
- Stripe-style document state machines for quotes, invoices, credit notes.
- Zoho-Books-grade GST data model (GSTIN, place of supply, HSN/SAC, CGST/SGST/IGST, cess) with rules in configuration.
- Hosted, expiring secure links for quotes and invoices; a portal for repeat customers.
- Saved views and filters on every list.

## 7. What VEYRA Sales should deliberately avoid

- Custom-module builders, blueprint engines and sandbox environments in v1 (Zoho/Salesforce depth that SMBs rarely configure).
- Full double-entry accounting (general ledger, P&L, balance sheet). VEYRA Finance is the future home for that.
- Inventory, warehouse and shipment management.
- Built-in telephony and email marketing (future VEYRA Marketing).
- Opaque AI scoring; v1 uses transparent rule-based scoring.
- Onboarding fees and steep tier cliffs.

## 8. Differentiation

| Differentiator | Workflow it improves |
|---|---|
| **One customer record across CRM and billing** | A rep opening a company sees open deals *and* outstanding/overdue amounts; no second app. |
| **Deal → quote → order → invoice without re-entry** | Customer, GSTIN, billing address, place of supply, products and prices flow forward; the invoice inherits from the quote. |
| **GST-correct by construction** | Tax components derived from place of supply; invoice numbering per financial year; immutable issued invoices with credit/debit notes. |
| **Action center instead of vanity dashboards** | "Follow-ups due today", "deals without next step", "quotes awaiting response", "invoices due this week", "overdue by customer". |
| **Payment ledger, not a status flag** | Payments and allocations are first-class; partial, multi-invoice and unallocated credits are visible. |
| **Simple defaults, optional depth** | Default pipeline, statuses, numbering and tax categories work on day one. |
| **Ecosystem-ready** | Versioned APIs and events so VEYRA Hub, Desk and Finance can integrate later. |

## 9. Proposed feature prioritization

| Priority | Features |
|---|---|
| P0 (launch) | Org/tenant, users, roles, record-level access, audit; leads, companies, contacts, deals, pipelines, activities, notes; products/services, tax categories; quotations with PDF and secure link; invoices with GST, numbering, PDF, email; manual payments, allocations; credit notes; receivables, ageing, statements; dashboard action center. |
| P1 | Sales orders; online payment gateway (adapter + first provider); customer portal; recurring invoices/subscriptions; imports/exports; reminders automation; debit notes; core reports. |
| P2 | E-invoicing (IRN) integration via GSP; e-way bills; custom fields UI; price lists per customer; webhooks for third parties; forecast view. |
| Later | Advanced automation builder, AI suggestions, multi-currency revaluation, Hub SSO. |

## Sources

- [HubSpot Sales Hub pricing](https://www.hubspot.com/pricing/sales?tier=starter)
- [Pipedrive pricing summary (Zeeg)](https://zeeg.me/post/pipedrive-pricing)
- [Zoho CRM pricing guide (Layer3 Labs)](https://www.layer3labs.io/guides/zoho-crm-pricing)
- [Freshsales pricing summary (Markaicode)](https://markaicode.com/pricing/freshsales-pricing/)
- [Stripe Invoicing pricing](https://stripe.com/en-us/invoicing/pricing)
- [Zoho Books India](https://www.zoho.com/in/books/)
