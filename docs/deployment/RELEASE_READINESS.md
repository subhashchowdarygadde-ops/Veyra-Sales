# Release readiness report

Last updated: 16 December 2026 (Phase 7c).

**Verdict: not ready for production.** VEYRA Sales is functionally complete for the agreed MVP and
passes its automated tests, but it has never been deployed to AWS, and several items in the
Definition of Done can only be checked there or by people outside the team. This report says what
was verified, how, and what is still open. It does not certify production readiness.

Test evidence: docs/testing/TEST_REPORT.md. Feature status: DEVELOPMENT_PROGRESS.md.

## Definition of Done (spec, Part 16)

| # | Item | Status | Evidence, or what is missing |
|---|---|---|---|
| 1 | All agreed modules are functional | Implemented, awaiting product-owner review | Phases 1 to 6 in DEVELOPMENT_PROGRESS.md, each verified by API, database and browser tests |
| 2 | Major business workflows work end to end | Verified in the browser against the production build | E2E suite: lead to deal to quotation to order to invoice to payment, credit notes, portal, online payments against local gateway stand-ins, subscriptions, reports |
| 3 | Data persists correctly | Verified | Every test runs on real PostgreSQL 16; backup and restore drill proves every row survives (DB-BKP-001, and at volume: 136,528 rows identical) |
| 4 | Tenant isolation is verified | Verified | Forced row-level security on every tenant table (DB-SEC-001), app role cannot bypass it (DB-SEC-002), API isolation tests, isolation re-checked after restore |
| 5 | Authorization works at the backend | Verified | Permission and own/team/all scope tests in every module; security review (docs/security/SECURITY_REVIEW.md) |
| 6 | Financial calculations are verified | Verified by tests; **tax rules not yet reviewed by a chartered accountant** | 47 money-package tests; GST, VAT and US sales-tax API tests. Items marked [Verify] in docs/finance/calculation-rules-and-gst.md need professional review before invoicing real customers |
| 7 | Invoice and payment records are auditable | Verified | Append-only audit log and ledgers enforced in the database; issued invoices immutable |
| 8 | Automated tests have been executed | Verified | Full run in docs/testing/TEST_REPORT.md; CI runs lint, typecheck, all tests, audit, E2E and container smoke tests on every push |
| 9 | Critical and high-severity defects are resolved | No known open critical or high defects | Security review findings fixed in Phase 7b; `pnpm audit --audit-level high` clean. **No independent penetration test yet** |
| 10 | API documentation is complete | Verified | docs/api/openapi.json covers every route and is validated in CI (API-OAS-001/002); docs/api/API_DOCUMENTATION.md |
| 11 | Developer documentation is complete | Implemented | docs/onboarding/DEVELOPER-GUIDE.md, architecture, ADRs 0001 to 0014, module READMEs |
| 12 | Deployment procedures are documented | Implemented; **not yet exercised on AWS** | docs/deployment/DEPLOYMENT.md, PRODUCTION_CHECKLIST.md; Dockerfiles in infra/docker built and run together in CI |
| 13 | Backup and recovery have been tested | Tested on a development database; **not yet on RDS** | docs/operations/BACKUP_AND_RESTORE.md: drill tool, DB-BKP-001/002 in CI, full-volume drill. RDS point-in-time restore and the 1-hour recovery target must be measured on staging |
| 14 | Monitoring and error tracking are operational | **Not done** | The API writes structured JSON logs with request ids and has `/health/live` and `/health/ready`. No CloudWatch alarms, dashboards or error-tracking service exist yet; the provider is still to be chosen |
| 15 | Production configuration has been validated | Partly | The API refuses to start in production with unsafe settings (http URLs, weak session secret); CI starts the production images with production settings. Real AWS secrets, domains, TLS and SES have not been configured |

## Verified in Phase 7

- API and event contracts (7a): complete OpenAPI document, 31 event contracts checked on every write.
- Security review (7b): 16 areas reviewed; lockout, idle sessions, password reset and change, CSP and HSTS added.
- Performance (7c): 20 screens load-tested with a year of data for a busy organization; two database
  problems found and fixed (lead import 45 times faster, the busiest list pages up to 10 times faster).
  docs/performance/PERFORMANCE_REPORT.md. Measured on a development container, not AWS.
- Backup and restore (7c): drill tool with integrity, security and isolation checks.
- Deployment artefacts (7c): container images for the API (also the background worker), migrations
  and web app; built, migrated, started and smoke-tested together in CI.

## Cannot be validated here

These need infrastructure, credentials, external services or independent review that this project
does not have yet:

| Item | Needs |
|---|---|
| AWS environment (VPC, RDS, ECS, ALB, CloudFront, WAF, Secrets Manager, KMS) | An AWS account in ap-south-1 and infrastructure code or manual setup |
| Performance on production hardware | Staging on the same RDS and Fargate sizes |
| RDS point-in-time restore time | Staging |
| Stripe and Razorpay test mode, then live mode | The seller's own test keys (each seller pastes their own keys, as decided) |
| Email delivery through Amazon SES, bounces and complaints | A verified SES domain; bounce processing is not built |
| Tax and invoice compliance (GST, VAT, US sales tax) | Review by a chartered accountant or tax adviser for each launch country |
| Penetration test and infrastructure review | An independent tester |
| Monitoring and error tracking | A choice of provider, then setup |
| Legal documents (terms, privacy policy, data processing agreement) | The product owner and legal counsel |

## Recommended before the first paying customer

1. Provision staging in ap-south-1 following docs/deployment/PRODUCTION_CHECKLIST.md and run every
   step there, including the restore drill and the load test.
2. Set up CloudWatch alarms and an error-tracking service.
3. Run the payment checklists in Stripe and Razorpay test mode.
4. Have the tax rules marked [Verify] reviewed.
5. Add multi-factor authentication for owners and administrators.
6. Commission a penetration test against staging.
