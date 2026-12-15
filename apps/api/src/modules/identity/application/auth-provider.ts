import type { Principal } from "../../../shared/context.js";

/**
 * Authentication adapter (docs/integration-contracts/authentication-contract.md).
 *
 * VEYRA Sales ships `LocalAuthProvider` (email + password, server-side sessions). When VEYRA Hub
 * provides central identity, an `OidcAuthProvider` implementing this same interface replaces it;
 * nothing else in the codebase depends on how a principal was authenticated.
 */
export interface AuthProvider {
  /** Resolve the caller from a session token (cookie) or return null. */
  authenticate(sessionToken: string | undefined): Promise<Principal | null>;
  /** Verify credentials and open a session. Returns the session token to place in a cookie. */
  login(input: {
    email: string;
    password: string;
    ip: string | null;
    userAgent: string | null;
  }): Promise<{ token: string; principal: Principal }>;
  logout(sessionId: string): Promise<void>;
}
