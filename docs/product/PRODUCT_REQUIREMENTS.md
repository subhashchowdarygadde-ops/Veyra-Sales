# VEYRA Sales: Product Requirements

Scope, modules, journeys, priorities and open decisions are defined in `docs/BLUEPRINT.md` (approved direction: India-first B2B, CRM + basic and advanced billing, manual and online payments, AWS Mumbai). This document records the acceptance criteria per delivered phase. It is updated as each phase ships.

## Phase 1: Platform foundation

| ID | Requirement | Acceptance criteria | Status |
|---|---|---|---|
| PR-1.1 | Sign up, sign in, sign out | Email + password (≥12 chars); duplicate emails rejected case-insensitively; wrong credentials give one generic error; sessions revocable and expiring | Verified (AUTH-001…008) |
| PR-1.2 | Create organization (onboarding) | Creator becomes Owner; 7 system roles seeded; defaults India / Asia/Kolkata / INR / FY April | Verified (ORG-001, ORG-002) |
| PR-1.3 | Organization settings | Editable profile with validation; changes audited | Verified (ORG-003) |
| PR-1.4 | Invite users | Invitation with role, single-use, expiring (72 h), email must match when signed in | Verified (MEM-001, MEM-002, TEN-002) |
| PR-1.5 | Roles and permissions | System roles read-only; custom roles with own/team/all scopes; changes effective immediately | Verified (ORG-004, AUTHZ-001, AUTHZ-003) |
| PR-1.6 | Owner protection | Only owners change owner access; last active owner cannot be removed or disabled; no self-disable | Verified (AUTHZ-002) |
| PR-1.7 | Teams | Create teams, set members and managers (feeds `team` record scope) | Implemented (covered in AUTHZ-003, TEN-001) |
| PR-1.8 | GST registrations | GSTIN validated (format, state, checksum); one default | Verified (ORG-005) |
| PR-1.9 | Tenant isolation | No cross-tenant read/write via ids, sessions or payloads; enforced in DB | Verified (DB-RLS-001…006, TEN-001, TEN-002) |
| PR-1.10 | Audit log | Every change audited in the same transaction; append-only; paginated API | Verified (DB-AUD-001, AUD-001) |
| PR-1.11 | Multi-org users | One user in several orgs; switch active org | Verified (TEN-002) |
| PR-1.12 | App shell and design system | Login, sign-up, invitation, onboarding, permission-aware sidebar, settings screens (organization, GST, users, teams, roles, audit) | Verified (E2E-001, E2E-002) |
