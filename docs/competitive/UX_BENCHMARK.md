# UX benchmark and VEYRA UX improvement backlog

Last updated: 17 December 2026. Sources: `COMPETITOR_SOURCE_REGISTER.md`.

## 1. Method

- **VEYRA current behaviour** comes from the running product: the browser tests (re-run 17 Dec 2026, V02) and the screenshots in the project folder (`veyra-sales/screenshots/`, named below), which were captured from the real app.
- **Competitor references** come from the vendors' own documentation (no hands-on use; see the register). We describe the *pattern* each vendor documents, not their screens. Nothing here copies a competitor's layout, artwork or wording; each proposal is expressed in VEYRA's existing design system (`docs/design-system/README.md`, tokens only, no new component library).
- Wireframes are low-fidelity text sketches. They are references for design work, not final designs.

## 2. What each benchmark teaches

| Benchmark | Documented pattern | Source | Lesson for VEYRA |
|---|---|---|---|
| HubSpot customer record | Record page in three areas: a header with up to five admin-chosen properties, a tabbed main workspace (Overview, Activities, Revenue…) built of cards, and a right sidebar of associated records; admins add, remove and reorder cards | S06 | Keep one record page for the customer, but let the organisation choose which figures sit in the header |
| HubSpot onboarding | Free tier for 2 users; paid onboarding $1,500 (Pro) and $3,500 (Ent) | S01 | Self-serve setup must be good enough that VEYRA never needs an onboarding fee |
| Pipedrive pipeline | Per-stage "rotting" period; idle deals turn red on the board | S11 | Make neglected deals visible on the board without opening them |
| Pipedrive activities | Activities, calendar and pipeline on every plan; meeting scheduler and contacts timeline from Growth | S07 | Each open deal should show its next step |
| Zoho configurable workflows | Blueprints (process stages with required actions), approval processes, validation rules, workflow rules per module, all sized by edition | S16, S18 | Customisation is valued, but VEYRA should offer a narrow, guided version (approval thresholds, required fields per stage) rather than a general process designer |
| Freshsales productivity | Built-in chat, email and phone from Growth; contact scoring, deal insights and sequences from Pro | S12 | A rep's day starts from "what to do next", not from lists |
| Salesforce administration | Profiles as baseline, permission sets and groups layered on top, permissions can be muted inside a group | S26 | VEYRA's plain-language role wizard is already simpler; add "what can this person see?" previews rather than more layers |

## 3. VEYRA today: observed strengths and weaknesses

| Area | Observation | Evidence |
|---|---|---|
| Customer 360 | Strong: header tiles show account status, open pipeline, won, outstanding, overdue and last payment; invoices with status chips and a Statement link sit on the same page as deals and timeline | `screenshots/35-customer-360-billing.png` |
| Customer 360 | Weak: quotations, sales orders, subscriptions, credit notes and portal access are not listed on the page; the tiles are fixed; there is no "next step" | same |
| Deals board | Strong: stage totals with weighted value, owner filter, board/list toggle, move menu as an accessible alternative to drag | `screenshots/10-deals-board.png`, E2E-004 |
| Deals board | Weak: cards show no next activity, no idle warning, no owner, no overdue-invoice signal for the customer | same |
| Navigation | 20+ items in one sidebar across Overview, Customers, Sales, Billing and Administration; administration items are mixed into daily navigation | screenshots 35, 10 |
| Onboarding | Sign-up → organisation → dashboard works (E2E-001), but a new organisation starts empty, with no checklist and no sample data | `screenshots/01–03`, E2E-001 |
| Search | No global search or command palette; the blueprint plans one (⌘K) | `docs/BLUEPRINT.md` line 117; no palette code (V05) |
| Roles | Strong: five-step guided role wizard with plain-language modules and sensitive-change warnings | `screenshots/access/39–43`, E2E-ACC-001 |

## 4. UX improvement backlog

Priority uses the same P0/P1/P2 scale as the roadmap.

### UX-01 Customer 360 as the customer's single page (P0)
- **Current:** header tiles + deals + timeline + invoices + details. Other documents are reached from their own lists.
- **Competitor reference:** HubSpot's configurable header and associated-record sidebar (S06).
- **Proposed:** add a "Documents" card with tabs Quotations · Orders · Invoices · Credit notes · Subscriptions, each with status chips; add portal-access state to Details; let an administrator choose up to six header tiles from a fixed list (no free-form builder).
- **Benefit:** a rep sees the customer's money position before pitching; finance sees the sales context before chasing.
- **Wireframe:**
  ```
  Kaveri Retail                                   [Edit] [New deal ▾]
  [Status] [Open pipeline] [Outstanding] [Overdue] [Last payment] [Next step]
  ┌ Deals ───────────────┐  ┌ Details / Contacts / Portal ┐
  ├ Documents  Quotes|Orders|Invoices|Credit notes|Subs ─┤
  ├ Timeline (activities + document events) ┘
  ```
- **Acceptance criteria:** every document type linked to the company appears within its tab with number, date, total and status; tiles respect the viewer's permissions (a viewer without billing access sees no money tiles, as today's dashboard does); page loads in under 1 s for a customer with 500 documents on the performance dataset; a role change updates visible tiles on the next request.

### UX-02 Guided setup checklist and sample data (P0)
- **Current:** empty organisation after sign-up (screenshots 01–03).
- **Competitor reference:** HubSpot charges for onboarding on Pro/Ent (S01); Pipedrive lists "personalized onboarding" on all plans (S07).
- **Proposed:** a dismissible checklist on the dashboard: business and tax details → invoice branding → first product → import customers → invite team → connect a payment gateway → send a test quotation to yourself. Optional "load sample data" that is clearly labelled and removable in one action.
- **Benefit:** time to first issued invoice falls; no paid onboarding needed.
- **Acceptance criteria:** each item completes automatically when the underlying action happens; sample records are tagged and removed together without touching real records; removal is audited; checklist hidden for roles without `org:manage`.

### UX-03 Next step and idle warning on deal cards (P1)
- **Current:** cards show name, company, value, close date and a stage selector (screenshot 10).
- **Competitor reference:** Pipedrive rotting by stage (S11).
- **Proposed:** each card shows the next activity ("Call · Tue") or a "No next step" chip; a per-stage idle threshold (days, set in Pipelines settings, default from the existing 14-day "deals going quiet" rule) shows an amber edge when exceeded; a small badge when the customer has overdue invoices.
- **Benefit:** neglected and risky deals are visible without opening them.
- **Acceptance criteria:** thresholds are per stage and audited; colour is never the only signal (chip text + accessible label); the overdue badge appears only for viewers with billing read access; the board still renders 50 cards per stage within current performance budgets.

### UX-04 Global search and command palette (P1)
- **Current:** none.
- **Proposed:** ⌘K / Ctrl+K opens search across leads, companies, contacts, deals, quotations, orders, invoices (by number, name, GSTIN, email) and actions ("New invoice", "Record payment").
- **Benefit:** fewer navigation clicks; finance finds an invoice by number instantly.
- **Acceptance criteria:** results respect own/team/all scope; tenant isolation test; p95 under 300 ms on the performance dataset; fully keyboard-operable with screen-reader labels.

### UX-05 Simplified navigation by role (P1)
- **Current:** one long sidebar mixing daily work and administration.
- **Competitor reference:** general pattern across all five; no single source.
- **Proposed:** move Organization, Pipelines, GST registrations, Tax categories, Users, Teams, Roles, Audit log under one "Settings" entry; group daily items into Sell (Leads, Deals, Quotations, Orders) and Get paid (Invoices, Payments, Credit notes, Receivables, Subscriptions); hide groups a role cannot open (already enforced by permissions).
- **Benefit:** a rep sees about 8 items instead of 20+.
- **Acceptance criteria:** no route removed; every existing deep link still works; E2E navigation helpers updated; sidebar count for the Sales Rep template ≤ 9.

### UX-06 Internal approval inside the quotation (P0, with roadmap item R-03)
- **Current:** no approval.
- **Competitor reference:** HubSpot standard and advanced approvals (S03, S05); Zoho approval processes (S16, S18).
- **Proposed:** when a quotation's discount or margin crosses the organisation's threshold, "Send" becomes "Request approval"; approver sees the deal, the discount and margin, and approves or returns with a comment, from the notification or the quotation page.
- **Acceptance criteria:** a quotation needing approval cannot be sent or shared by link, by API or from the portal; approval is tied to the exact version (a later edit resets it); every decision audited; approver cannot approve their own quotation.

### UX-07 "Today" view for reps (P1)
- **Current:** dashboard action center exists (E2E-DSH-001), activities page lists activities.
- **Competitor reference:** Freshsales' productivity focus (S12); Pipedrive activities (S07).
- **Proposed:** default landing for the Sales Rep template: due and overdue activities, deals with no next step, quotations expiring, customers with overdue invoices among my deals.
- **Acceptance criteria:** built only from existing data and rules; each item has one primary action; empty state explains how items appear.

### UX-08 Import wizard (P0, with roadmap item R-04)
- **Current:** CSV import for leads only.
- **Proposed:** one wizard for companies, contacts, products, opening invoices and opening balances: upload → map columns (saved mappings) → dry run with row-level errors → import → downloadable result file. Reuses the bulk-invitation preview pattern already in the product (`screenshots/access/44–46`).
- **Acceptance criteria:** dry run writes nothing; duplicates detected with the same rules as manual entry; GSTIN and tax IDs validated by country pack; opening balances post to the ledger as clearly marked opening entries and appear on statements; import is audited and reversible for 24 hours.

### UX-09 Role preview ("view as") (P2)
- **Competitor reference:** Salesforce's layered model (S26) shows why admins need to check effective access.
- **Proposed:** in Roles, "Preview as this role" shows the sidebar and a sample record as that role would see them, read-only.
- **Acceptance criteria:** preview never grants write access; audited; respects escalation guard.

## 5. Design-system rules for all items

- Tokens only (`apps/web/src/styles/tokens.css`); new components go into `components/ui` and are documented.
- One primary action per screen region; money always right-aligned, tabular figures, currency per document.
- Status chips use text plus colour; never colour alone.
- Every new screen gets a browser test and an empty, loading and error state.
