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
  /** Empty for system actors (gateway webhooks, background jobs). */
  userId: string;
  /** Who is acting. Defaults to "user"; webhooks and jobs act as "system". */
  actorType?: "user" | "system";
  memberId: string;
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

/** Context for work done by VEYRA Sales itself (verified gateway webhooks, background jobs). */
export function systemContext(orgId: string, requestId: string): RequestContext {
  return { orgId, userId: "", memberId: "", actorType: "system", requestId, ip: null, userAgent: null };
}

/** users.id of the actor, or null for system work. */
export function actorUserId(ctx: Pick<RequestContext, "userId">): string | null {
  return ctx.userId || null;
}
