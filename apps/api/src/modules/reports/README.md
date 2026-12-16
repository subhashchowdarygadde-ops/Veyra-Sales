# Reports module

The 12 reports of spec Module N (ADR-0010): lead source, lead conversion, pipeline, win/loss, sales performance, quotation conversion, invoice register, payment register, outstanding receivables, ageing, customer revenue and recurring billing.

- Public API: `index.ts` (`ReportService`, `REPORTS`, `reportCsv`, `reportRoutes`). It reads through CRM's record-scope helpers, billing's `ReceivablesService` and subscription's `schedule` helpers. Nothing depends on it except `app.ts`.
- `application/report-service.ts`:
  - `catalogue` lists the reports with `available` for the caller.
  - `run` checks permissions, settles the period in the organization's timezone and calls one private method per report key. Each method returns columns, rows and totals per currency.
  - `exportCsv` runs the report and writes the `report.exported` audit entry.
- `presentation/routes.ts`: `GET /reports` and `GET /reports/{key}?from&to&owner_member_id&company_id&currency&status&group_by&pipeline_id&format=json|csv`.
- Rules that must not be broken:
  - Never add amounts of different currencies.
  - Always apply the caller's record scope (`scope()`).
  - Money stays a decimal string, rounded to the currency's minor units.
  - Every CSV export is audited.

Tests: `apps/api/test/reports.test.ts` (RPT-*), `apps/web/tests/reports.spec.ts` (E2E-RPT-001).
