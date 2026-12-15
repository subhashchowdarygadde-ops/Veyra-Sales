# VEYRA Sales API

- Base path: `/api/v1`. Machine-readable spec: `GET /api/v1/openapi.json`. Interactive docs (non-production): `/api/docs`.
- Conventions (envelopes, errors, pagination, money, time, idempotency): `docs/integration-contracts/api-standards.md`.
- Auth: session cookie from `/auth/signup`, `/auth/login` or `/invitations/accept`. Non-GET requests must send `X-CSRF-Token` equal to the `veyra_csrf` cookie.

## Endpoints (Phase 1)

| Method & path | Permission | Notes |
|---|---|---|
| `POST /auth/signup` | public, rate-limited | `{ email, name, password(12–128) }` → 201, sets cookies |
| `POST /auth/login` | public, rate-limited | 401 `unauthenticated` for any wrong email/password |
| `POST /auth/logout` | signed in | Revokes the session server-side |
| `GET /me` | signed in | User, active organization, organizations list |
| `POST /organizations` | signed in | Onboarding; caller becomes Owner; session switches to it |
| `POST /session/organization` | signed in | Switch active org; 404 if not an active member |
| `GET /organization` | `org:read` | Profile |
| `PATCH /organization` | `org:manage` | `legal_name, display_name, country, timezone, default_currency, fy_start_month` |
| `GET /me/permissions` | member | `{ "deal:read": "own", "invoice:void": null, ... }` |
| `GET /gst-registrations` | `org:read` | |
| `POST /gst-registrations` | `org:manage` | GSTIN format, state code and checksum validated |
| `POST /gst-registrations/{id}/make-default` | `org:manage` | |
| `GET /members` | `member:read` | With roles |
| `PATCH /members/{id}` | `member:manage` | `status`, `role_ids`; owner changes need an owner; last active owner protected |
| `GET /invitations` | `member:read` | Open invitations |
| `POST /invitations` | `member:invite` | Returns `accept_url` (email delivery comes with the notifications module) |
| `DELETE /invitations/{id}` | `member:invite` | Revoke |
| `POST /invitations/accept` | public or signed in | `{ token, name?, password? }`; signed-in users must match the invited email |
| `GET /permissions` | `role:read` | Catalogue |
| `GET /roles` | `role:read` | Roles with grants |
| `POST /roles`, `PATCH /roles/{id}`, `DELETE /roles/{id}` | `role:manage` | Custom roles only; system roles are read-only |
| `GET /teams`, `POST /teams` | `team:read` / `team:manage` | |
| `PUT /teams/{id}/members` | `team:manage` | Replace membership |
| `GET /audit-logs` | `audit:read` | `entity_type`, `entity_id`, `limit`, `cursor` |
| `GET /health/live`, `GET /health/ready` | public | Liveness, readiness (DB) |

Cross-tenant ids return `404 not_found` (never `403`) so existence is not revealed.
