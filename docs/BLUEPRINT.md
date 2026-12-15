# VEYRA Sales: Phase 0 Project Blueprint

*CRM, Sales and Billing Platform. Part of the VEYRA ecosystem.*

Status: Draft for product-owner review, 14 Dec 2026.
Legend: **[Confirmed]** stated in the brief; **[Assumption]** sensible default, change if wrong; **[Open]** needs a product-owner decision (see §16).

> **Amendment, 15 Dec 2026: Global-first.** The product owner changed the target market from India-first to global (India, UAE and GCC, UK, Europe, US, Southeast Asia; domestic and cross-border). Where this blueprint assumes INR, GST, GSTIN, Indian states, an April financial year or Indian formats, read it as "the India country pack". The binding decisions are in `docs/decisions/ADR-0006-global-first.md`. Hosting (AWS Mumbai) and the VEYRA Desk and Hub boundaries are unchanged.

Companion documents:
- `docs/product/competitor-analysis.md`
- `docs/finance/calculation-rules-and-gst.md`
- `docs/integration-contracts/*` (ecosystem contracts)
- `docs/decisions/*` (ADRs)

---

## 1. Competitor research summary

Full analysis: `docs/product/competitor-analysis.md`. Key finding: CRMs (HubSpot, Pipedrive, Zoho CRM, Freshsales) either lack billing or sell it as a separate product; billing tools (Stripe Invoicing, Zoho Books, QuickBooks, FreshBooks) lack a sales pipeline. Indian SMBs therefore run two tools and re-key data between them, and sales reps cannot see receivables. Zoho Books sets the GST bar (place-of-supply tax, HSN/SAC, IRN e-invoice); Pipedrive sets the pipeline UX bar; Stripe sets the document-lifecycle and hosted-invoice bar.

## 2. Positioning

**VEYRA Sales: one customer, one connected sales journey, one reliable view of revenue.**
For startup and mid-size B2B companies in India, the UAE and GCC, the UK, Europe, the US and Southeast Asia that today stitch a CRM to a billing tool, VEYRA Sales is the customer-to-cash platform where a deal becomes a tax-correct invoice in the customer's currency and a reconciled payment without re-typing, and where every rep sees what the customer owes before they sell more.

## 3. Feature scope

| Area | v1 launch (P0) | P1 | P2 / later | Out of scope |
|---|---|---|---|---|
| Platform | Orgs, users, invitations, roles, permissions, teams, record-level access, audit log, org settings, GST registrations | SSO adapter for VEYRA Hub | Custom roles UI polish | Hub itself |
| CRM | Leads, contacts, companies, conversion with dedupe, notes, tags, search/filter, saved views | Import/export CSV, rule-based lead scoring, custom fields | Merge records | Email/telephony |
| Sales | Pipelines, stages, deals, Kanban + list, stage history, lost reasons, activities, Customer 360 | Forecast view | — | — |
| Catalogue | Products/services, HSN/SAC, units, tax categories | Price lists, customer-specific prices | — | Inventory |
| Quotations | Builder, versions, PDF, email, secure link accept/reject | — | E-signature | — |
| Sales orders | — | Create from quote, status, invoice from order | — | Fulfilment/shipping |
| Invoicing | GST invoices, FY numbering, PDF, email, immutability, void, credit notes | Debit notes, recurring invoices, reminders | E-invoice IRN via GSP, e-way bill | General ledger |
| Payments | Manual payments, allocations, unallocated credits, reversals | Gateway adapter + first provider, webhooks, refunds | More providers | Card storage |
| Subscriptions | — | Plans, schedules, pause/resume/cancel, renewals | Proration, dunning retries | — |
| Receivables | Balances, ageing, statements (PDF/CSV) | — | — | — |
| Portal | Secure links for quote/invoice | Customer portal login (magic link) | — | — |
| Analytics | Action-center dashboard, core metrics | Sales and billing reports, exports | Scheduled reports | BI builder |
| Integration | Versioned REST API, OpenAPI, outbox events | Webhooks out | Hub events, SSO | — |

## 4. Module breakdown

Backend modules (modular monolith; each owns its tables and exposes an application-service interface; no cross-module table access):

| # | Module | Owns | Depends on |
|---|---|---|---|
| 1 | `identity` | users (identity refs), sessions, auth adapter | — |
| 2 | `organization` | organizations, members, teams, roles, permissions, settings, GST registrations | identity |
| 3 | `audit` | audit_logs | — (everyone writes) |
| 4 | `crm` | leads, contacts, companies, addresses, notes, tags, custom fields | organization |
| 5 | `pipeline` | pipelines, stages, deals, deal_stage_history, lost reasons | crm |
| 6 | `activities` | activities (polymorphic link to lead/contact/company/deal) | crm, pipeline |
| 7 | `catalogue` | products, categories, units, tax categories/components, price lists | organization |
| 8 | `pricing` (domain lib) | line/document calculation engine, GST component resolution | catalogue (read) |
| 9 | `quotations` | quotations, versions, items | crm, pipeline, catalogue, pricing |
| 10 | `orders` | sales orders, items | quotations |
| 11 | `invoicing` | invoices, items, sequences, debit notes | crm, pricing, orders |
| 12 | `payments` | payments, allocations, refunds, gateway events, customer credits | invoicing |
| 13 | `credits` | credit notes, items, applications | invoicing, pricing |
| 14 | `subscriptions` | plans, subscriptions, billing schedules | invoicing, catalogue |
| 15 | `receivables` | read models: balances, ageing, statements | invoicing, payments, credits |
| 16 | `portal` | portal access tokens, portal sessions | quotations, invoicing, payments |
| 17 | `reporting` | read-only queries / materialized views | all (read) |
| 18 | `notifications` | notifications, reminders, email outbox | all |
| 19 | `integrations` | outbox_events, webhook subscriptions, deliveries, API keys | all (events) |

Each module folder: `domain/ application/ infrastructure/ presentation/ dto/ validators/ events/ tests/ README.md`.

## 5. Core user journeys

```mermaid
flowchart LR
  L[Lead created] --> Q{Qualified?}
  Q -- no --> U[Unqualified / Lost]
  Q -- yes --> C[Convert: match or create Company + Contact, create Deal]
  C --> D[Deal moves through stages\nnext activity always set]
  D --> QT[Quotation from deal\nlines from products]
  QT --> S[Send: PDF + secure link]
  S --> A{Customer response}
  A -- reject/expire --> RV[Revise: new version] --> S
  A -- accept --> SO[Sales order optional]
  SO --> INV[Invoice: draft -> issue\nnumber allocated, GST snapshot]
  A -- accept, no order --> INV
  INV --> P[Payment: manual or gateway webhook]
  P --> AL[Allocate to one or more invoices]
  AL --> B{Balance 0?}
  B -- yes --> PAID[Paid]
  B -- no --> PP[Partially paid; overdue if past due]
  INV --> CN[Credit note if correction needed]
  D -- won --> W[deal.won event]
```

Journeys documented with acceptance criteria (detail in PRODUCT_REQUIREMENTS.md during Phase 1):
1. **Rep's morning:** open dashboard → action center lists follow-ups due, overdue tasks, deals with no next step → complete call, log outcome, schedule next.
2. **Lead to customer:** create lead → qualify → convert → system finds existing company by GSTIN/domain/name and contact by email/phone; user confirms match or creates new; deal created in default pipeline.
3. **Deal to quote:** from deal, "Create quotation" prefills customer, contact, billing/shipping, place of supply, deal products → send → customer accepts on secure link → deal can be marked won.
4. **Quote to cash:** accepted quote → invoice (or order → invoice) → issue → email with pay link → partial payment → reminder → remaining payment → paid.
5. **Correction:** issued invoice has a wrong price → partial credit note → balance recalculated → statement shows invoice, credit note, payments.
6. **Collections:** billing exec opens receivables → ageing by customer → sends statement and reminder.
7. **Admin setup (onboarding):** create org → enter legal name, GSTIN(s), state, FY start, invoice prefix → invite team → default pipeline and tax categories pre-seeded.

## 6. Information architecture

Sidebar (permission-aware; sections hidden when the user has no access):

- **Overview:** Dashboard
- **Customers:** Leads, Companies, Contacts
- **Sales:** Deals (Kanban / List / Forecast), Activities, Products & Services
- **Billing:** Quotations, Sales Orders, Invoices, Recurring Billing, Payments, Credit Notes, Receivables & Statements
- **Analytics:** Reports
- **Administration:** Organization, Users & Teams, Roles & Permissions, Pipelines & Stages, Custom Fields, Tax & GST, Numbering & Templates, Payment Methods & Gateways, Integrations & API, Audit Log

Global: command palette (⌘K) search across records, "+ New" menu, notifications, org switcher (for users in multiple orgs; Hub-compatible).

Record page layout (Customer 360 / Deal / Lead): header with key facts and primary actions → left column of properties → center timeline (activities, notes, emails, document events) → right rail with related records and money summary (open quotes, invoiced, paid, outstanding, overdue, credits).

## 7. UI/UX design direction

Full proposal goes in `docs/design-system/` in Phase 1. Direction:

- **Character:** calm, precise, financial-grade. Inspiration: Linear's hierarchy and keyboard speed, Stripe's financial tables, Pipedrive's pipeline, Notion's structured properties. No copying of their visuals.
- **VEYRA master brand:** neutral ink/slate base, one brand mark, shared typography (Inter or a similar open-licence UI face, tabular numerals for money), shared spacing (4px base), shared icon set (Lucide, open licence).
- **VEYRA Sales accent:** a single product accent colour (proposed deep teal); other VEYRA apps get their own accent on the same neutrals. **[Open]** align with Desk's existing palette once inspected.
- **Tokens:** colour (neutral 0–950, accent, success, warning, danger, info), type scale, spacing, radius (small, 6px max), elevation (borders over shadows), motion (≤150ms, functional only).
- **Components:** button, input, select, combobox, date picker, money input, table (sortable, sticky header, column picker, inline edit), Kanban, timeline, status badge, drawer, modal, toast, empty/loading/error states, document builder (line-item grid).
- **Rules:** money right-aligned in tabular numerals with currency; statuses use text + colour (never colour alone); WCAG 2.2 AA contrast; undo instead of confirm dialogs where reversible; confirmation only for irreversible financial actions (issue, void).

## 8. Technical architecture

**Stack [Open, pending Desk inspection, ADR-0002]:** the brief requires inspecting Desk first. Provisional recommendation if Desk does not dictate otherwise:

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) end to end | One language, typed contracts shared between web and API |
| Web | Next.js (App Router) + React | Mature, large hiring pool, SSR for portal pages |
| API | NestJS (Node LTS) | Enforces modules/controllers/services, DI, guards for authz |
| Database | PostgreSQL 16+ | Transactions, NUMERIC, row-level security, JSONB where justified |
| Data access | Drizzle ORM + SQL migrations | SQL-first, explicit migrations, works well with RLS session vars. (Prisma is the alternative; ADR to decide.) |
| Validation | Zod schemas in `packages/contracts`, used by API and web | One source of truth for DTOs; generates OpenAPI |
| Jobs | Postgres-backed queue (pg-boss) | Durable, no extra infra for v1; outbox relay, reminders, recurring invoices, PDFs |
| PDFs | HTML templates rendered by headless Chromium (Playwright) in a worker | Pixel-accurate, template-customizable |
| Files | S3-compatible object storage, signed URLs | |
| Email | Provider adapter (SES/Postmark/SendGrid) | **[Open]** provider |
| Payments | Gateway adapter; first provider **[Open]** (Razorpay / Cashfree / Stripe India) | |
| Auth | OIDC-compatible adapter; v1 built-in email+password and magic link, sessions in HTTP-only cookies; later delegates to VEYRA Hub identity | |
| Tests | Vitest (unit/integration), Testcontainers Postgres, Supertest (API), Playwright (E2E) | |
| CI/CD | GitHub Actions: lint, typecheck, test, build, migrate-check, dependency audit | |

**Shape:** modular monolith, one deployable API + one web app + one worker process, one Postgres database owned by VEYRA Sales.

```mermaid
flowchart TB
  subgraph Clients
    W[Web app - Next.js]
    PT[Customer portal pages]
    EXT[API clients / future VEYRA Hub]
  end
  W --> API
  PT --> API
  EXT --> API
  subgraph API[API - NestJS modular monolith]
    MW[Auth adapter -> Tenant context -> Permission guard -> Rate limit]
    MODS[identity | organization | crm | pipeline | activities | catalogue | quotations | orders | invoicing | payments | credits | subscriptions | receivables | portal | reporting | notifications | integrations | audit]
  end
  API --> DB[(PostgreSQL + RLS)]
  WK[Worker: outbox relay, PDFs, emails, reminders, recurring billing, overdue sweep] --> DB
  WK --> S3[(Object storage)]
  WK --> MAIL[Email provider]
  GW[Payment gateway] -- signed webhooks --> API
  WK -- events/webhooks --> HUB[Future VEYRA Hub / Desk / Finance]
```

## 9. Database entity relationship model (initial)

All tenant-owned tables carry `organization_id UUID NOT NULL`, `id UUID` (v7, time-ordered), `created_at`, `updated_at`, `created_by`, `updated_by`; composite FKs include `organization_id` so a row can only reference rows of the same tenant.

```mermaid
erDiagram
  organizations ||--o{ organization_members : has
  users ||--o{ organization_members : joins
  organization_members }o--o{ roles : member_roles
  roles }o--o{ permissions : role_permissions
  organizations ||--o{ teams : has
  teams ||--o{ organization_members : team_members
  organizations ||--o{ gst_registrations : has

  companies ||--o{ contacts : employs
  companies ||--o{ addresses : has
  leads }o--o| companies : converted_to
  leads }o--o| contacts : converted_to
  leads }o--o| deals : converted_to
  pipelines ||--o{ pipeline_stages : has
  deals }o--|| pipelines : in
  deals }o--|| pipeline_stages : at
  deals }o--|| companies : for
  deals }o--o| contacts : primary_contact
  deals ||--o{ deal_stage_history : records
  deals ||--o{ deal_products : includes
  activities }o--o| leads : about
  activities }o--o| contacts : about
  activities }o--o| companies : about
  activities }o--o| deals : about

  tax_categories ||--o{ tax_components : has
  products }o--|| tax_categories : taxed_by
  price_lists ||--o{ price_list_items : has

  quotations ||--o{ quotation_versions : versions
  quotation_versions ||--o{ quotation_items : lines
  quotations }o--|| companies : for
  quotations }o--o| deals : from
  sales_orders }o--o| quotation_versions : from
  sales_orders ||--o{ sales_order_items : lines

  invoices ||--o{ invoice_items : lines
  invoices }o--|| companies : billed_to
  invoices }o--o| sales_orders : from
  invoices }o--o| quotation_versions : from
  invoices }o--o| subscriptions : generated_by
  invoice_sequences ||--o{ invoices : numbers
  payments ||--o{ payment_allocations : split_into
  invoices ||--o{ payment_allocations : settled_by
  credit_notes ||--o{ credit_note_items : lines
  credit_notes }o--|| invoices : corrects
  credit_notes ||--o{ credit_applications : applied_via
  invoices ||--o{ credit_applications : reduced_by
  debit_notes }o--|| invoices : adjusts
  subscriptions }o--|| companies : for
  subscriptions ||--o{ subscription_items : lines

  audit_logs }o--|| organizations : scoped
  outbox_events }o--|| organizations : scoped
  portal_access_tokens }o--|| companies : for
```

Key constraints: unique `(organization_id, registration_id, doc_type, financial_year, number)` on issued documents; `CHECK (amount > 0)` on payments; `CHECK` allocation ≤ payment via trigger or transactional service with row locks; issued documents protected by a DB trigger that rejects updates to financial columns when `status <> 'draft'`.

Full schema and data dictionary: `DATABASE_SCHEMA.md` in Phase 1, generated from migrations.

## 10. API architecture

- REST, JSON, versioned path `/api/v1/...`; OpenAPI 3.1 generated from Zod contracts.
- Resources: `/leads`, `/contacts`, `/companies`, `/deals`, `/pipelines`, `/activities`, `/products`, `/tax-categories`, `/quotations`, `/sales-orders`, `/invoices`, `/payments`, `/credit-notes`, `/subscriptions`, `/customers/{id}/statement`, `/receivables/ageing`, `/reports/*`.
- State transitions as explicit action endpoints: `POST /invoices/{id}/issue`, `/void`, `/send`; `POST /quotations/{id}/accept`; `POST /leads/{id}/convert`; `POST /deals/{id}/move`.
- Cursor pagination (`?limit=&cursor=`), filtering (`?filter[status]=issued&filter[owner_id]=…`), sorting (`?sort=-issue_date`).
- `Idempotency-Key` header required on money-moving POSTs (issue, payments, allocations, credit notes, refunds).
- Standard envelopes and error format per `docs/integration-contracts/api-standards.md`.
- Money as decimal strings with currency.
- Outbound: outbox → webhooks with HMAC signatures, retries with backoff; event envelope per `event-standards.md`.

## 11. Security architecture

- **Tenant isolation, two layers:** (1) every repository query is built from a request-scoped `TenantContext`; (2) Postgres row-level security on every tenant table using `current_setting('app.org_id')`, set per transaction. The API connects as a non-owner role that cannot bypass RLS.
- **AuthN:** adapter interface (`AuthProvider`) with built-in implementation (Argon2id passwords, magic links, TOTP optional) and a future OIDC implementation for VEYRA Hub. Sessions: HTTP-only, Secure, SameSite=Lax cookies; CSRF tokens on state-changing requests; API keys (hashed) for machine clients.
- **AuthZ:** permissions as `resource:action` (e.g. `invoice:issue`), granted to roles; default roles Owner, Administrator, Sales Manager, Sales Representative, Billing Manager, Billing Executive, Viewer; custom roles allowed. **Record scope** per resource per role: `own | team | all`. Field-level restriction for sensitive fields (product cost price, customer credit limit).
- **Portal:** separate auth realm; signed, expiring, single-document tokens for links; portal sessions scoped to one customer company; every portal query filtered by `company_id` in addition to `organization_id`.
- **Other:** input validation (Zod) at the edge, output encoding (React), parameterized SQL only, rate limiting per IP/user/API key, secure headers (CSP, HSTS), secrets from environment/secret manager only, PII-aware logging, audit log for every create/update/delete of business records and every financial action (append-only table, no update/delete grants).
- Threat model and OWASP ASVS L2 checklist in `SECURITY.md`.

## 12. Repository structure

Repository: `veyra-sales` (display name VEYRA Sales). pnpm workspaces + Turborepo.

```
veyra-sales/
├── apps/
│   ├── web/            Next.js app (app shell, modules/, components/, lib/)
│   ├── api/            NestJS API (src/modules/<module>/{domain,application,infrastructure,presentation,dto,validators,events,tests})
│   └── worker/         Job runner (outbox relay, PDFs, emails, reminders, recurring billing)
├── packages/
│   ├── contracts/      Zod schemas, DTO types, OpenAPI generation, event schemas
│   ├── money/          Decimal money + pricing/GST calculation engine (pure, heavily tested)
│   ├── ui/             VEYRA design system components and tokens
│   ├── api-client/     Typed client generated from OpenAPI
│   └── config/         Shared eslint/tsconfig/prettier
├── database/
│   ├── migrations/     Versioned SQL migrations
│   ├── seeds/          Default roles, pipelines, tax categories, demo org
│   ├── policies/       RLS policies
│   └── tests/          Database tests (constraints, RLS, triggers)
├── docs/               product/ architecture/ database/ api/ modules/ design-system/ finance/
│                       testing/ deployment/ security/ decisions/ onboarding/ integration-contracts/
├── infrastructure/     docker-compose (local), deployment, monitoring, scripts
├── .github/workflows/
└── README.md, CONTRIBUTING.md, CHANGELOG.md, SECURITY.md, DEVELOPMENT_PROGRESS.md, .env.example
```

## 13. Testing strategy

| Layer | Tool | Scope |
|---|---|---|
| Unit | Vitest | Domain logic; `packages/money` gets table-driven tests with independently computed expected values (spreadsheet-verified fixtures) |
| Database | Vitest + Testcontainers Postgres | Migrations up/down, constraints, triggers, RLS (cross-tenant reads return zero rows) |
| Integration/API | Supertest against real Postgres | Every endpoint: validation, authz (each role × scope), tenant isolation, idempotency |
| E2E | Playwright | The 10 critical scenarios in the brief (lead→customer, deal→quote, quote→invoice, partial payment, overdue with test clock, credit note, multi-rep visibility, two-tenant isolation, portal access, concurrent numbering/allocation) plus recurring billing, webhook dedupe |
| Concurrency | Parallel API calls in integration tests | Invoice numbering, allocations, double-submit |
| Security | Dependency audit, OWASP ZAP baseline in CI, authz matrix tests | |
| Performance | k6 against seeded org (e.g. 100k leads, 50k invoices) | List/search p95 targets |

Rules: no mocks in financial workflow tests; a clock abstraction (`Clock`) so tests advance time; test report (`docs/testing/TEST_REPORT.md`) records case id, scenario, expected, actual, pass/fail, date. Status distinguishes written / executed / passed.

## 14. Development roadmap

| Phase | Content | Exit criteria |
|---|---|---|
| 0 Discovery | This blueprint, competitor analysis, GST rules, contracts, ADRs, Desk assessment | Product owner approves; open decisions resolved |
| 1 Platform | Monorepo, CI, DB + migrations + RLS, auth adapter, orgs, invites, roles/permissions/record scope, teams, audit, app shell, design system v1 | Tenant isolation and authz test suites green |
| 2 CRM | Leads, companies, contacts, conversion + dedupe, pipelines/stages, deals Kanban/list, activities, notes, tags, Customer 360, search, import/export | Scenarios 1, 7 green |
| 3 Sales enablement | Catalogue, tax categories, pricing engine, quotations + versions + PDF + email + secure link, sales orders | Scenario 2 green; money engine coverage ≥ 95% |
| 4 Billing | GST registrations, invoices, numbering, PDF, email, void, credit/debit notes, manual payments, allocations, receivables, ageing, statements | Scenarios 3–6, 10 green; CA review of invoice format started |
| 5 Advanced billing | Gateway adapter + first provider, webhooks, refunds, portal, recurring invoices, subscriptions | Scenario 9 + webhook/recurring tests green |
| 6 Analytics & automation | Dashboard action center, reports, reminders, notifications, automation rules | Metric definitions documented and tested |
| 7 Integration & hardening | Public API docs, outbound webhooks, Hub-ready identity, security review, perf tests, backup/restore drill, deploy pipeline | Release readiness report |

## 15. Risks and trade-offs

| Risk | Impact | Mitigation |
|---|---|---|
| Desk stack unknown; may conflict with recommendation | Rework or ecosystem inconsistency | Inspect Desk before Phase 1 (ADR-0002) |
| GST rules misapplied | Legal/financial exposure for customers | Config-driven engine, CA review, no compliance claims until checklist passes |
| E-invoicing needs a GSP and credentials | Blocks customers above ₹5 crore AATO | P2; design `EInvoiceProvider` adapter now |
| Scope is very large for one team | Slipping phases | Strict phase gates; P0/P1/P2 split |
| RLS + ORM complexity | Developer friction | Transaction-scoped tenant setter in one place; tests prove it |
| Puppeteer/Chromium PDFs are heavy | Ops cost | Run in worker, cache rendered PDFs for issued (immutable) documents |
| Payment gateway choice | Lock-in | Provider-agnostic adapter, store provider refs only |
| Modular monolith may need splitting later | Migration cost | Module boundaries enforced by lint rules (no cross-module imports except via public interfaces) |

Trade-off notes: Postgres-backed queue instead of Redis/Kafka (less infra, enough for v1 volumes); Drizzle over Prisma (closer to SQL, easier RLS) at the cost of less magic; derived "Overdue" instead of stored status (always correct, small query cost).

## 16. Open decisions for the product owner

Blocking Phase 1:
1. **Desk location**, to inspect its stack and branding before locking the stack.
2. **Repository**: create private GitHub repo `veyra-sales`?
3. **Hosting target** (AWS Mumbai region / GCP / a PaaS like Render/Railway / your own servers). Affects deployment docs and data residency.

Blocking Phase 4–5 (can wait):
4. Payment gateway for India: Razorpay, Cashfree, Stripe India, or other.
5. Email provider.
6. Round-off to nearest rupee on invoices by default (common in India)?
7. Overpayment handling: keep as customer credit (recommended) or auto-refund?
8. Multiple GSTINs per organization (multi-state businesses) in v1, or one GSTIN first? (Model supports many; UI can start with one.)
9. E-invoicing (IRN) at launch or P2? If at launch, which GSP.
10. Will a Chartered Accountant review the invoice format and GST rules?

Non-blocking assumptions (will proceed unless told otherwise):
- ~~INR only at launch~~ Superseded by ADR-0006: currency per document, base currency chosen at onboarding.
- Financial year and series reset follow the country pack (April for India, January elsewhere), editable per organization. (ADR-0006)
- Org timezone, locale and currency are chosen at onboarding from the country pack. (ADR-0006)
- Sales orders optional per org setting. **[Assumption]**
- Lead scoring rule-based, no AI in v1. **[Assumption]**
