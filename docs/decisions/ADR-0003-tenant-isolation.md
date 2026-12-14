# ADR-0003: Tenant isolation with application scoping plus PostgreSQL RLS

Status: Proposed (14 Dec 2026)

**Context.** Multi-tenant B2B SaaS holding financial data. A single missed `WHERE org_id = ?` must not leak data.

**Options.** (a) Database per tenant; (b) schema per tenant; (c) shared schema with `organization_id` + application filtering; (d) (c) + Postgres row-level security.

**Decision.** (d). Every tenant table has `organization_id NOT NULL`, composite foreign keys include it, RLS policies restrict rows to `current_setting('app.org_id')`, set with `SET LOCAL` at the start of every transaction from the authenticated principal. The application DB role does not own tables and cannot bypass RLS. Migrations run as a separate owner role.

**Trade-offs.** Slight query overhead; must ensure connection pooling uses transaction-scoped settings. Background jobs must set the org explicitly per job.

**Consequences.** Mandatory cross-tenant test suite at DB and API levels; a CI check that every new tenant table has an RLS policy.
