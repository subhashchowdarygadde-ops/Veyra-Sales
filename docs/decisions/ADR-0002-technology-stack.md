# ADR-0002: Technology stack

Status: **Accepted** (14 Dec 2026). Revisit when Desk becomes available for inspection.

**Context.** The brief asks to inspect the existing Desk application before choosing a stack. On 14 Dec 2026 the product owner confirmed Desk is not available on this machine yet, approved creating the `veyra-sales` repository and chose AWS Mumbai (ap-south-1) for hosting. The ecosystem contracts (`docs/integration-contracts/`) are technology-neutral, so VEYRA Sales does not need Desk's stack to integrate with it later.

**Options considered.**
- (a) Reuse Desk's stack: not possible yet.
- (b) TypeScript: Next.js web, NestJS API, PostgreSQL, Prisma/Drizzle ORM.
- (c) TypeScript: Next.js web, **Fastify** API with explicit module wiring, PostgreSQL via **node-postgres with hand-written SQL**, Zod contracts.
- (d) Django / Rails / .NET with PostgreSQL.

**Decision.** (c), with PostgreSQL 16, pnpm workspaces, Vitest, Playwright for end-to-end tests, and GitHub Actions CI. Deployed on AWS ap-south-1 (see `docs/deployment/DEPLOYMENT.md`).

**Reasoning.**
- One strictly typed language across API, web, contracts and the money engine.
- Fastify + Zod gives validated, OpenAPI-documented routes with very little framework machinery. NestJS was the original proposal; it relies on decorator metadata and DI containers that add indirection and test tooling friction (SWC transforms) without solving a problem this codebase has. Module boundaries are instead enforced by folder conventions and an ESLint import rule.
- Hand-written SQL instead of an ORM: row-level security, `SET LOCAL` tenant context, `FOR UPDATE` locks for numbering/allocations, and NUMERIC handling are all explicit and reviewable. Migrations are plain SQL files. The trade-off is more boilerplate per query; repositories keep it contained.
- PostgreSQL: NUMERIC, RLS, transactional DDL, mature managed offering (Amazon RDS / Aurora) in Mumbai.

**Trade-offs.** No ORM type generation: query result types are declared by hand next to each query. A typed query builder (e.g. Kysely) can be introduced later without changing the schema or RLS approach.

**Consequences.** When Desk is inspected, differences (ids, tenant model, auth, error format) will be documented in `docs/integration-contracts/integration-guidelines.md` with an adapter plan; VEYRA Sales will not be rewritten to match Desk's internals.
