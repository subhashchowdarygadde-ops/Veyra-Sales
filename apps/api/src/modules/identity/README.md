# Module: identity

Users and sessions, behind the `AuthProvider` adapter so VEYRA Hub's central identity can replace local login later.

- **Tables:** users, sessions (global, not tenant-owned).
- **Endpoints:** `/auth/signup`, `/auth/login`, `/auth/logout`, `/me`.
- **Depends on:** nothing. **Used by:** organization (invitations create users and sessions).
- **Tests:** apps/api/test/platform.test.ts (AUTH-*).
