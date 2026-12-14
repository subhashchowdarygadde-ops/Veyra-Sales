# VEYRA Sales: Development Progress

Statuses: Not Started · Planned · In Progress · Implemented · Testing · Verified · Blocked
"Verified" means tests were executed and passed. Test evidence: `docs/testing/TEST_REPORT.md`.

Last updated: 14 Dec 2026 (Phase 2)

## Phase 0: Discovery and blueprint: Implemented (awaiting product-owner review)

| Deliverable | Status | Location |
|---|---|---|
| Competitor analysis | Implemented | docs/product/competitor-analysis.md |
| Blueprint | Implemented | docs/BLUEPRINT.md |
| Money, calculation and GST rules | Implemented (statutory items flagged [Verify]) | docs/finance/calculation-rules-and-gst.md |
| Ecosystem contracts v0.1 | Implemented | docs/integration-contracts/ |
| ADRs 0001–0005 | Accepted / Proposed | docs/decisions/ |
| Desk assessment | Blocked: Desk not available yet | ADR-0002 notes |

## Phase 1: Platform foundation: Implemented (awaiting review)

| Feature | Status | Modules / files | Tests written / executed / passed | Docs | Known limitations |
|---|---|---|---|---|---|
| Monorepo, lint, typecheck, CI | Verified (locally; CI runs on first PR) | root, .github/workflows/ci.yml | n/a | README, DEVELOPER-GUIDE | — |
| Money & GST engine | Verified | packages/money | 26 / 26 / 26 | finance rules doc | GST rules need CA review |
| Migrations + RLS | Verified | database | 10 / 10 / 10 | DATABASE_SCHEMA | — |
| Auth (local provider, sessions, CSRF, rate limits) | Verified | modules/identity | 8 / 8 / 8 | API docs, SECURITY | No email verification / reset / MFA yet |
| Organizations, settings, GST registrations | Verified | modules/organization | 5 / 5 / 5 | API docs | — |
| Members, invitations, roles, teams, owner protection | Verified | modules/organization | 5 / 5 / 5 | API docs | Invite link returned to inviter (no email yet) |
| Tenant isolation (API) | Verified | all | 2 / 2 / 2 (+DB 6) | ARCHITECTURE, SECURITY | — |
| Audit log | Verified | shared/audit, modules/audit | 1 / 1 / 1 (+DB 2) | DATABASE_SCHEMA | — |
| Web app shell + design system v1 | Verified | apps/web | 2 / 2 / 2 (E2E) | design-system README, apps/web README | Roles page is read-only (custom-role editor UI pending; API supports it). No mobile-specific layout beyond a single-column fallback |

## Phase 2: CRM: Implemented (awaiting review)

| Feature | Status | Modules / files | Tests written / executed / passed | Docs | Known limitations |
|---|---|---|---|---|---|
| CRM schema (companies, addresses, contacts, leads, pipelines, stages, deals, stage history, activities, tags, numbering) | Verified | database/migrations/0002_crm | 5 / 5 / 5 | DATABASE_SCHEMA | Custom fields deferred |
| Companies with GST details, addresses, duplicate checks | Verified | modules/crm (company-service) | 5 / 5 / 5 | API docs | — |
| Contacts (primary contact, unique email) | Verified | modules/crm (contact-service) | 1 / 1 / 1 (+DB 1) | API docs | — |
| Leads: CRUD, duplicates, statuses, cursor lists, CSV import | Verified | modules/crm (lead-service) | 4 / 4 / 4 | API docs | Lead statuses are a fixed set; no lead scoring rules yet |
| Lead conversion (scenario 1) | Verified | lead-service convert | 2 / 2 / 2 (+E2E-003) | API docs | — |
| Pipelines and stages (default pipeline seeded) | Verified | pipeline-service | 3 / 3 / 3 | API docs | — |
| Deals: board, moves, won/lost rules, history, events | Verified | deal-service | 3 / 3 / 3 (+E2E-004) | API docs | Multi-currency deals stored but not converted |
| Activities, notes, timeline, views in org timezone | Verified | activity-service | 2 / 2 / 2 | API docs | Reminders are stored but not yet delivered (notifications module) |
| Customer 360 | Verified | company-service overview | 1 / 1 / 1 | API docs | Billing figures appear with Phase 4 |
| Record visibility own/team/all (scenario 7), tenant isolation | Verified | common.ts, RLS | 2 / 2 / 2 (+DB 2) | SECURITY | — |
| CSV export with formula-injection protection | Verified | export-service, csv.ts | 2 / 2 / 2 | API docs | 50,000-row cap per export |
| CRM screens | Verified | apps/web (leads, companies, contacts, deals, activities, pipelines, dashboard) | 2 / 2 / 2 (E2E) | apps/web README | Board shows 50 cards per stage (rest in list view) |

## Phases 3–7

| Phase | Status |
|---|---|
| 3 Sales enablement | Not Started |
| 4 Billing | Not Started |
| 5 Advanced billing and payments | Not Started |
| 6 Analytics and automation | Not Started |
| 7 Integration readiness and hardening | Not Started |
