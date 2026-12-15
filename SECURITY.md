# Security

## Reporting

Report vulnerabilities privately to the repository owner. Do not open public issues for security problems.

## Controls implemented (Phase 1)

| Area             | Control                                                                                                                                                                       | Where                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Tenant isolation | Transaction-scoped tenant + forced PostgreSQL RLS on every tenant table; app role cannot bypass RLS; composite FKs                                                            | `database/migrations/0001_platform.up.sql`, `apps/api/src/shared/db.ts`, ADR-0003 |
| Authentication   | Argon2id passwords (12–128 chars), timing-equalised login, server-side revocable sessions, hashed session tokens, signed HTTP-only SameSite=Lax cookies, Secure in production | `modules/identity`                                                                |
| CSRF             | Double-submit token on all unsafe methods with a session                                                                                                                      | `apps/api/src/app.ts`                                                             |
| Authorization    | Server-side permission checks in every service; record scope model; owner protections                                                                                         | `modules/organization/application/authorization.ts`                               |
| Input validation | Zod schemas on every route (strict objects for updates); DB CHECK constraints                                                                                                 | routes, migrations                                                                |
| Rate limiting    | Global per-IP limit; stricter limits on login, sign-up, invitation accept                                                                                                     | `app.ts`, identity routes                                                         |
| Headers          | Helmet defaults (HSTS, no-sniff, frame denial, etc.)                                                                                                                          | `app.ts`                                                                          |
| Errors           | Standard envelope; no stack traces or internals returned; 404 for cross-tenant ids                                                                                            | `app.ts`                                                                          |
| Audit            | Append-only audit log written in the same transaction as each change; sensitive keys masked                                                                                   | `shared/audit.ts`                                                                 |
| Secrets          | Only from environment; `.env` ignored by git; production refuses placeholder session secret                                                                                   | `config/env.ts`                                                                   |
| Logging          | Cookies and authorization headers redacted                                                                                                                                    | `app.ts`                                                                          |
| Dependencies     | `pnpm audit --audit-level high` in CI                                                                                                                                         | `.github/workflows/ci.yml`                                                        |

## Known gaps / planned

- Email verification and password reset need the email provider (Phase 4/6).
- MFA (TOTP) planned before production.
- Invitation links are returned to the inviter until email delivery exists.
- `users` and `sessions` are global tables readable by the app role (needed for login); access is only by exact token hash/email/id. Consider moving to SECURITY DEFINER accessors.
- Threat model and OWASP ASVS L2 review scheduled for Phase 7. No independent penetration test yet.
