# Hub and integration readiness (VEYRA Sales, 16 Dec 2026)

> **Scope:** the VEYRA Business Hub and every cross-app integration are deferred by the product owner (`docs/architecture/PROJECT_BOUNDARY.md`). This page only records what a future integration could rely on today and what would have to be built. Nothing listed as "not built" is being built now, and VEYRA Sales has no dependency on Desk or on any Hub service.

## What an integration can rely on today

| Need | What exists | Where |
|---|---|---|
| Stable identifiers | Every record has a UUIDv7 id. Organizations (tenants) are identified by `organization_id`; users by `user_id`; members by `organization_members.id`. | `organization-identity.md`, `user-identity.md` |
| A described API | OpenAPI 3.0.3 document for all 226 operations, with summaries, operationIds, security and error responses, validated and checked for freshness by tests. | `docs/api/openapi.json`, `GET /api/v1/openapi.json` |
| One error format and envelope | `{ data, meta }` for success, `{ error: { code, message, details, request_id } }` for errors, on every route. | `api-standards.md` |
| Safe retries for money | `Idempotency-Key` on payment and other money-moving requests. | `apps/api/src/shared/idempotency.ts` |
| Business events | 31 event types with versioned, closed JSON Schemas, written in the same transaction as the change and checked before writing. | `event-catalogue.md`, `packages/contracts` |
| Current principal and permissions | `GET /api/v1/me`, `GET /api/v1/me/permissions`. | API documentation |
| Roles and permissions | `GET /api/v1/permissions`, `GET /api/v1/access/catalogue` (plain-language modules and actions), `GET/POST/PATCH/DELETE /api/v1/roles`, `POST /api/v1/roles/{id}/duplicate|deactivate|reactivate`, member role assignment through `PATCH /api/v1/members/{id}`, invitations through `POST /api/v1/invitations/bulk`. Identity is global and membership per organization, so one person can hold different roles in several organizations. | API documentation, `docs/security/ACCESS_CONTROL.md` |
| Notifications feed | `GET /api/v1/notifications` and `/unread-count` for the signed-in member. | ADR-0012 |
| Audit trail | Every change is audited with actor, request id, IP and user agent. | `audit-standards.md` |
| Replaceable sign-in | Staff authentication sits behind the `AuthProvider` interface (`apps/api/src/modules/identity/application/auth-provider.ts`); `buildApp` accepts another implementation. The customer portal is a separate realm with its own sessions. | `authentication-contract.md` |

## What is not built (would be needed for an integration)

| Item | Notes |
|---|---|
| Event delivery to other applications | Signed webhooks with retries (`event-standards.md`, "Transport"). The outbox already has `published_at`, `attempts` and `last_error` columns for a relay. |
| Service and API-key authentication | Only browser sessions exist today. `authentication-contract.md` describes the target (OAuth2 client credentials or hashed, scoped API keys). |
| Single sign-on through a Hub | Would be a new `AuthProvider` (OpenID Connect relying party). Explicitly out of scope until the product owner asks for it. |
| App manifest and task feed | `GET /api/v1/app/manifest` and `/api/v1/feeds/tasks` from `integration-guidelines.md` §9. Activities (`GET /api/v1/activities`) hold the data a task feed would expose. |
| External references | The `external_refs(app, entity_type, entity_id)` table from `integration-guidelines.md` §3. |
| Reconciliation with Desk | The contracts in this folder are still v0.x and have not been compared with Desk's conventions. Any difference will be handled by an adapter on the VEYRA Sales side, never by changing Desk. |
