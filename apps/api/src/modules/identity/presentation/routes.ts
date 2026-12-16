import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  clearSessionCookies,
  clientInfo,
  ok,
  requireUser,
  setSessionCookies,
  type SessionCookieOptions,
} from "../../../shared/http.js";
import { newToken } from "../../../shared/ids.js";
import type { AuthProvider } from "../application/auth-provider.js";
import type { IdentityService } from "../application/identity-service.js";
import type { PasswordService } from "../application/password-service.js";

export const Email = z.string().trim().toLowerCase().email().max(254);
// NIST SP 800-63B: length over composition rules. 12+ chars, max 128 to bound hashing cost.
export const Password = z.string().min(12, "Use at least 12 characters").max(128);
export const PersonName = z.string().trim().min(1).max(200);

export interface IdentityRouteDeps {
  auth: AuthProvider;
  identity: IdentityService;
  passwords: PasswordService;
  cookies: SessionCookieOptions;
  authRateLimit: number;
}

export const identityRoutes: FastifyPluginAsync<IdentityRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authLimit = { rateLimit: { max: deps.authRateLimit, timeWindow: "1 minute" } };

  r.post(
    "/auth/signup",
    {
      config: authLimit,
      schema: { tags: ["auth"], body: z.object({ email: Email, name: PersonName, password: Password }) },
    },
    async (req, reply) => {
      const { userId, token } = await deps.identity.signUp({ ...req.body, ...clientInfo(req) });
      setSessionCookies(reply, token, newToken(), deps.cookies);
      reply.code(201);
      return ok(req, { user: { id: userId, email: req.body.email, name: req.body.name }, organizations: [] });
    },
  );

  r.post(
    "/auth/login",
    {
      config: authLimit,
      schema: { tags: ["auth"], body: z.object({ email: Email, password: z.string().min(1).max(128) }) },
    },
    async (req, reply) => {
      const { token, principal } = await deps.auth.login({ ...req.body, ...clientInfo(req) });
      setSessionCookies(reply, token, newToken(), deps.cookies);
      return ok(req, {
        user: { id: principal.userId, email: principal.email, name: principal.name },
        active_organization_id: principal.orgId,
      });
    },
  );

  r.post("/auth/logout", { schema: { tags: ["auth"] } }, async (req, reply) => {
    const p = requireUser(req);
    await deps.auth.logout(p.sessionId);
    clearSessionCookies(reply);
    return ok(req, { signed_out: true });
  });

  // ---- passwords (ADR-0014)
  r.post(
    "/auth/password",
    {
      config: authLimit,
      schema: {
        tags: ["auth"],
        body: z.object({ current_password: z.string().min(1).max(128), new_password: Password }).strict(),
      },
    },
    async (req) => {
      const p = requireUser(req);
      const result = await deps.passwords.change(
        p.userId,
        p.sessionId,
        req.body.current_password,
        req.body.new_password,
      );
      req.log.info({ userId: p.userId }, "password changed");
      return ok(req, { changed: true, ...result });
    },
  );

  r.post(
    "/auth/password-reset/request",
    { config: authLimit, schema: { tags: ["auth"], body: z.object({ email: Email }).strict() } },
    async (req, reply) => {
      await deps.passwords.requestReset(req.body.email, clientInfo(req).ip);
      // The same answer whether or not the email has an account.
      return reply.code(202).send(ok(req, { sent: true }));
    },
  );

  r.post(
    "/auth/password-reset",
    {
      config: authLimit,
      schema: {
        tags: ["auth"],
        body: z.object({ token: z.string().min(20).max(200), new_password: Password }).strict(),
      },
    },
    async (req, reply) => {
      await deps.passwords.reset(req.body.token, req.body.new_password);
      clearSessionCookies(reply);
      return ok(req, { reset: true });
    },
  );

  r.get("/me", { schema: { tags: ["auth"] } }, async (req) => {
    const p = requireUser(req);
    const memberships = await deps.identity.memberships(p.userId);
    return ok(req, {
      user: { id: p.userId, email: p.email, name: p.name },
      active_organization_id: p.orgId,
      organizations: memberships
        .filter((m) => m.member_status === "active" && m.org_status === "active")
        .map((m) => ({ id: m.organization_id, slug: m.slug, display_name: m.display_name })),
    });
  });
};
