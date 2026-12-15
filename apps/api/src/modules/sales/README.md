# Sales module

Deal products, quotations (versions, PDF, customer link), sales orders, sales settings and the sales report.

- Public API: `index.ts`.
- `document-builder.ts` turns lines and header into a priced document using `packages/money`; quotations, previews, invoices and credit notes share it.
- A version is locked when sent. `revise` creates a new draft version; old versions stay readable and their PDFs are rendered from the stored snapshot.
- "Expired" is derived from `valid_until` in the organization's timezone, never stored.
- The customer link token is random, stored only as a SHA-256 hash, rate limited and expires 30 days after validity ends.
- Emails are written to `email_messages` with status `queued` and delivered by the email worker (`shared/email.ts`) when SMTP is configured.
- Every change writes an audit entry and a `document_events` row.

Tests: `apps/api/test/sales.test.ts`, `apps/web/tests/sales.spec.ts`.
