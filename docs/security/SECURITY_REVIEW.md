# VEYRA Sales security review (Phase 7b)

Review date: 16 Dec 2026 · Branch: `phase-7b-security` · Reviewer: the development team (internal review, not an external penetration test)

This is a review of the code and configuration in this repository against the security requirements of the product specification, `docs/integration-contracts/authentication-contract.md` and the OWASP ASVS areas that apply to a multi-tenant web application. It is not a certification and makes no compliance claim. An independent penetration test before production launch is still recommended.

## Method

Each area was checked by reading the code and, where possible, by a test that runs against a real PostgreSQL database and the real HTTP API, so that the finding stays checked after this review. "No issue found" means the check below found nothing; it does not prove the absence of defects.

## Findings

| # | Area | What was checked | Result | Fix and evidence |
|---|---|---|---|---|
| 1 | Session lifetime | Staff sessions: absolute and idle limits | **Issue (medium).** Only an absolute 12-hour limit; the authentication contract requires an idle limit too (the customer portal already had one). | Fixed: a staff session with no request for `SESSION_IDLE_MINUTES` (default 60) is ended and revoked. SEC-002. |
| 2 | Password guessing | Per-account protection | **Issue (medium).** Only a per-IP limit (10 sign-ins a minute), so guesses spread over many addresses were unlimited for one account; the contract requires lockout. | Fixed: after `LOGIN_LOCKOUT_THRESHOLD` (default 10) wrong passwords in a row, the account refuses sign-in for `LOGIN_LOCKOUT_MINUTES` (default 15), with the same answer as a wrong password, and its owner is emailed. SEC-001. |
| 3 | Password management | Change and recovery | **Issue (high).** No way to change a password, and no recovery: a leaked password could not be replaced by its owner, and a forgotten one locked the user out for good. | Fixed: change password (needs the current one; ends every other session) and reset by emailed one-time link (hash stored, 30 minutes, works once, same answer for unknown addresses, at most 3 links per 15 minutes, ends every session). The link carries the token in the URL fragment, which browsers do not send to servers or in Referer headers. SEC-003, SEC-004, SEC-005, E2E-SEC-001. |
| 4 | Browser protections | Headers on the web app | **Issue (medium).** No Content Security Policy and no HSTS on web pages (the API had Helmet's headers, but browsers load the pages from the web app). | Fixed: CSP (`default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), Cross-Origin-Opener-Policy, and HSTS (two years) in production builds. Every browser test runs under this CSP; E2E-SEC-001 checks the headers. Remaining: scripts still need `'unsafe-inline'` (see Limitations). |
| 5 | Production configuration | Start-up checks | **Issue (low).** Production accepted `http://` public URLs (Secure cookies would then fail and emailed links travel in clear) and any 32-character session secret, e.g. 32 identical characters. | Fixed: production refuses non-https `WEB_PUBLIC_URL` and `API_PUBLIC_URL`, and session secrets shorter than 48 characters or with fewer than 16 distinct characters. SEC-006. |
| 6 | Anonymous requests | Signed-in routes | **Improved in 7a.** Anonymous calls to signed-in routes were validated before being refused. | Since Phase 7a they are refused with 401 before the body is read. API-OAS-002 checks every such route. |
| 7 | SQL injection | Every SQL string in the API | No issue found. All values are bound parameters. Every place that builds SQL text inserts only constants, column lists or placeholder numbers chosen in code, never request data. | Reviewed by reading each interpolation. |
| 8 | Tenant isolation | Row-level security, app role | No issue found. Every tenant table has forced RLS with a policy; the app role is not a superuser, cannot bypass RLS, create objects, or delete identity or audit records; every SECURITY DEFINER function pins its `search_path` and is not executable by PUBLIC. | New whole-schema tests DB-SEC-001..003, which also cover future migrations. Existing per-table tests and cross-tenant API tests unchanged. |
| 9 | Authorization | Server-side checks, record scope | No issue found. Every service checks permissions and own/team/all scope on the server; filters cannot widen scope. | Existing API tests per module (e.g. DSH-002, RPT, CRM scope tests). |
| 10 | CSRF | State-changing requests | No issue found. Double-submit token on every unsafe method with a staff or portal session; SameSite=Lax cookies. | Existing PLT tests. |
| 11 | Cookies | Flags | No issue found. Session cookies are signed, HttpOnly, SameSite=Lax, Secure in production; the portal cookie is scoped to `/api/v1/portal`. | `apps/api/src/shared/http.ts`. |
| 12 | CSV exports | Formula injection | No issue found. Cells starting with `=`, `+`, `-`, `@`, tab or carriage return are neutralised (plain numbers excepted). | `crm/application/csv.ts`, export tests. |
| 13 | Payments | Secrets, webhooks, verification | No issue found. Gateway keys encrypted at rest (AES-256-GCM), never returned; webhooks verified by HMAC and only trigger a read-back from the gateway; nothing is recorded from a browser redirect. | ADR-0007, payment test suites. |
| 14 | Errors and logs | Information leakage | No issue found. One error envelope; internal errors return a generic message; cookies and authorization headers are redacted from logs; request bodies are not logged. | `app.ts`. |
| 15 | Dependencies | Known vulnerabilities | No high or critical advisories (`pnpm audit --audit-level high`, run in CI). | CI. |
| 16 | User enumeration | Sign-in, reset, portal link | No issue found. Sign-in, password reset and portal sign-in requests answer the same for unknown and known addresses; sign-in verifies a hash even for unknown emails. Sign-up does say that an email is taken (409), which is common for sign-up and rate-limited. | SEC-001, SEC-004, portal tests. |

## Limitations and follow-ups

- **Script CSP:** Next.js inlines bootstrap scripts, so `script-src` includes `'unsafe-inline'`. Moving to per-request nonces would remove it; it needs dynamic rendering of every page and is left as a follow-up.
- **Breached-password check:** the contract asks for one. It needs an outside service (for example the k-anonymity range API of Have I Been Pwned), which the product owner has not approved; not done.
- **Multi-factor authentication:** not implemented. Recommended before production for owners and administrators.
- **Email verification at sign-up:** sign-up does not verify the email address before use. Invited users are verified by their invitation link.
- **Lockout as denial of service:** someone who knows a user's email can keep that account paused by guessing. The pause is short, the owner is told, and a password reset clears it.
- **Session listing:** users cannot yet see or end individual sessions; changing the password ends all others.
- **External test:** no penetration test or infrastructure review (AWS accounts, network, TLS) has been done; the deployment is not built yet (Phase 7c).
