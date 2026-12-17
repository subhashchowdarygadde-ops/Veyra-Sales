# ADR-0015: Organization-managed roles, plain-language permissions and bulk invitations

Status: Accepted (17 Dec 2026)

## Context

Phase 1 shipped seven fixed roles per organization and a custom-role API with no editor. Invitations were sent one at a time and the link was shown to the inviter. Organizations need to define their own roles in their own words, control record access, and bring whole teams in at once, without anyone seeing permission codes. VEYRA Sales must stay independent of VEYRA Desk and must not get a second authentication system.

## Decision

1. **Keep the existing model and extend it.** Global `users` plus per-organization `organization_members`, `roles`, `role_permissions` and `member_roles` stay. No new service, no new authentication: invitations create or reuse the existing identity and sessions.
2. **Permissions stay app-defined; roles become organization-owned.** Only Owner and Administrator are locked. Every other role, including the seeded ones, is edited in place. Roles gain `status` and `template_key`; names are unique per organization.
3. **A catalogue translates codes into words.** `permission-catalogue.ts` groups every permission into modules and plain actions with explanations, dependencies and a sensitive flag. Screens and error messages use only the catalogue. A test fails if a code is missing from it or appears twice.
4. **Record access stays own / team / all.** "Own" means assigned to the person. A separate created-by level was not added because no record type stores it consistently, and adding it would change every list query.
5. **New permissions for gaps the requirement exposed:** `dashboard:read`, `report:export` and scoped `<entity>:assign`. The migration backfills them so no existing user loses an ability.
6. **"Approve" maps to the existing approving actions** (issue and void invoices, send quotations, credit notes, payment reversals). No approval workflow is built.
7. **No escalation.** Outside Owner, a person can only grant or assign access they hold with at least the same scope.
8. **Invitations are one per person.** Each has its own hashed token, email, expiry, send count and batch id. Bulk invitations are validated first (preview), then sent in one transaction. Links are only returned by the API when no email transport is configured outside production.

## Consequences

- Any active member may read the organization's basic profile (`GET /organization`); editing still needs `org:manage`.
- Roles with invitation history cannot be deleted, only deactivated, so past invitations stay explainable.
- A future Hub can list and assign roles through the existing role and member endpoints; nothing here depends on it.
- Details and tests: `docs/security/ACCESS_CONTROL.md`.
