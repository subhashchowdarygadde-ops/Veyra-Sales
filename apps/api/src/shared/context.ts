/**
 * The authenticated caller, resolved by the auth adapter (modules/identity) for every request.
 * Shapes follow docs/integration-contracts/authentication-contract.md.
 */
export interface Principal {
  principalType: "user";
  userId: string;
  sessionId: string;
  email: string;
  name: string;
  /** Active organization for this session, null until the user picks or creates one. */
  orgId: string | null;
  /** organization_members.id of the user in the active organization. */
  memberId: string | null;
}

/** Context for one tenant-scoped request, passed to application services. */
export interface RequestContext {
  orgId: string;
  userId: string;
  memberId: string;
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}
