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

## Online payments (Phase 5a Stripe, 5b Razorpay)

- Gateway secret keys and webhook secrets are encrypted at rest with AES-256-GCM; the key (`GATEWAY_SECRETS_KEY`) is held outside the database. Ciphertext is bound to its organization. Keys are verified before storage, never returned by the API and redacted from audit entries.
- Card details never reach VEYRA Sales: customers pay on the gateway's hosted page.
- Webhooks are authenticated by HMAC over the raw body (Stripe: with a 5-minute tolerance; Razorpay signs no timestamp, so replays are absorbed by the event-id inbox and the read-back), stored once per event id, and only trigger a read-back from the gateway; they cannot set amounts or statuses directly. Unknown endpoints return 404; bad signatures 400 and nothing is stored.
- A payment is never recorded from a browser redirect.
- Gateway API base URLs cannot be overridden in production.

## Customer portal (Phase 5d, ADR-0009)

- Customers never get a password. Access is by one-time links (invitation 7 days, sign-in 15 minutes) whose SHA-256 hash only is stored; a used link cannot be used again (database trigger).
- Asking for a sign-in link answers the same for any address (no customer enumeration) and is limited to 3 links per access per 15 minutes, plus the per-IP sign-in limit.
- Portal sessions are separate from staff sessions: own `HttpOnly`, signed cookie scoped to `/api/v1/portal`, own double-submit CSRF cookie, 12-hour lifetime and 60-minute idle limit, ended at once when the seller revokes access. Staff authentication is not evaluated on portal routes.
- Every portal query runs under row-level security for the seller's organization and is filtered to the contact's company; drafts, void documents and other customers' documents answer 404.
- The customer may change only their name, phone and job title. Every portal action is audited with actor `portal_customer`, IP and user agent.
- Online payment from the portal uses the same verified gateway flow; nothing is recorded from the browser.

## Known gaps / planned

- Email verification and password reset need the email provider (Phase 4/6).
- MFA (TOTP) planned before production.
- Invitation links are returned to the inviter until email delivery exists.
- `users` and `sessions` are global tables readable by the app role (needed for login); access is only by exact token hash/email/id. Consider moving to SECURITY DEFINER accessors.
- Threat model and OWASP ASVS L2 review scheduled for Phase 7. No independent penetration test yet.

## Security review and hardening (Phase 7b, ADR-0014)

The full review, with what was checked and what remains, is in `docs/security/SECURITY_REVIEW.md`. Changes:

- Staff sessions end after 60 minutes without a request (`SESSION_IDLE_MINUTES`), on top of the 12-hour absolute limit.
- After 10 wrong passwords in a row (`LOGIN_LOCKOUT_THRESHOLD`) an account refuses sign-in for 15 minutes (`LOGIN_LOCKOUT_MINUTES`) with the usual generic answer, and its owner is emailed.
- Users can change their password (current password required; other sessions end) and reset a forgotten one by a one-time emailed link (hashed, 30 minutes, single use, no account enumeration, 3 per 15 minutes; all sessions end).
- Password and lockout emails are system emails that no organization can read.
- Web pages send a Content Security Policy, Cross-Origin-Opener-Policy and, in production, HSTS.
- Production refuses plain-http public URLs and short or repetitive session secrets.
- Whole-schema tests (DB-SEC-*) fail if any table lacks forced row-level security, if the app role gains rights, or if a SECURITY DEFINER function is unpinned or public.
