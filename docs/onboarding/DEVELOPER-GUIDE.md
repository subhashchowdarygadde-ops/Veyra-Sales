# VEYRA Sales Developer Guide

## What VEYRA Sales does

VEYRA Sales is the CRM, Sales and Billing application of the VEYRA ecosystem: leads → companies/contacts → deals → quotations → sales orders → GST invoices → payments → receivables, for Indian B2B businesses. Product scope: `docs/BLUEPRINT.md`.

## How the codebase is organised

```
apps/api/            Fastify HTTP API
  src/app.ts         Builds the app: plugins, auth hook, CSRF, error handler, module registration
  src/server.ts      Process entry point (reads env, opens DB pool, listens)
  src/config/        Environment validation (Zod)
  src/shared/        Cross-cutting: db (withTenant), errors, http helpers, audit, outbox, ids, clock
  src/modules/<m>/   One folder per business module:
    domain/          Pure business rules and constants (no I/O)
    application/     Services: use cases, permission checks, transactions
    infrastructure/  Adapters (DB-specific helpers, external providers)
    presentation/    HTTP routes and request/response schemas
    index.ts         The module's public API. Other modules import only from here.
  test/              API integration tests against a real PostgreSQL
apps/web/            Next.js web app
packages/money/      Pure money/GST engine (no I/O). The only place financial maths lives.
database/
  migrations/        NNNN_name.up.sql / .down.sql
  scripts/           Migration runner
  tests/             RLS, constraint and migration tests
docs/                Product, architecture, finance, contracts, decisions, guides
```

**Where things live:** business logic → `modules/<m>/domain` and `application`; SQL → `application` services (and later `infrastructure` repositories as modules grow); endpoints → `presentation/routes.ts`; validation → Zod schemas in routes (shape) and services (business rules); financial calculations → `packages/money`; tests → `apps/api/test`, `packages/*/test`, `database/tests`.

Current modules: `identity` (users, sessions, auth adapter), `organization` (tenants, members, invitations, roles, teams, GST registrations, authorization), `audit` (audit log API). Dependencies: organization → identity; audit → organization.

## Local setup

Requirements: Node 22+, pnpm 10, PostgreSQL 16.

```bash
pnpm install
cp .env.example .env
# Create the database once (owner role):
createdb -h localhost -U postgres veyra_sales
export $(grep -v '^#' .env | xargs)
pnpm db:migrate                       # applies migrations, sets veyra_app password from DB_APP_PASSWORD
pnpm --filter @veyra-sales/money build
pnpm dev:api                          # http://localhost:4000, docs at /api/docs
pnpm dev:web                          # http://localhost:3000
```

## Running tests

```bash
export TEST_DATABASE_OWNER_URL=postgres://postgres:postgres@localhost:5432/postgres
pnpm test             # all packages, sequentially
pnpm --filter @veyra-sales/api test -- -t "TEN-001"   # one test by id
```
Tests create and drop their own databases (`veyra_sales_*test`) on that server. Never point `TEST_DATABASE_OWNER_URL` at a shared server.

## How database migrations work

- Write `database/migrations/NNNN_description.up.sql` and a matching `.down.sql`.
- `pnpm db:migrate` applies pending migrations in order, each in its own transaction, recording a checksum. Editing an applied migration is refused: add a new one.
- `pnpm --filter @veyra-sales/database migrate:down` reverts the last migration (development only).
- Migrations run as the owner role (`DATABASE_OWNER_URL`). The application connects as `veyra_app`, which owns nothing and cannot bypass row-level security.

## How authentication works

- `AuthProvider` interface (`modules/identity/application/auth-provider.ts`). Today: `LocalAuthProvider` (Argon2id passwords, server-side sessions). Later: an OIDC provider for VEYRA Hub, swapped in via `buildApp({ authProvider })`.
- Session: random 256-bit token in a signed, HTTP-only, SameSite=Lax cookie `veyra_session`; only its SHA-256 hash is stored in `sessions`.
- CSRF: double-submit. A readable `veyra_csrf` cookie must be echoed in the `X-CSRF-Token` header on every non-GET request made with a session.
- The `onRequest` hook resolves `req.principal`; routes call `requireUser(req)` or `requireTenant(req)`.

## How tenant isolation works

Two independent layers (ADR-0003):
1. Every tenant query runs inside `withTenant(db, orgId, fn)`, which opens a transaction and sets `app.org_id` for that transaction only.
2. PostgreSQL RLS policies on every tenant table allow only rows where `organization_id = app_current_org()`. Without a tenant set, tenant tables return nothing.
Composite foreign keys (`(organization_id, id)`) prevent a row from referencing another tenant's row. Cross-tenant lookups that are genuinely needed (a user's memberships, resolving an invitation token) are narrow `SECURITY DEFINER` functions.

## How authorization works

Permissions are `resource:action` strings in the `permissions` table. Roles (7 system roles seeded per org, plus custom roles) grant permissions, scoped permissions carry `own | team | all`. In a service: `const scope = (await loadGrants(tx, ctx.memberId)).require("deal:read")`, then `visibleOwnerIds(tx, memberId, scope)` to filter records. Never rely on the frontend for access control.

Organizations own their roles (only Owner and Administrator are locked) and edit them in Settings → Roles & Permissions. People never see permission codes: every code must appear in exactly one action of `apps/api/src/modules/organization/domain/permission-catalogue.ts` (ACC-CAT-001 fails otherwise). **Adding a permission:** add it in a migration (with a backfill for the roles that should keep working), add it to the catalogue with a plain label, a description and `sensitive` where it matters, and add it to the templates in `default-roles.ts` that should have it. Assigning a record to someone else goes through `assertAssignableOwner` (needs `<entity>:assign`). Grants are loaded per request, so role changes apply at once. Full description: `docs/security/ACCESS_CONTROL.md`.

## Adding things

**A module:** create `src/modules/<name>/{domain,application,infrastructure,presentation}` and `index.ts`; register its routes in `src/app.ts` under `/api/v1`; add a `README.md` describing its tables, endpoints, events and dependencies.

**An endpoint:** add a route in `presentation/routes.ts` with Zod `body`/`params`/`querystring` schemas and a `tags` entry; call a service; return `ok(req, data)`. Throw `AppError` subclasses for expected failures. Add an API test (happy path, validation, permission denied, cross-tenant).

**A database entity:** new migration with `organization_id uuid NOT NULL REFERENCES organizations(id)`, `UNIQUE (organization_id, id)`, composite FKs, `created_at/updated_at/created_by/updated_by`, `updated_at` trigger, RLS enable + force + `tenant_isolation` policy, and grants to `veyra_app`. Money columns are `NUMERIC(18,2)`, never float. Add a DB test proving isolation.

**A UI component:** add it to `apps/web/src/components/ui/index.tsx` with styles in `ui.module.css`, using tokens only (no raw colours); document it in `docs/design-system/README.md`. Pages: see `apps/web/README.md`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Query returns no rows for data you know exists | Not inside `withTenant`, or wrong org in session |
| `new row violates row-level security policy` | Inserting with an `organization_id` different from the transaction's tenant |
| `permission denied for table` | Missing `GRANT` to `veyra_app` in the migration |
| `403 csrf_failed` | Client did not send `X-CSRF-Token` matching the `veyra_csrf` cookie |
| `Applied migration ... was modified` | You edited an applied migration; create a new one |
| `Cannot find module '@veyra-sales/money'` when typechecking | Build it: `pnpm --filter @veyra-sales/money build` |
