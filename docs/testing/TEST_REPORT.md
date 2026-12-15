# Test Report

Execution date: 14 Dec 2026 · Environment: Linux, Node 22, PostgreSQL 16.15 (local server; CI uses the `postgres:16` service container) · Commit: Phase 1 branch `phase-1-platform`.

**Summary: 61 written · 61 executed · 61 passed · 0 failed** (59 unit/database/API + 2 end-to-end in Chrome). No tests skipped.

Financial verification: `FIN-010` compares the calculation engine with an independent integer-only (BigInt paise) implementation on 3,000 seeded random documents; `FIN-001…006` use hand-computed expected values with the working in comments.

Not yet covered (planned): performance tests (k6), concurrency tests for numbering/allocations (Phase 4), the brief's critical scenarios 1–10 (as their modules land).

| File | Test | Result |
|---|---|---|
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-001 signs up, sets session + CSRF cookies and returns /me | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-002 rejects a duplicate email (case-insensitive) | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-003 validates input with field-level errors | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-004 logs in only with the right password and does not reveal which part was wrong | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-005 logout revokes the session server-side | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-006 sessions expire | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-007 rejects state-changing requests without the CSRF token | Pass |
| `apps/api/test/platform.test.ts` | authentication (AUTH) > AUTH-008 rate-limits login attempts | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-001 onboarding creates the org, seeds 7 system roles and makes the creator owner | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-002 rejects a taken slug | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-003 updates the profile with validation and audits the change | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-004 custom roles can be created; system roles cannot be edited | Pass |
| `apps/api/test/platform.test.ts` | organizations and roles (ORG) > ORG-005 validates GSTINs and makes the first registration the default | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > MEM-001 invitation accept creates an account and membership; tokens are single-use | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > MEM-002 expired invitations cannot be accepted | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > AUTHZ-001 a sales rep cannot administer the organization | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > AUTHZ-002 owner access is protected: admins cannot change owners, the last owner stays | Pass |
| `apps/api/test/platform.test.ts` | members, invitations and permissions (MEM / AUTHZ) > AUTHZ-003 role changes take effect on the next request | Pass |
| `apps/api/test/platform.test.ts` | tenant isolation through the API (TEN) > TEN-001 a user of org B cannot see or touch org A through ids, sessions or payloads | Pass |
| `apps/api/test/platform.test.ts` | tenant isolation through the API (TEN) > TEN-002 a member of two orgs sees each org's data only while it is active | Pass |
| `apps/api/test/platform.test.ts` | audit and API conventions (AUD / API) > AUD-001 records onboarding and membership events with pagination | Pass |
| `apps/api/test/platform.test.ts` | audit and API conventions (AUD / API) > API-001 uses the standard error envelope for unknown routes and unauthenticated calls | Pass |
| `apps/api/test/platform.test.ts` | audit and API conventions (AUD / API) > API-002 publishes an OpenAPI document and health checks | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > sees no tenant rows when no tenant is set | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > sees only its own tenant's rows | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > cannot insert rows for another tenant | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > cannot update or delete another tenant's rows (zero rows affected) | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > composite foreign keys stop cross-tenant references even for the owner role | Pass |
| `database/tests/rls.test.ts` | tenant isolation via row-level security (DB-RLS-001..006) > membership lookup function returns only the given user's organizations | Pass |
| `database/tests/rls.test.ts` | audit log is append-only (DB-AUD-001) > the app role cannot update or delete audit rows | Pass |
| `database/tests/rls.test.ts` | audit log is append-only (DB-AUD-001) > even the owner role is blocked by the trigger | Pass |
| `database/tests/rls.test.ts` | constraints (DB-CON-001) > rejects a GSTIN whose state code differs from the registration state | Pass |
| `database/tests/rls.test.ts` | migrations (DB-MIG-001) > round-trips down and up on a fresh database | Pass |
| `packages/money/test/document.reference.test.ts` | calculateDocument vs integer reference implementation > matches on 3,000 random tax-exclusive documents | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > intra-state with line discount, fractional quantity and round-off (FIN-001) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > inter-state IGST with a fixed document discount allocated by largest remainder (FIN-002) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > percent document discount stacks after line discount (FIN-003) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-exclusive > supports zero-tax lines and cess (FIN-004) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-inclusive > back-calculates an exact taxable value (FIN-005) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: tax-inclusive > absorbs a rounding residual so the line still equals the inclusive price (FIN-006) | Pass |
| `packages/money/test/document.test.ts` | calculateDocument: validation > rejects floats, empty documents and invalid discounts (FIN-007) | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > splits intra-state supply into CGST + SGST | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > uses IGST for inter-state supply | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > uses UTGST inside a union territory without legislature | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > uses SGST in Delhi and Puducherry (UTs with legislature) | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > treats SEZ with payment as IGST even within the same state, and LUT as zero tax | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | resolveGstComponents (GST-001..006) > rejects unknown state codes and negative rates | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | validateGstin (GST-010) > accepts a structurally valid GSTIN and returns its state code | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | validateGstin (GST-010) > accepts the widely published sample GSTIN 27AAPFU0939F1ZV | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | validateGstin (GST-010) > rejects bad format, state code and checksum | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | allocateProRata (FIN-020) > allocates exactly with largest remainder and deterministic ties | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | allocateProRata (FIN-020) > sums to the total for awkward weights | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > computes balance due from allocations and credits | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > refuses over-settlement | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > derives stored status from balance | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > treats a partially paid invoice past due as overdue while keeping its balance | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | balances and status (FIN-030..033) > buckets ageing | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | numbering (NUM-001..003) > computes Indian financial years | Pass |
| `packages/money/test/gst-balance-numbering.test.ts` | numbering (NUM-001..003) > formats numbers within 16 characters of allowed characters | Pass |
| `apps/web/tests/platform.spec.ts` | E2E-001 owner onboards, adds a GSTIN, invites a rep; the rep sees a restricted workspace | Pass |
| `apps/web/tests/platform.spec.ts` | E2E-002 signed-out users are sent to login, and bad credentials show one generic error | Pass |
