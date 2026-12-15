# VEYRA Sales: Development Progress

Statuses: Not Started · Planned · In Progress · Implemented · Testing · Verified · Blocked
"Verified" means tests were executed and passed. Test evidence: `docs/testing/TEST_REPORT.md`.

Last updated: 14 Dec 2026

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

## Phases 2–7

| Phase | Status |
|---|---|
| 2 CRM | Not Started |
| 3 Sales enablement | Not Started |
| 4 Billing | Not Started |
| 5 Advanced billing and payments | Not Started |
| 6 Analytics and automation | Not Started |
| 7 Integration readiness and hardening | Not Started |
