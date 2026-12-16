# Billing module

Invoices, payments received, credit notes, receivables (ageing and statements), payment reminders, billing settings and the customer invoice link.

- Public API: `index.ts`. Depends on `sales` (document builder, PDF renderer, numbering) and `organization` (permissions); nothing depends on billing except `app.ts` and `jobs.ts`.
- `invoice-service.ts`: drafts, from sales order or accepted quotation, issue (numbering, date and Rule 46(e) checks), send, remind, void, duplicate/replacement, customer link.
- `payment-service.ts`: record (idempotent), allocate, reverse, refund. `allocateToInvoices` is shared with credit notes; `recordPaymentTx` is used by the gateway module to record verified online payments as the system.
- `credit-note-service.ts`: creditable amounts per line, create, issue (applies to the invoice by default), apply, refund, void. Tax comes from `packages/money` `calculateCreditNote`.
- `billing-common.ts`: `settleInvoice` recomputes an invoice's paid, credited, balance and status from the ledger in the same transaction; `lockInvoices` locks in id order.
- `receivables-service.ts`: ageing and statements as of a date, from ledger dates.
- `reminder-service.ts`: daily scheduled reminders; `jobs.ts` runs it and the email worker when `JOBS_ENABLED=true`. It skips invoices raised by a subscription with dunning retry days, because the subscription's dunning sends those requests (ADR-0008).
- `createDraftInTx`, `previewInTx` and `issueDraftInTx` let the subscription module raise and issue invoices inside its own transaction, as the system actor.
- Rules that must not be broken: issued documents are immutable (DB triggers); the ledger is append-only (reversals stamp dates); "overdue" is derived, never stored; money is decimal strings end to end.

- Customer portal (ADR-0009): `portalView`, `portalPdfData` and `portalPayLink` on invoices, `portalReceiptData` on payments, `portalPdfData` on credit notes and `portalStatement` on receivables take the customer's company id, check it, and run in the portal's transaction. `renderReceiptPdf` prints payment receipts (also `GET /payments/{id}/receipt.pdf`).

Tests: `apps/api/test/billing.test.ts`, `database/tests/billing-schema.test.ts`, `packages/money/test/credit.test.ts`, `apps/web/tests/billing.spec.ts`.
