# Authorization Contract (v0.1)

Three layers, evaluated on the server for every request:

1. **App entitlement**: is the organization subscribed to this app, and does the user have access to this app? (Hub-managed later; app-local now.)
2. **Permission**: does one of the user's roles grant `resource:action`? Naming: lowercase, `resource:action`, e.g. `deal:read`, `deal:update`, `invoice:issue`, `invoice:void`, `payment:record`, `settings:manage`.
3. **Record scope**: for scoped resources, the role grants `own`, `team` or `all`. `own` = owner (assigned member) is the user; `team` = owner is in one of the user's teams; `all` = whole organization.

**Roles.** Each app ships default roles and may allow custom roles. VEYRA Sales: organizations own their roles (only Owner and Administrator are locked); permissions are app-defined and shown to people through a plain-language catalogue (`GET /api/v1/access/catalogue`); a member can only grant access they hold. See `docs/security/ACCESS_CONTROL.md`. Role ids are app-local; Hub will display them via each app's `GET /api/v1/authz/roles` and assign them via API, so apps must expose role listing and assignment endpoints.

**Field restrictions.** Sensitive fields (e.g. cost price) are guarded by explicit permissions (e.g. `product:read_cost`) and omitted from responses when not granted.

**Never** trust client-side checks. Frontends may hide UI based on a `GET /me/permissions` response, but every API call is re-checked.

Denials return `403` with error code `forbidden` (or `404 not_found` when revealing existence would leak information, e.g. cross-tenant ids).
