# Authentication Contract (v0.1)

**Target state:** VEYRA Hub is an OpenID Connect provider. Apps are OIDC relying parties (authorization code + PKCE). A signed-in Hub user can open any entitled app without signing in again.

**Interim state (before Hub):** each app implements authentication behind an adapter interface so that switching to Hub is a configuration change, not a rewrite:

```
interface AuthProvider {
  authenticate(request): Promise<Principal | null>   // session cookie, bearer token or API key
  startLogin(params): Redirect | Challenge
  completeLogin(params): Session
  logout(session): void
}
Principal = { principalType: 'user'|'service'|'api_key', userId?, orgId, sessionId?, scopes[] }
```

**Requirements for all apps**
- Browser sessions: HTTP-only, Secure, SameSite=Lax cookies; CSRF protection on state-changing requests; idle and absolute timeouts.
- Passwords (where local): Argon2id or bcrypt (cost ≥ 12); breached-password check; rate limiting and lockout.
- Tokens: JWT access tokens ≤ 15 minutes, signed RS256/ES256, validated against `iss`, `aud`, `exp`; refresh tokens rotated.
- Service-to-service: OAuth2 client credentials (Hub-issued) or HMAC-signed requests; mTLS optional.
- API keys: shown once, stored hashed, scoped to org and permissions, revocable, audited.
- Customer-portal (external customers) uses a **separate realm**: never the same session as staff users.
