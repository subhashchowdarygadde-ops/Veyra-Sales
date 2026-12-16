# Portal module

Customer portal (ADR-0009, migration `0008_portal`): a seller's customer contacts sign in with one-time email links and see their own invoices, quotations, payments, credit notes and statement.

- Public API: `index.ts`. Depends on `billing` (invoice, payment, credit note and statement `portal*` methods, PDFs, email queue), `sales` (quotation `portal*` methods and PDF), `crm` (phone validation) and `organization` (permissions). Nothing depends on it except `app.ts`.
- `application/portal-auth-service.ts`:
  - Staff: `list`, `invite` (also resends), `revoke` (ends every session).
  - Customer: `requestLink` (same answer for any address, 3 links per 15 minutes), `signIn` (uses a link once, starts a session), `authenticate` (12-hour lifetime, 60-minute idle limit, access still active), `signOut`.
- `application/portal-service.ts`: what a signed-in customer sees and does. Every method runs in one tenant transaction and filters to the contact's company.
- `presentation/routes.ts`: `portalRoutes` under `/portal/*` resolve the `veyra_portal` cookie (path `/api/v1/portal`) and check the `veyra_portal_csrf` double-submit value; `app.ts` skips staff authentication for these paths. `portalAccessRoutes` are staff routes.
- Rules that must not be broken: only token hashes are stored; a link works once; drafts, void documents and other customers' documents answer 404; a portal session never reaches staff routes and the reverse; the customer may edit only name, phone and job title; payments are recorded only from the gateway's verified state.

Tests: `apps/api/test/portal.test.ts`, `database/tests/portal-schema.test.ts`, `apps/web/tests/portal.spec.ts`.
