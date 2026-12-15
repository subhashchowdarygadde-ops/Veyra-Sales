# Testing Strategy

Layers and tools: see `docs/BLUEPRINT.md` §13. Results: `docs/testing/TEST_REPORT.md`.

| Layer | Location | Runs against | Command |
|---|---|---|---|
| Unit (money/GST) | `packages/money/test` | pure functions | `pnpm --filter @veyra-sales/money test` |
| Database (RLS, constraints, migrations) | `database/tests` | real PostgreSQL, fresh DB per run | `pnpm --filter @veyra-sales/database test` |
| API integration (auth, authz, tenant isolation, contracts) | `apps/api/test` | Fastify `inject` + real PostgreSQL | `pnpm --filter @veyra-sales/api test` |
| E2E | `apps/web/tests` | Playwright | India E2E-001…006, UK/UAE/US E2E-GLB-001…003 |

Rules:
- Real database, no mocks, for anything touching persistence, permissions or money.
- Time-dependent behaviour uses `TestClock` (`apps/api/src/shared/clock.ts`), never `sleep`.
- Every test has an id (`AUTH-001`, `TEN-001`, `FIN-002`, …) used in the report and in defect references.
- Every new endpoint gets: happy path, validation failure, permission denied, cross-tenant access.
- Never weaken an assertion or skip a test to get green; record the defect instead.
- Status vocabulary: written / executed / passed / failed / not tested.

Environment: `TEST_DATABASE_OWNER_URL` (superuser on a disposable server). Test databases `veyra_sales_*test` are dropped and recreated each run.

## Running the browser tests

`cd apps/web && npx playwright test --trace off`. The config starts the API and the web app itself. It uses the installed Chrome channel by default; set `PLAYWRIGHT_EXECUTABLE_PATH` to use another Chromium binary (for example `/opt/pw-browsers/chromium` in cloud sandboxes). The API started for these tests sets `RATE_LIMIT_PER_MINUTE=5000`, because every browser test comes from one IP; production keeps the default limit. Tests that back-date documents compute dates in the organization's time zone (Asia/Kolkata for the India suite), as the API does.
