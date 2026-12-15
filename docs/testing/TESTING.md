# Testing Strategy

Layers and tools: see `docs/BLUEPRINT.md` §13. Results: `docs/testing/TEST_REPORT.md`.

| Layer | Location | Runs against | Command |
|---|---|---|---|
| Unit (money/GST) | `packages/money/test` | pure functions | `pnpm --filter @veyra-sales/money test` |
| Database (RLS, constraints, migrations) | `database/tests` | real PostgreSQL, fresh DB per run | `pnpm --filter @veyra-sales/database test` |
| API integration (auth, authz, tenant isolation, contracts) | `apps/api/test` | Fastify `inject` + real PostgreSQL | `pnpm --filter @veyra-sales/api test` |
| E2E | `apps/web/tests` (planned) | Playwright | — |

Rules:
- Real database, no mocks, for anything touching persistence, permissions or money.
- Time-dependent behaviour uses `TestClock` (`apps/api/src/shared/clock.ts`), never `sleep`.
- Every test has an id (`AUTH-001`, `TEN-001`, `FIN-002`, …) used in the report and in defect references.
- Every new endpoint gets: happy path, validation failure, permission denied, cross-tenant access.
- Never weaken an assertion or skip a test to get green; record the defect instead.
- Status vocabulary: written / executed / passed / failed / not tested.

Environment: `TEST_DATABASE_OWNER_URL` (superuser on a disposable server). Test databases `veyra_sales_*test` are dropped and recreated each run.
