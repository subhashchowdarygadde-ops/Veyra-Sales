# ADR-0014: Session limits, account lockout and password self-service

Status: Accepted (Phase 7b, 16 Dec 2026)

## Context

The Phase 7b security review (`docs/security/SECURITY_REVIEW.md`) found that staff sessions had no idle limit, that one account could be guessed at without limit from many addresses, and that users could neither change nor recover a password. The authentication contract requires idle and absolute timeouts and lockout.

## Decision

1. **Idle limit.** A staff session with no request for `SESSION_IDLE_MINUTES` (default 60) is revoked on its next use. The absolute limit (`SESSION_TTL_HOURS`) is unchanged. The customer portal keeps its own 60-minute idle limit.
2. **Per-account lockout.** Wrong passwords are counted on the user. At `LOGIN_LOCKOUT_THRESHOLD` (default 10) in a row, sign-in to that account is refused for `LOGIN_LOCKOUT_MINUTES` (default 15) whatever the password, with the same answer as a wrong password, and the owner gets an email. A successful sign-in or a password reset clears the count. The attempt is recorded in its own transaction so the count survives the failed request.
3. **Change password** (`POST /auth/password`): needs the current password; ends every other session of the user.
4. **Reset password** (`POST /auth/password-reset/request`, `POST /auth/password-reset`): a one-time link emailed to active accounts with a password. Same answer for any address; at most 3 links per account in 15 minutes; only the SHA-256 hash of the token is stored; the link expires after `PASSWORD_RESET_TTL_MINUTES` (default 30) and works once (database trigger); using it spends every open link of the account and ends every session. The token travels in the URL fragment.
5. **System emails.** Password and lockout emails belong to no organization. They use the existing email queue and worker with `organization_id` NULL: row-level security already hides such rows from every tenant, and only the SECURITY DEFINER function `app_queue_system_email` can insert them. The sender name is "VEYRA Sales".
6. **Production start-up checks** refuse non-https public URLs and weak session secrets.

## Consequences

- Users who never created or joined an organization can also reset their password, because system emails need no organization.
- A person who knows a user's email can pause that account for 15 minutes at a time; the owner is told, and a reset clears it. Accepted as the usual trade-off.
- Global identity events (lockout, password change, reset) are not in the tenant audit log, which is per organization. Password changes are logged by the API; lockouts are visible to the user by email.
