# ADR-0010: Reports

Status: Accepted (16 Dec 2026), Phase 6a.

## Context

Spec Module N asks for these reports: lead source, lead conversion, sales pipeline, deal win/loss, sales performance, quotation conversion, invoice register, payment register, outstanding receivables, ageing, customer revenue and recurring billing. Each needs filters, date ranges and export. The rules from earlier phases still apply: money is decimal, currencies are never added together, users see only the records their role allows, and data that leaves the app is audited.

## Decisions

1. **One module, one shape.** `modules/reports` returns every report in the same shape: `columns` (key, label, type: text, number, money, percent, date or currency), `rows`, `totals`, `period`, an optional `link` (row key plus a path such as `/invoices/{id}`) and `notes`. The web app has one generic viewer, so adding a report needs no new screen.

2. **Computed from stored documents.** Reports are hand-written SQL over the live tables, inside the caller's tenant transaction with row-level security. There are no summary tables or caches, so a figure always matches the documents behind it. Money is summed by PostgreSQL `NUMERIC`, then rounded to the currency's minor units with `@veyra-sales/money`. Percentages are decimal strings with one decimal place.

3. **Totals per currency.** Every row that holds money has a currency, and totals are one row per currency. No exchange rates are applied.

4. **Permissions and record scope.** Every report needs `report:read` plus read access to its data. Lead reports need `lead:read`, deal reports `deal:read`, quotations `quotation:read`, the invoice register and recurring billing `invoice:read`, payments `payment:read`, and receivables, ageing and customer revenue `receivable:read`. Rows are limited by the caller's own, team or all scope through the same `ownersFor` and `ownerFilter` helpers the lists use. Sales performance leaves out quotation and invoice figures when the caller cannot read them, and says so in `notes`. `GET /reports` lists every report with `available` for the caller.

5. **Dates.** `from` and `to` are calendar dates. The default is the 1st of the current month to today. Timestamps such as created, converted, won and decided are compared to the period in the **organization's timezone**. Document dates such as issue and payment dates are compared as dates. The pipeline is a snapshot of today. Receivables and ageing are "as of" the `to` date and reuse the receivables service, so they match the Receivables screen.

6. **Definitions** (also in each report's `description`):
   - Lead conversion rate = converted ÷ leads created in the period.
   - Pipeline weighted value = value × stage probability.
   - Deal win rate = won ÷ (won + lost), by the date the deal was closed.
   - Quotation win rate = accepted ÷ (accepted + rejected + expired). A sent quotation past its validity counts as expired.
   - Customer revenue: net revenue = invoice taxable value minus credit note taxable value. Collected = payments less refunds.
   - Monthly recurring amount = each active or past-due subscription's or schedule's amount before tax, converted to a month (a year ÷ 12, a week × 52 ÷ 12, a day × 365 ÷ 12) and divided by the interval count. Trials and paused ones are not counted.
   - Void invoices and reversed payments are listed in the registers but not totalled.

7. **CSV export.** `format=csv` returns the rows and then the totals, with the column labels as headers. It uses the same CSV writer as the CRM export (UTF-8 BOM, protection against formula injection). Each export writes a `report.exported` audit entry with the report, period, filters and row count.

## Consequences

- Reports are as current as the data, and on large organizations they will be slower than pre-aggregated tables. If that becomes a problem, Phase 7 can add indexes or materialized views behind the same API.
- No charts yet. The dashboard (Phase 6b) adds visual summaries.
- There are no scheduled or emailed reports yet (Phase 6c automation).
