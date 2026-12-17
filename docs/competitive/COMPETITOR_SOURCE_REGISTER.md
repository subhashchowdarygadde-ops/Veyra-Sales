# Competitor source register

Last updated: 17 December 2026.
Owner: product. Every competitor claim in `docs/competitive/` cites an ID from this register.

## How the evidence was gathered

- Sources are official vendor pages only: pricing pages, plan comparison pages, product pages and the vendor's own help centre or knowledge base. Third-party review and pricing-summary sites were found in search results but are **not** cited as evidence.
- Pages were read on 17 Dec 2026 through an automated fetcher. Some pages were served from the fetcher's cache; where the cache gave a retrieval date it is recorded in the "Retrieved" column. Re-check prices before any pricing decision: they change often and some pages vary by country and by signed-in state.
- **No competitor product was signed into or used hands-on.** Creating trial accounts on five vendors' sites needs the product owner's approval (account creation and acceptance of their terms). So every UX and workflow statement about a competitor is drawn from its documentation, not from inspection, and screen counts for competitors are marked "not measured".
- Where a page did not state something (for example a plan limit), the documents say "not stated" rather than guess. A feature that is not on a marketing page is not recorded as missing.
- Prices are quoted in the currency the page showed. Several pricing pages show two prices per tier without saying which is the monthly and which the annual price; this is noted where it happens.

## VEYRA Sales evidence

| ID | Source | What it shows | Date |
|---|---|---|---|
| V01 | Repository `subhashchowdarygadde-ops/veyra-sales`, commit `4453e64` (branch `claude/project-thread-vzwhyf`) | Source code, migrations, tests, ADRs | 17 Dec 2026 |
| V02 | Independent re-run of every test suite in this session on that commit: money 47/47, country packs 15/15, contracts 4/4, database 52/52, API 174/174, browser end-to-end 18/18 (PostgreSQL 16, Chromium) | **310 of 310 tests passed.** This is the basis for every "Verified" status | 17 Dec 2026 |
| V03 | `DEVELOPMENT_PROGRESS.md`, `docs/testing/TEST_REPORT.md` | Feature-by-feature status and known limitations, written by the team | 17 Dec 2026 |
| V04 | `docs/deployment/RELEASE_READINESS.md` | Verdict "not ready for production"; open items (AWS, SES, monitoring, tax review, pen test) | 16 Dec 2026 |
| V05 | Code searches recorded in `MARKET_GAP_ANALYSIS.md` §1 (no `custom_field`, `debit_note`, approval, assignment-rule, MFA, forecast or outbound-webhook code; API auth is a session cookie only) | Absence of specific capabilities | 17 Dec 2026 |
| V06 | `docs/product/competitor-analysis.md` (Phase 0) | Earlier desk research. Superseded where this register disagrees (see "Corrections") | 14 Dec 2026 |

## Competitor sources

| ID | Vendor | URL | Type | Retrieved | Used for |
|---|---|---|---|---|---|
| S01 | HubSpot | https://www.hubspot.com/pricing/sales/compare | Pricing comparison | 16 Dec 2026 (cache) | Sales Hub tiers, seat prices, onboarding fees, workflow and pipeline limits, forecasting, credits |
| S02 | HubSpot | https://www.hubspot.com/products/commerce | Product page | 15 Dec 2026 (cache) | Revenue Hub (formerly Commerce Hub) scope: quotes, CPQ, contracts, subscriptions, invoices, payments; HubSpot payments countries |
| S03 | HubSpot | https://www.hubspot.com/pricing/revenue | Pricing page | 17 Dec 2026 (cache) | Revenue Hub tier prices, approvers, e-signature limits, payment fees |
| S04 | HubSpot | https://knowledge.hubspot.com/get-started/collect-payments-with-commerce-tools | Knowledge base | 17 Dec 2026 (cache) | Quotes need Revenue Hub Pro/Ent; invoices, payment links, subscriptions, contracts (beta) |
| S05 | HubSpot | https://knowledge.hubspot.com/quotes/compare-legacy-quotes-and-quotes | Knowledge base | 14 Dec 2026 (cache) | Quote approvals, seat requirement, legacy quotes closed to new users, tiered pricing |
| S06 | HubSpot | https://knowledge.hubspot.com/records/understand-the-default-record-layout | Knowledge base | 17 Dec 2026 (cache) | Record page structure (header, main workspace tabs, right sidebar), customisation |
| S07 | Pipedrive | https://www.pipedrive.com/en/pricing | Pricing page | 17 Dec 2026 (cache, date not given) | Plan prices (annual), features by plan |
| S08 | Pipedrive | https://support.pipedrive.com/en/article/what-features-do-the-pipedrive-plans-have | Knowledge base | 27 Oct 2026 (cache) | Products catalogue on all plans; automations from Growth; permission sets Premium+; Smart Docs, Projects, LeadBooster add-ons below Premium |
| S09 | Pipedrive | https://support.pipedrive.com/article/new-pipedrive-plans | Knowledge base | 17 Dec 2026 | Per-plan limits (leads + deals per user, automations, permission sets, visibility groups, custom fields) |
| S10 | Pipedrive | https://support.pipedrive.com/en/article/invoicing-feature-in-pipedrive | Knowledge base | 17 Dec 2026 | Invoices are created in a third-party invoicing app from the deal |
| S11 | Pipedrive | https://support.pipedrive.com/en/article/the-rotting-feature | Knowledge base | 17 Dec 2026 | Per-stage "rotting" of idle deals shown red on the board |
| S12 | Freshworks | https://www.freshworks.com/crm/pricing?industry=general | Pricing page | 17 Dec 2026 | Freshsales Growth/Pro/Enterprise prices, inclusions, add-ons (Branded documents, Freddy AI Agent) |
| S13 | Freshworks | https://crmsupport.freshworks.com/support/solutions/articles/50000003241-what-is-cpq-add-on-how-does-the-add-on-work- | Knowledge base | 4 Dec 2026 (cache) | CPQ add-on: quotes and documents, licences per role, one free licence |
| S14 | Freshworks | https://support.freshsales.io/support/solutions/articles/231380-quickbooks-integration | Knowledge base | 17 Dec 2026 | QuickBooks integration is one-way; invoices shown on lead/contact |
| S15 | Freshworks | https://crmsupport.freshworks.com/support/solutions/articles/50000002412-how-to-configure-roles-and-manage-user-permissions- | Knowledge base | 11 Dec 2026 (cache) | Roles, custom roles, record scopes (all, territory, owned) |
| S16 | Zoho | https://www.zoho.com/crm/comparison.html | Edition comparison (INR) | 17 Dec 2026 (cache) | Zoho CRM prices in INR and limits: workflows, blueprints, approvals, pipelines, storage, CPQ, Zia |
| S17 | Zoho | https://www.zoho.com/crm/pricing.html | Pricing page | 17 Dec 2026 (cache) | Features by edition: inventory (quotes, SO, invoices) from Professional, approval process, sandbox, portals |
| S18 | Zoho | https://help.zoho.com/portal/en/community/topic/approval-processes-now-in-standard-and-professional | Official community announcement | 17 Dec 2026 | Approval processes opened to Standard and Professional (undated page) |
| S19 | Zoho | https://www.zoho.com/in/books/pricing/ | Pricing page (India) | 17 Dec 2026 (cache) | Zoho Books plans, prices per organisation, users, invoice limits, features |
| S20 | Zoho | https://www.zoho.com/in/books/help/integrations/crm-books-integration.html | Help documentation | 28 Nov 2026 (cache) | How Zoho CRM and Zoho Books sync; "two separate sets of transactions" |
| S21 | Zoho | https://www.zoho.com/in/books/e-invoicing | Product page (India) | 25 Nov 2026 (cache) | Zoho Books uploads to the IRP as a GSP; e-invoicing from Standard; e-way bills |
| S22 | Zoho | https://www.zoho.com/in/billing/pricing/ | Pricing page (India) | 17 Dec 2026 (cache) | Zoho Billing plans; subscriptions and dunning on Premium |
| S23 | Salesforce | https://www.salesforce.com/sales/pricing/ | Pricing page | 17 Dec 2026 | Sales Cloud editions and prices (Starter, Pro, Core, Advanced, Max), Flow limit on Pro Suite |
| S24 | Salesforce | https://www.salesforce.com/sales/revenue-cloud-billing/ | Product page | 17 Dec 2026 | Revenue Cloud Billing scope; pricing on request |
| S25 | Salesforce | https://trailhead.salesforce.com/sales_admin/sales_admin_products_quotes_contracts/sales_admin_products_quotes_contracts_unit_2 | Official training | 17 Dec 2026 | Standard Quotes: created from opportunities, quote sync, PDF templates, contracts |
| S26 | Salesforce | https://admin.salesforce.com/blog/2026/the-salesforce-admins-guide-to-profiles-and-permissions | Official admin blog | 17 Dec 2026 | Profiles, permission sets, permission set groups, muting; permission-set-led model |

## Corrections to the Phase 0 competitor analysis (V06)

| Phase 0 statement | Current official source | Correction |
|---|---|---|
| Pipedrive Premium €49/seat/month | S07 shows US$59/seat/month billed annually (Lite 14, Growth 39, Premium 59, Ultimate 79) | Use S07. Currency and price differ; Phase 0 likely used a regional or older page |
| HubSpot billing in "Revenue Hub add-on ($57–98/seat/mo)" | S03 shows Professional "starts at $85/mo/seat" with $95 struck through, a $57 promotional price when bought with Sales Hub, and Enterprise $140 | Use S03 and note that $57 is a time-limited promotion for new customers |
| Freshsales "Branded quotes $19/user add-on" | S12 calls it "Branded documents $19/user/month"; S13 describes a CPQ add-on with one free licence | Consistent; naming updated |

## Statements we could not verify (do not use without a new source)

- Pipedrive add-on prices (LeadBooster, Smart Docs, Projects, Campaigns, Web Visitors): not stated on S07, S08 or S09.
- Exact Zoho CRM inventory-module limits (quotes, sales orders, invoices) per edition: the S16 page was cut before those rows.
- Which Salesforce editions include standard Quotes, Orders, approvals and API access: the S23 table did not extract cleanly. S23 says Pro Suite adds "sales quoting and forecasting". Everything else about Salesforce editions is marked "not verified".
- HubSpot customer portal scope and tier: not on any page read.
- Freshsales native invoicing: no official page read describes native invoicing; S14 shows invoices come from QuickBooks one-way. Recorded as "via integration", not as "missing".
