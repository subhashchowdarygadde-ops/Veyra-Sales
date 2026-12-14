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

## Endpoints (Phase 2: CRM)

Lists take `limit` (≤100), `cursor`, `q`, `tag`, `owner_member_id`, `archived=true` and return `meta.has_more` / `meta.next_cursor`. Record scope applies everywhere: rows outside the caller's own/team/all scope are filtered from lists and return `404` by id. Amounts are decimal strings (`"125000.50"`); numbers are rejected.

Duplicates: `409 conflict` with `details[].code = "duplicate"` (hard: same GSTIN or contact email) or `"possible_duplicate"` (soft: similar company name, same website domain, lead with same email/phone). Each detail has `ref: { type, id, label }`. Resend with `confirm_duplicate: true` to accept a soft duplicate.

| Method & path | Permission | Notes |
|---|---|---|
| `GET/POST /companies`, `GET/PATCH /companies/{id}` | `company:read` / `company:write` | GST fields validated together; `tags: string[]` |
| `GET /companies/{id}/overview` | `company:read` | Customer 360: company, addresses, contacts, deals with open/won totals, timeline, `billing.available=false` |
| `POST /companies/{id}/archive`, `/restore` | `company:write` | Archive refused while open deals exist |
| `POST /companies/{id}/addresses`, `PATCH/DELETE /addresses/{id}` | `company:write` | |
| `GET/POST /contacts`, `GET/PATCH /contacts/{id}`, `POST /contacts/{id}/archive`, `/restore` | `contact:read` / `contact:write` | |
| `GET/POST /leads`, `GET/PATCH /leads/{id}` | `lead:read` / `lead:write` | `status` new/contacted/qualified/unqualified/lost; converted leads are read-only (`409 invalid_state_transition`) |
| `POST /leads/{id}/archive`, `/restore` | `lead:delete` | |
| `POST /leads/{id}/convert` | `lead:convert` (+ write on records created) | `{ company: {mode:"existing",id} \| {mode:"new",...}, contact: {mode:"existing",id} \| {mode:"new"}, deal?: {...}, confirm_duplicate? }`; lead must be `qualified` |
| `POST /leads/import` | `crm:import` + `lead:write` | `{ csv, dry_run (default true), source? }` → summary and per-row results |
| `GET/POST /pipelines`, `PATCH /pipelines/{id}` | `deal:read` / `pipeline:manage` | |
| `POST /pipelines/{id}/stages`, `PATCH /pipeline-stages/{id}`, `POST /pipeline-stages/{id}/archive` | `pipeline:manage` | |
| `GET /pipelines/{id}/board` | `deal:read` | Stages with `deal_count`, `total_value`, `weighted_value` and up to `per_stage` deals |
| `GET/POST /deals`, `GET/PATCH /deals/{id}` | `deal:read` / `deal:write` | Stage changes only via `move` |
| `POST /deals/{id}/move` | `deal:write` | `{ stage_id, lost_reason? }`; won needs value > 0; lost needs reason; events `deal.stage_changed`, `deal.won`, `deal.lost` |
| `GET /deals/{id}/history`, `POST /deals/{id}/archive`, `/restore` | `deal:read` / `deal:write` | |
| `GET /activities` | `activity:read` | `view` = my/today/overdue/upcoming/completed/all; `company_id` includes its contacts' and deals' activities |
| `GET /activities/summary` | `activity:read` | Caller's overdue/today/upcoming/open counts |
| `POST /activities`, `GET/PATCH /activities/{id}`, `POST /activities/{id}/complete` \| `reopen` \| `cancel` | `activity:write` | Notes are `type: "note"` |
| `GET /tags` | member | |
| `GET /exports/{leads\|companies\|contacts\|deals}` | `crm:export` + read | CSV (UTF-8 with BOM); cells starting with `= + - @` are prefixed with `'` |
