# CRM module

Companies (customer accounts), addresses, contacts, leads, pipelines and stages, deals, activities
and notes, tags, CSV import/export and the Customer 360 overview.

- Public API: `index.ts`. Other modules import only from there.
- Every service method runs in `withTenant` and checks permissions with record scope
  (`application/common.ts`: `ownersFor`, `assertReadable` = 404, `assertWritable` = 403).
- Writes record an audit entry and, for business events, an outbox event in the same transaction.
- The default pipeline is seeded when an organization is created, through the
  `TenantInitializer` hook of the organization module (`seedDefaultPipeline`).
- Money (deal value, credit limit) is a decimal string end to end; sums come from PostgreSQL NUMERIC.

Tests: `apps/api/test/crm.test.ts`, `database/tests/crm-schema.test.ts`, `apps/web/tests/crm.spec.ts`.
