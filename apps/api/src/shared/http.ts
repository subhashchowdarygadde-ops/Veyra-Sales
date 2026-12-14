import type { FastifyReply, FastifyRequest } from "fastify";
import type { Principal, RequestContext } from "./context.js";
import { AppError } from "./errors.js";

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal | null;
  }
}

export const SESSION_COOKIE = "veyra_session";
export const CSRF_COOKIE = "veyra_csrf";
export const CSRF_HEADER = "x-csrf-token";

/** Success envelope: { data, meta: { request_id } }. */
export function ok<T>(req: FastifyRequest, data: T, meta: Record<string, unknown> = {}) {
  return { data, meta: { request_id: req.id, ...meta } };
}

export function requireUser(req: FastifyRequest): Principal {
  if (!req.principal) throw new AppError("unauthenticated", "Sign in to continue");
  return req.principal;
}

/** The caller must be signed in and have an active organization selected. */
export function requireTenant(req: FastifyRequest): RequestContext {
  const p = requireUser(req);
  if (!p.orgId || !p.memberId) throw new AppError("forbidden", "Select or create an organization first");
  return {
    orgId: p.orgId,
    userId: p.userId,
    memberId: p.memberId,
    requestId: req.id,
    ip: req.ip ?? null,
    userAgent: req.headers["user-agent"] ?? null,
  };
}

export function clientInfo(req: FastifyRequest) {
  return { ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null };
}

export interface SessionCookieOptions {
  secure: boolean;
  ttlHours: number;
}

export function setSessionCookies(
  reply: FastifyReply,
  token: string,
  csrfToken: string,
  opts: SessionCookieOptions,
) {
  const maxAge = Math.floor(opts.ttlHours * 3600);
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: opts.secure,
    signed: true,
    maxAge,
  });
  // Readable by the web app, echoed back in the X-CSRF-Token header (double-submit pattern).
  reply.setCookie(CSRF_COOKIE, csrfToken, {
    path: "/",
    httpOnly: false,
    sameSite: "lax",
    secure: opts.secure,
    maxAge,
  });
}

export function clearSessionCookies(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
  reply.clearCookie(CSRF_COOKIE, { path: "/" });
}
