# Feature comparison matrix

Last updated: 17 December 2026. Sources: `COMPETITOR_SOURCE_REGISTER.md`.

## Legend

**Competitor classification** (with plan and source ID):
- **N** native in the named plan · **A** separate paid add-on or second product · **I** through an integration (marketplace or first-party connector) · **NS** not stated in the official sources read (this is *not* a claim that the feature is missing).

**VEYRA status** (from the repository, V01; "Verified" only where automated tests exist **and** were re-run and passed on 17 Dec 2026, V02):
Not Started · Planned · In Progress · Implemented · Testing · Verified · Blocked.
"Testing" is used where tests pass only against a local stand-in for an external service (payment gateways). No status relies on a screen alone.

**Priority:** P0 required for a commercially credible customer-to-cash product · P1 required to compete with established CRMs · P2 advanced differentiation, AI and ecosystem. "—" means no action recommended.

## 1. CRM

| Capability | HubSpot | Zoho | Pipedrive | Freshsales | Salesforce | VEYRA status | VEYRA evidence | Gap | Recommended action | Priority |
|---|---|---|---|---|---|---|---|---|---|---|
| Leads | N, all tiers; lead scoring Pro 5 / Ent 10 (S01) | N, all editions (S17) | N; 2,500 leads+deals/user on Lite (S09) | N; contact scoring Pro+ (S12) | N, Starter+ (S23) | Verified | `crm.test.ts`, E2E-003; fixed status set; no scoring | No scoring, statuses not configurable | Configurable statuses with the custom-fields work; scoring later | P1 (statuses), P2 (scoring) |
| Companies / accounts | N (S06) | N | N | N | N | Verified | company-service, duplicate checks, tax IDs per country | — | — | — |
| Contacts | N | N | N | N | N | Verified | contact-service, unique email | — | — | — |
| Deals, multiple pipelines | N; 15 / 100 / 350 pipelines by tier (S01) | N; 5 / 10 / 20 / 50 by edition (S16) | N, all plans (S08) | N (S12) | N | Verified | pipeline-service, `POST /pipelines`, E2E-004 | No idle-deal warning on the board; multi-currency totals per currency only | Per-stage idle threshold on the board (see UX-03) | P1 |
| Activities and reminders | N | N | N; rotting by stage (S11) | N; custom sales activities Pro+ (S12) | N | Verified | activity-service; "Follow-up reminders" rule (E2E-AUT-001) | No email/calendar sync | Calendar (iCal/Google/Microsoft) and email logging | P1 |
| Lead assignment | N; workflows (S01) | N; workflows, territories Ent (S17) | N; "Lead generation and routing" Premium+ (S07) | N; territory management Pro+ (S12) | N; "lead routing" Starter+ (S23) | Implemented (manual) / Not Started (rules) | Assign action ACC-SCOPE-002; notification rule; no assignment-rule code (V05) | No round-robin or rule-based routing | Round-robin and rule-based assignment | P1 |
| Customer 360 | N; configurable record page (S06) | N; Books summary in CRM via integration (S20) | N | N; QuickBooks invoices on contact, one-way (S14) | N | Verified | company overview incl. receivables (Phase 4 tests, E2E-006) | — (VEYRA's financial context is native) | Make it the default customer view (UX-01) | P0 (UX) |
| Custom fields | N | N; validation rules Pro+ (S16) | N; 500 on Ultimate (S09) | N, Growth+ (S12) | N | Not Started | No `custom_field` code (V05); "custom fields deferred" (V03) | Every competitor has them | Typed custom fields on lead, company, contact, deal, product, with reports and CSV | **P0** |
| Custom modules / objects | NS | N; 10–500 by edition (S16) | NS | N, Enterprise (S12) | N (S26 model) | Not Started | — | Large | Not recommended now | P2 |
| Import | N | N | N | N | N | Verified (leads only) | `/leads/import`; 45× faster import (V03) | No import for companies, contacts, products, open invoices, opening balances | Import wizard for those five, with dry run | **P0** |
| Export | N | N; Free limited to 10 exports (S17) | N | N | N | Verified | export-service, formula-injection guard, 50,000-row cap | — | — | — |
| Email and calendar sync | N | N, Standard+ (S17) | N, Growth+ (S07) | N, Growth+ (S12) | N; "AI email/event/contact sync" Starter (S23) | Not Started | V05 | Large | Two-way email logging and calendar sync | P1 |
| Sequences / cadences | N, Pro+ (S01) | NS | N, Growth+ (S07) | N, Pro+ (S12) | NS | Not Started | — | — | Not before P1 items | P2 |
| Built-in phone | N, minutes by tier (S01) | N, Standard+ (S17) | NS | N, Growth+ (S12) | NS | Not Started | — | — | Integrate rather than build | P2 |
| Mobile app | NS | N, all editions (S17) | NS | NS | NS | Not Started | Single-column fallback only (V03) | Field sales need it | Responsive web first, then PWA | P1 |

## 2. Sales

| Capability | HubSpot | Zoho | Pipedrive | Freshsales | Salesforce | VEYRA status | VEYRA evidence | Gap | Recommended action | Priority |
|---|---|---|---|---|---|---|---|---|---|---|
| Products and services | N; 100 on Free, 15M on Revenue Hub Pro (S03, S05) | N, inventory Pro+ (S17) | N, all plans (S08) | A, CPQ add-on (S13) | N (S25) | Verified | product-service, categories, cost-price permission | — | — | — |
| Price lists, customer pricing | N; tiered pricing on new quotes (S05) | N; CPQ price rules Pro+ (S16) | NS | NS | N; price books (S25) | Verified | price-list-service; one price per product per list | No quantity breaks or tiers | Quantity breaks on price lists | P1 |
| Quotations | A; Revenue Hub Pro/Ent seat required (S05) | N, CRM Pro+ or via Books (S17, S20) | A below Premium (Smart Docs) (S08) | A, $19/user (S12) | N; Pro Suite "sales quoting" (S23) | Verified | quotation-service, 7 tests, E2E-005 | — | Keep in every paid plan (pricing decision) | — |
| Internal quote approval | A; standard approvers Pro, advanced (10 approvers, 5 steps) Ent (S03) | N; approval processes all paid editions (S16, S18) | NS | NS | NS | Not Started | No approval code (V05); "no multi-step approval workflow" (V03) | Required for discount control | Approval when discount or margin crosses a threshold; single step first | **P0** |
| Customer acceptance | N; e-signature 25/50 per user/month (S03) | NS | N; e-signatures Premium+ (S07) | NS | NS | Verified (typed-name acceptance) | `accept(accepted_by_name)`; public link; portal accept (E2E-PRT-001) | No e-signature | Record IP, time and document hash on acceptance now; e-signature provider later | P1 |
| Sales orders | NS | N, CRM Pro+ and Books (S17, S19) | NS | NS | NS (Orders not verified) | Verified | sales-order-service, E2E-005 | — | — | — |
| Document generation and versioning | N; templates (S05) | N | N (Smart Docs) | N (CPQ templates) (S13) | N; PDF templates (S25) | Verified | quotation versions, PDFs for quote, invoice, credit note, statement; logo and colour in billing settings | One layout per document type | 2–3 more layouts and per-document terms | P1 |
| Quote → deal sync | N | N | N | N | N; quote sync to opportunity (S25) | Verified | deal products → quotation → order on one record | — | — | — |

## 3. Billing

| Capability | HubSpot | Zoho | Pipedrive | Freshsales | Salesforce | VEYRA status | VEYRA evidence | Gap | Recommended action | Priority |
|---|---|---|---|---|---|---|---|---|---|---|
| One-time invoicing | N; Revenue Hub, all plans (S03, S04) | A; Zoho Books (S19) | I; third-party app (S10) | I; QuickBooks one-way (S14) | A; Revenue Cloud Billing (S24) | Verified | invoice-service, E2E-006, GLB tests | — | — | — |
| Recurring billing / subscriptions | N; subscriptions on Revenue Hub (S04) | A; Zoho Billing Premium (S22) | I | I | A (S24) | Verified (schedules, plans, trials, proration) / Not Started (automatic card or mandate charging) | `subscriptions.test.ts` (15), E2E-SUB-001; ADR-0008 §13 | No auto-charge | Card-on-file (Stripe) and UPI Autopay / e-mandate (Razorpay) | P1 |
| Invoice lifecycle (draft, issue, overdue, void, replace) | N | A (Books) | I | I | A | Verified | immutability enforced in DB; void + replacement | — | — | — |
| Tax calculation | N; automated sales tax Pro+ (S02) | A; Books GST (S19) | I | I | A; external tax engines (S24) | Verified (calculations) / **Blocked** (compliance review) | 47 money tests incl. FIN-010; GST/VAT/US tests | Rules marked [Verify] need a chartered accountant (V04) | Commission CA review before the first paying customer | **P0** |
| GST e-invoice (IRN) and e-way bill | NS | N; Books, Standard+ (S21) | NS | NS | NS | Not Started | Out of MVP scope (V03) | Mandatory for Indian sellers above the turnover threshold | Integrate with a GSP for IRN; e-way bill after | **P0** for India launch |
| Discounts | N; CPQ guardrails (S02) | N | NS | NS | NS | Verified | line and document discounts in quotation and invoice | No discount guardrail | Comes with quote approval | P0 (with approval) |
| Credit notes | NS | N (Books) | I | I | NS | Verified | credit-note-service, 2 + 4 tests | One invoice per credit note; s.34 time limit not enforced (V03) | Enforce time limit after CA review | P1 |
| Debit notes | NS | NS | I | I | NS | Not Started | No `debit_note` code (V05) | Needed under GST for upward revisions | Add debit notes | P1 |
| Payment recording and allocation | N | A (Books) | I | I | A (S24) | Verified | payment-service: allocation, credit, refunds, reversal, idempotency | — | — | — |
| Receivables, ageing, statements | NS | A (Books) | I | I | A; collections (S24) | Verified | receivables-service, statement PDF, E2E-006 | — | — | — |
| Payment gateways | N; HubSpot payments US/UK/CA, Stripe elsewhere; 0.5% platform fee after year 1 (S02, S03) | A (Books) | I | I | A (S24) | **Testing** (Stripe and Razorpay against local stand-ins only) | 14 ONL + 8 RZP tests, E2E-PAY-001/002 | Not run in Stripe or Razorpay test mode | Run the gateway checklists in real test mode | **P0** |
| Bank reconciliation | NS | N; Books, Free+ (S19) | I | I | NS | Not Started | Gateway reconciliation only | Accounting-tool territory | Integrate with accounting tools (Tally/Zoho Books/QuickBooks/Xero export) rather than build | P1 |
| Dunning / payment reminders | N; Revenue agent (beta) (S02) | A; Billing Premium (S22) | I | I | A; collections (S24) | Verified | reminder-service, overdue rule, failed-payment follow-up | — | — | — |

## 4. Platform

| Capability | HubSpot | Zoho | Pipedrive | Freshsales | Salesforce | VEYRA status | VEYRA evidence | Gap | Recommended action | Priority |
|---|---|---|---|---|---|---|---|---|---|---|
| Organisation management, multi-org identity | N | N | N | N | N | Verified | ACC-INV-004, org settings tests | Multiple legal entities / GSTINs per org out of MVP | Multiple GSTINs per organisation | P1 |
| Invitations and onboarding | N; onboarding fee Pro $1,500, Ent $3,500 (S01) | N | N; "Personalized onboarding" all plans (S07) | N | N | Verified (in app) / **Blocked** (real email: needs SES domain) | ACC-INV-001…006, E2E-ACC-001 | No sample data, no guided setup checklist | Setup checklist and sample data (UX-02) | **P0** |
| Custom roles and permissions | N; field-level permissions NS on pages read | N; custom roles Books Pro (S19) | N; 15 permission sets Premium, 25 Ultimate (S09) | N; custom roles; field permissions Enterprise (S12, S15) | N; profiles + permission sets + groups (S26) | Verified | ACC-ROLE, ACC-CAT, ACC-SEC tests | No field-level permissions | Field-level hide for cost, margin, bank details | P1 |
| Team and record-level access | N | N | N; visibility groups Premium+ (S08) | N; owned / territory / all (S15) | N; role hierarchy and sharing (S26) | Verified | own / team / all per module (ACC-SCOPE) | "Own" means assigned; no created-by level (V03) | Keep; add sharing exceptions later | P2 |
| Audit logs | NS | NS | N; "security rules and alerts" Ultimate (S07) | N, Enterprise only (S12) | N, Advanced (S23, security) | Verified | append-only audit log enforced in DB; ACC-SEC-003 | — (VEYRA includes it in every plan: candidate differentiator) | Audit viewer with filters and export | P1 |
| MFA / SSO | NS | NS | NS | NS | NS | Not Started | V04 recommends MFA for owners and admins | Required by buyers handling money | MFA (TOTP) for owners/admins, then everyone | **P0** |
| Notifications | N | N | N | N | N | Verified (in-app + email copy) | automation tests, E2E-AUT-001 | No push / per-person mute | Per-person settings | P2 |
| Public API | N | N; 5,000 calls/day on Free (S17) | N; API tokens 150,000 Premium (S09) | N | NS (not verified) | Implemented (internal REST + OpenAPI) / Not Started (third-party access) | OpenAPI covers every route, but auth is a session cookie + CSRF only (V05) | No API keys or OAuth for integrators | Scoped API keys, rate limits | P1 |
| Outbound webhooks | NS | NS | NS | NS | NS | Not Started | Inbound gateway webhooks only; outbox exists (ADR-0005) | Integrations need it | Signed webhooks from the existing outbox | P1 |
| Customer portal | NS (not on pages read) | N; Books portal Free+ (S19); CRM custom portals Pro+ (S17) | NS | NS | NS | Verified | portal.test.ts (9), E2E-PRT-001 | — | Promote it in packaging | — |
| Reporting and analytics | N; custom reports 100 Pro, 500 Ent (S01) | N; unlimited reports Pro+ (S17) | N; 50 reports Growth (S09) | N | N | Verified (12 fixed reports, dashboard) | reports.test.ts, E2E-RPT-001 | No charts, no custom report builder, no scheduled reports | Charts on the dashboard; saved filters; scheduled email | P1 |
| Workflow automation | N; 50 workflows Starter (restricted), 300 Pro, 1,000 Ent (S01) | N; 30–150 workflow rules/module (S16) | N, Growth+ (S08) | N; basic workflows Growth (S12) | N; Pro Suite 5 flows (S23) | Verified (9 built-in rules with settings) / Not Started (builder) | automation tests, ADR-0012 | No custom rules | Rule builder limited to trigger → condition → action on VEYRA's own events | P1 |
| Forecasting | N, Pro+ (S01) | N, Standard+ (S17) | N, Growth+ (S07) | N, Enterprise (S12) | N, Pro (S23) | Not Started | V05 | All five have it | Weighted pipeline + commit categories | P1 |
| AI assistance | N; credits-based agents (S01) | N; Zia limits by edition (S16) | N; AI report creation all plans (S07) | A; Freddy AI Agent $49/100 sessions (S12) | N/A; Agentforce Core+ (S23) | Not Started | — | All five market it | Narrow, verifiable assists first (see strategy D9) | P2 |
| Sandbox | NS | N, Enterprise (S17) | N, Ultimate (S07) | N, Enterprise (S12) | N, (not verified) | Not Started | — | — | Not needed before scale | P2 |
| Production service (hosting, backups, monitoring) | N | N | N | N | N | **Blocked** | Not deployed to AWS; no monitoring (V04) | Total until done | Staging and production per PRODUCTION_CHECKLIST | **P0** |

## 5. What the matrix does not say

- It does not rank VEYRA above a competitor anywhere on the strength of a plan or roadmap item.
- "NS" cells are open research, not gaps in competitors.
- Competitor plan restrictions change frequently; re-verify against the register before using a cell in sales material.
