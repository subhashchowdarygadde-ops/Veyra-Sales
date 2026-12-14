# ADR-0002: Technology stack

Status: **Open: blocked on Desk inspection** (14 Dec 2026)

**Context.** The brief requires inspecting the existing Desk application before choosing a stack, and reusing its conventions if sound. Desk has not been located yet.

**Options.** (a) Reuse Desk's stack and shared components; (b) TypeScript stack: Next.js + NestJS + PostgreSQL + Drizzle (or Prisma) + Zod + pg-boss + Playwright/Vitest; (c) other mature stacks (e.g. Django/Postgres, Rails/Postgres, .NET/Postgres).

**Provisional decision.** (b), unless Desk's stack is sound and maintainable, in which case (a). Drizzle vs Prisma to be settled in Phase 1 spike: Drizzle preferred for SQL-first migrations and RLS session variables.

**Reasoning for (b).** Single typed language across web, API and contracts; large hiring pool; NestJS gives enforced module/controller/service structure and guards for authz; PostgreSQL provides NUMERIC, RLS, transactions; pg-boss avoids extra infrastructure in v1.

**Trade-offs.** Node is not the fastest for CPU-heavy work (PDF rendering moved to worker). Two frameworks (Next + Nest) instead of one full-stack framework, accepted for clear API boundary needed by Hub and other apps.

**To finalize:** Desk technology assessment (`docs/architecture/desk-assessment.md`).
