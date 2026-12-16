# Module: identity

Users and sessions, behind the `AuthProvider` adapter so VEYRA Hub's central identity can replace local login later.

- **Tables:** users, sessions, password_resets (global, not tenant-owned).
- **Endpoints:** `/auth/signup`, `/auth/login`, `/auth/logout`, `/auth/password`, `/auth/password-reset/request`, `/auth/password-reset`, `/me`.
- **Session rules (ADR-0014):** 12-hour absolute and 60-minute idle limit; sign-in pauses for 15 minutes after 10 wrong passwords in a row; password change ends other sessions, reset ends all. `PasswordService` sends reset and lockout emails as system emails.
- **Depends on:** nothing. **Used by:** organization (invitations create users and sessions).
- **Tests:** apps/api/test/platform.test.ts (AUTH-_), apps/api/test/security.test.ts (SEC-_), E2E-SEC-001.
