# Module: organization

Tenants and who can do what inside them.

- **Tables:** organizations, organization_members, roles, role_permissions, member_roles, invitations, teams, team_members, gst_registrations.
- **Endpoints:** `/organizations`, `/session/organization`, `/organization`, `/me/permissions`, `/gst-registrations*`, `/members*`, `/invitations*`, `/permissions`, `/roles*`, `/teams*` (see docs/api/API_DOCUMENTATION.md).
- **Business rules:** `domain/default-roles.ts` (system roles), `application/authorization.ts` (grants, scopes), owner protections in `application/member-service.ts`.
- **Events:** `organization.created`, `organization.member_added`.
- **Depends on:** identity (user creation, sessions), money (GSTIN validation).
- **Tests:** apps/api/test/platform.test.ts (ORG-*, MEM-*, AUTHZ-*, TEN-*).
