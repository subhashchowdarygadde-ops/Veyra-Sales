import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError, forbidden } from "../../../shared/errors.js";
import {
  clientInfo,
  ok,
  requireTenant,
  requireUser,
  setSessionCookies,
  type SessionCookieOptions,
} from "../../../shared/http.js";
import { newToken } from "../../../shared/ids.js";
import type { IdentityService } from "../../identity/index.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { loadGrants } from "../application/authorization.js";
import type { GstRegistrationService } from "../application/gst-registration-service.js";
import type { MemberService } from "../application/member-service.js";
import type { OrganizationService } from "../application/organization-service.js";
import type { RoleService } from "../application/role-service.js";
import type { TeamService } from "../application/team-service.js";

export interface OrganizationRouteDeps {
  db: Db;
  organizations: OrganizationService;
  members: MemberService;
  roles: RoleService;
  teams: TeamService;
  gst: GstRegistrationService;
  identity: IdentityService;
  cookies: SessionCookieOptions;
  webPublicUrl: string;
}

const Id = z.string().uuid();
const IdParams = z.object({ id: Id });
const Scope = z.enum(["own", "team", "all"]);
const Timezone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, "Unknown IANA timezone");

const OrgFields = {
  legal_name: z.string().trim().min(1).max(200),
  display_name: z.string().trim().min(1).max(200),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .default("IN"),
  timezone: Timezone.default("Asia/Kolkata"),
  default_currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default("INR"),
  fy_start_month: z.number().int().min(1).max(12).default(4),
};

export const organizationRoutes: FastifyPluginAsync<OrganizationRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------ organizations & session
  r.post(
    "/organizations",
    {
      schema: {
        tags: ["organization"],
        body: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,48}$/), ...OrgFields }).strict(),
      },
    },
    async (req, reply) => {
      const p = requireUser(req);
      const { organization } = await deps.organizations.create(
        { userId: p.userId, requestId: req.id, ...clientInfo(req) },
        req.body,
      );
      await deps.identity.setActiveOrganization(p.sessionId, organization.id);
      reply.code(201);
      return ok(req, organization);
    },
  );

  r.post(
    "/session/organization",
    { schema: { tags: ["organization"], body: z.object({ organization_id: Id }) } },
    async (req) => {
      const p = requireUser(req);
      const memberships = await deps.identity.memberships(p.userId);
      const m = memberships.find(
        (x) =>
          x.organization_id === req.body.organization_id &&
          x.member_status === "active" &&
          x.org_status === "active",
      );
      // 404 rather than 403: do not reveal whether an organization id exists.
      if (!m) throw new AppError("not_found", "Organization not found");
      await deps.identity.setActiveOrganization(p.sessionId, m.organization_id);
      return ok(req, { active_organization_id: m.organization_id });
    },
  );

  r.get("/organization", { schema: { tags: ["organization"] } }, async (req) =>
    ok(req, await deps.organizations.get(requireTenant(req))),
  );

  r.patch(
    "/organization",
    { schema: { tags: ["organization"], body: z.object(OrgFields).partial().strict() } },
    async (req) => ok(req, await deps.organizations.update(requireTenant(req), req.body)),
  );

  r.get("/me/permissions", { schema: { tags: ["organization"] } }, async (req) => {
    const ctx = requireTenant(req);
    const grants = await withTenant(deps.db, ctx.orgId, (tx) => loadGrants(tx, ctx.memberId));
    return ok(req, grants.toJSON());
  });

  // ------------------------------------------------------------ GST registrations
  r.get("/gst-registrations", { schema: { tags: ["organization"] } }, async (req) =>
    ok(req, await deps.gst.list(requireTenant(req))),
  );
  r.post(
    "/gst-registrations",
    {
      schema: {
        tags: ["organization"],
        body: z
          .object({
            gstin: z.string().trim().length(15),
            legal_name: z.string().trim().min(1).max(200),
            trade_name: z.string().trim().max(200).nullish(),
            address_line1: z.string().trim().min(1).max(200),
            address_line2: z.string().trim().max(200).nullish(),
            city: z.string().trim().min(1).max(100),
            postal_code: z.string().regex(/^[1-9][0-9]{5}$/, "Enter a 6-digit PIN code"),
            is_default: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.gst.create(requireTenant(req), req.body));
    },
  );
  r.post(
    "/gst-registrations/:id/make-default",
    { schema: { tags: ["organization"], params: IdParams } },
    async (req) => ok(req, await deps.gst.setDefault(requireTenant(req), req.params.id)),
  );

  // ------------------------------------------------------------ members & invitations
  r.get("/members", { schema: { tags: ["members"] } }, async (req) =>
    ok(req, await deps.members.list(requireTenant(req))),
  );
  r.patch(
    "/members/:id",
    {
      schema: {
        tags: ["members"],
        params: IdParams,
        body: z
          .object({
            status: z.enum(["active", "disabled"]).optional(),
            role_ids: z.array(Id).max(20).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.members.update(requireTenant(req), req.params.id, req.body)),
  );

  r.get("/invitations", { schema: { tags: ["members"] } }, async (req) =>
    ok(req, await deps.members.listInvitations(requireTenant(req))),
  );
  r.post(
    "/invitations",
    {
      schema: {
        tags: ["members"],
        body: z.object({ email: z.string().trim().toLowerCase().email(), role_id: Id }).strict(),
      },
    },
    async (req, reply) => {
      const { token, ...invitation } = await deps.members.invite(requireTenant(req), req.body);
      reply.code(201);
      return ok(req, { ...invitation, accept_url: `${deps.webPublicUrl}/invite/${token}` });
    },
  );
  r.delete("/invitations/:id", { schema: { tags: ["members"], params: IdParams } }, async (req, reply) => {
    await deps.members.revokeInvitation(requireTenant(req), req.params.id);
    reply.code(204);
  });

  r.post(
    "/invitations/accept",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["members"],
        body: z.object({
          token: z.string().min(20).max(200),
          name: z.string().trim().min(1).max(200).optional(),
          password: z.string().min(12).max(128).optional(),
        }),
      },
    },
    async (req, reply) => {
      const p = req.principal;
      const result = await deps.members.accept(
        {
          token: req.body.token,
          signedInUser: p ? { userId: p.userId, email: p.email } : null,
          newAccount:
            req.body.name && req.body.password
              ? { name: req.body.name, password: req.body.password }
              : undefined,
        },
        { ...clientInfo(req), requestId: req.id },
      );
      if (p) await deps.identity.setActiveOrganization(p.sessionId, result.organizationId);
      if (result.sessionToken) setSessionCookies(reply, result.sessionToken, newToken(), deps.cookies);
      return ok(req, { organization_id: result.organizationId, member_id: result.memberId });
    },
  );

  // ------------------------------------------------------------ roles & permissions
  r.get("/permissions", { schema: { tags: ["roles"] } }, async (req) =>
    ok(req, await deps.roles.permissionCatalogue(requireTenant(req))),
  );
  r.get("/roles", { schema: { tags: ["roles"] } }, async (req) =>
    ok(req, await deps.roles.list(requireTenant(req))),
  );

  const Grant = z.object({ permission: z.string().regex(/^[a-z_]+:[a-z_]+$/), scope: Scope.optional() });
  r.post(
    "/roles",
    {
      schema: {
        tags: ["roles"],
        body: z
          .object({
            key: z.string().regex(/^[a-z0-9_]{2,48}$/),
            name: z.string().trim().min(1).max(100),
            description: z.string().trim().max(500).default(""),
            grants: z.array(Grant).max(200),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      if (["owner", "admin"].includes(req.body.key)) throw forbidden("This role key is reserved");
      reply.code(201);
      return ok(req, await deps.roles.create(requireTenant(req), req.body));
    },
  );
  r.patch(
    "/roles/:id",
    {
      schema: {
        tags: ["roles"],
        params: IdParams,
        body: z
          .object({
            name: z.string().trim().min(1).max(100),
            description: z.string().trim().max(500),
            grants: z.array(Grant).max(200),
          })
          .partial()
          .strict(),
      },
    },
    async (req) => ok(req, await deps.roles.update(requireTenant(req), req.params.id, req.body)),
  );
  r.delete("/roles/:id", { schema: { tags: ["roles"], params: IdParams } }, async (req, reply) => {
    await deps.roles.remove(requireTenant(req), req.params.id);
    reply.code(204);
  });

  // ------------------------------------------------------------ teams
  r.get("/teams", { schema: { tags: ["teams"] } }, async (req) =>
    ok(req, await deps.teams.list(requireTenant(req))),
  );
  r.post(
    "/teams",
    { schema: { tags: ["teams"], body: z.object({ name: z.string().trim().min(1).max(120) }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.teams.create(requireTenant(req), req.body));
    },
  );
  r.put(
    "/teams/:id/members",
    {
      schema: {
        tags: ["teams"],
        params: IdParams,
        body: z.object({
          members: z.array(z.object({ member_id: Id, is_manager: z.boolean().default(false) })).max(1000),
        }),
      },
    },
    async (req) => ok(req, await deps.teams.setMembers(requireTenant(req), req.params.id, req.body.members)),
  );
};
