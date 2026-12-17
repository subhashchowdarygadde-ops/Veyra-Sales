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
import type { TaxRegistrationService } from "../application/tax-registration-service.js";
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
  taxRegistrations: TaxRegistrationService;
  identity: IdentityService;
  cookies: SessionCookieOptions;
  webPublicUrl: string;
  /** Per-IP requests a minute for invitation accept (AUTH_RATE_LIMIT_PER_MINUTE). */
  authRateLimit: number;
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

const TaxRegime = z.enum(["in_gst", "vat", "us_sales_tax", "none"]);

/** Country is required at onboarding; everything else defaults from its country pack. */
const OrgFields = {
  legal_name: z.string().trim().min(1).max(200),
  display_name: z.string().trim().min(1).max(200),
  country: z.string().regex(/^[A-Z]{2}$/),
  timezone: Timezone.optional(),
  locale: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/)
    .optional(),
  default_currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  fy_start_month: z.number().int().min(1).max(12).optional(),
  tax_regime: TaxRegime.optional(),
};

export const organizationRoutes: FastifyPluginAsync<OrganizationRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------ organizations & session
  r.post(
    "/organizations",
    {
      schema: {
        tags: ["organization"],
        body: z
          .object({
            slug: z.string().regex(/^[a-z0-9-]{3,48}$/),
            ...OrgFields,
            standard_tax_rate: z
              .string()
              .regex(/^\d{1,2}(\.\d{1,4})?$/)
              .optional(),
          })
          .strict(),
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
    async (req) =>
      ok(
        req,
        await deps.organizations.update(
          requireTenant(req),
          Object.fromEntries(Object.entries(req.body).filter(([, v]) => v !== undefined)),
        ),
      ),
  );

  r.get("/me/permissions", { schema: { tags: ["organization"] } }, async (req) => {
    const ctx = requireTenant(req);
    const grants = await withTenant(deps.db, ctx.orgId, (tx) => loadGrants(tx, ctx.memberId));
    return ok(req, grants.toJSON());
  });

  // ------------------------------------------------------------ tax registrations
  r.get("/tax-registrations", { schema: { tags: ["organization"] } }, async (req) =>
    ok(req, await deps.taxRegistrations.list(requireTenant(req))),
  );
  r.post(
    "/tax-registrations",
    {
      schema: {
        tags: ["organization"],
        body: z
          .object({
            country: z
              .string()
              .regex(/^[A-Z]{2}$/)
              .optional(),
            tax_id_type: z
              .enum([
                "IN_GSTIN",
                "IN_PAN",
                "AE_TRN",
                "GB_VAT",
                "US_EIN",
                "US_SALES_TAX_PERMIT",
                "EU_VAT",
                "SA_VAT",
                "VAT",
                "OTHER",
              ])
              .optional(),
            tax_id: z.string().trim().min(2).max(40),
            region_code: z.string().trim().max(10).nullish(),
            legal_name: z.string().trim().min(1).max(200),
            trade_name: z.string().trim().max(200).nullish(),
            address_line1: z.string().trim().min(1).max(200),
            address_line2: z.string().trim().max(200).nullish(),
            city: z.string().trim().min(1).max(100),
            postal_code: z.string().trim().max(20).nullish(),
            is_default: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.taxRegistrations.create(requireTenant(req), req.body));
    },
  );
  r.post(
    "/tax-registrations/:id/make-default",
    { schema: { tags: ["organization"], params: IdParams } },
    async (req) => ok(req, await deps.taxRegistrations.setDefault(requireTenant(req), req.params.id)),
  );

  // ------------------------------------------------------------ members & invitations
  r.get("/members", { schema: { tags: ["members"] } }, async (req) =>
    ok(req, await deps.members.list(requireTenant(req))),
  );
  r.get(
    "/members/directory",
    {
      schema: {
        tags: ["members"],
        querystring: z
          .object({
            search: z.string().trim().max(200).optional(),
            status: z.enum(["active", "disabled"]).optional(),
            role_id: Id.optional(),
            page: z.coerce.number().int().min(1).max(10_000).default(1),
            limit: z.coerce.number().int().min(1).max(100).default(25),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.members.directory(requireTenant(req), req.query)),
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

  const InviteeName = z.string().trim().min(1).max(200).nullish();
  const PersonalMessage = z.string().trim().max(1000).nullish();
  r.get(
    "/invitations",
    {
      schema: {
        tags: ["members"],
        querystring: z
          .object({
            status: z.enum(["open", "all", "pending", "expired", "accepted", "revoked"]).optional(),
            search: z.string().trim().max(200).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.members.listInvitations(requireTenant(req), req.query)),
  );
  r.post(
    "/invitations",
    {
      schema: {
        tags: ["members"],
        body: z
          .object({ email: z.string().trim().toLowerCase().email(), role_id: Id, name: InviteeName })
          .strict(),
      },
    },
    async (req, reply) => {
      const { token, ...invitation } = await deps.members.invite(requireTenant(req), req.body);
      reply.code(201);
      return ok(req, {
        ...invitation,
        ...(token ? { accept_url: `${deps.webPublicUrl}/invite/${token}` } : {}),
      });
    },
  );
  r.post(
    "/invitations/preview",
    {
      schema: {
        tags: ["members"],
        body: z
          .object({
            text: z.string().max(200_000).optional(),
            csv: z.string().max(1_000_000).optional(),
            entries: z
              .array(
                z.object({ email: z.string().max(320), name: InviteeName, role_id: Id.nullish() }).strict(),
              )
              .max(1000)
              .optional(),
            default_role_id: Id.nullish(),
          })
          .strict()
          .refine((b) => [b.text, b.csv, b.entries].filter((x) => x !== undefined).length === 1, {
            message: "Send exactly one of text, csv or entries",
          }),
      },
    },
    async (req) => ok(req, await deps.members.previewInvitations(requireTenant(req), req.body)),
  );
  r.post(
    "/invitations/bulk",
    {
      schema: {
        tags: ["members"],
        body: z
          .object({
            invitations: z
              .array(z.object({ email: z.string().max(320), role_id: Id, name: InviteeName }).strict())
              .min(1)
              .max(500),
            personal_message: PersonalMessage,
            resend_existing: z.boolean().default(false),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const result = await deps.members.inviteMany(requireTenant(req), req.body);
      reply.code(201);
      return ok(req, {
        ...result,
        results: result.results.map(({ token: _token, ...r }) => r),
      });
    },
  );
  r.post("/invitations/:id/resend", { schema: { tags: ["members"], params: IdParams } }, async (req) =>
    ok(req, await deps.members.resend(requireTenant(req), req.params.id)),
  );
  r.delete("/invitations/:id", { schema: { tags: ["members"], params: IdParams } }, async (req, reply) => {
    await deps.members.revokeInvitation(requireTenant(req), req.params.id);
    reply.code(204);
  });

  r.post(
    "/invitations/inspect",
    {
      config: { rateLimit: { max: deps.authRateLimit * 3, timeWindow: "1 minute" } },
      schema: { tags: ["members"], body: z.object({ token: z.string().min(20).max(200) }).strict() },
    },
    async (req) => ok(req, await deps.members.inspect(req.body.token)),
  );

  r.post(
    "/invitations/accept",
    {
      config: { rateLimit: { max: deps.authRateLimit, timeWindow: "1 minute" } },
      schema: {
        tags: ["members"],
        body: z.object({
          token: z.string().min(20).max(200),
          name: z.string().trim().min(1).max(200).optional(),
          password: z.string().min(12, "Use at least 12 characters").max(128).optional(),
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
  r.get("/access/catalogue", { schema: { tags: ["roles"] } }, async (req) =>
    ok(req, await deps.roles.catalogue(requireTenant(req))),
  );
  r.get("/roles", { schema: { tags: ["roles"] } }, async (req) =>
    ok(req, await deps.roles.list(requireTenant(req))),
  );
  r.get("/roles/:id", { schema: { tags: ["roles"], params: IdParams } }, async (req) =>
    ok(req, await deps.roles.get(requireTenant(req), req.params.id)),
  );

  const Grant = z.object({
    permission: z.string().regex(/^[a-z_]+:[a-z_]+$/),
    scope: Scope.nullish(),
  });
  const RoleName = z.string().trim().min(1).max(100);
  const RoleDescription = z.string().trim().max(500);
  r.post(
    "/roles",
    {
      schema: {
        tags: ["roles"],
        body: z
          .object({
            key: z
              .string()
              .regex(/^[a-z0-9_]{2,48}$/)
              .optional(),
            name: RoleName,
            description: RoleDescription.default(""),
            grants: z.array(Grant).max(200),
            template_key: z
              .string()
              .regex(/^[a-z0-9_]{2,48}$/)
              .nullish(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      if (req.body.key && ["owner", "admin"].includes(req.body.key))
        throw forbidden("This role key is reserved");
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
          .object({ name: RoleName, description: RoleDescription, grants: z.array(Grant).max(200) })
          .partial()
          .strict(),
      },
    },
    async (req) => ok(req, await deps.roles.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/roles/:id/duplicate",
    {
      schema: {
        tags: ["roles"],
        params: IdParams,
        body: z.object({ name: RoleName.optional(), description: RoleDescription.optional() }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.roles.duplicate(requireTenant(req), req.params.id, req.body));
    },
  );
  r.post("/roles/:id/deactivate", { schema: { tags: ["roles"], params: IdParams } }, async (req) =>
    ok(req, await deps.roles.setStatus(requireTenant(req), req.params.id, "inactive")),
  );
  r.post("/roles/:id/reactivate", { schema: { tags: ["roles"], params: IdParams } }, async (req) =>
    ok(req, await deps.roles.setStatus(requireTenant(req), req.params.id, "active")),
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
