import { writeAudit, diff } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict, notFound } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { SYSTEM_ROLES } from "../domain/default-roles.js";
import { loadGrants } from "./authorization.js";

export interface OrganizationProfile {
  id: string;
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  timezone: string;
  default_currency: string;
  fy_start_month: number;
  status: string;
  created_at: Date;
}

export interface CreateOrganizationInput {
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  timezone: string;
  default_currency: string;
  fy_start_month: number;
}

type ActorCtx = Omit<RequestContext, "orgId" | "memberId">;

/**
 * Runs inside the organization-creation transaction, after roles exist, so other modules can seed
 * per-tenant defaults (e.g. the CRM's default sales pipeline) without this module importing them.
 */
export type TenantInitializer = (tx: Tx, orgId: string) => Promise<void>;

const PROFILE_COLUMNS =
  "id, slug, legal_name, display_name, country, timezone, default_currency, fy_start_month, status, created_at";

export class OrganizationService {
  constructor(
    private readonly db: Db,
    private readonly initializers: TenantInitializer[] = [],
  ) {}

  /**
   * Onboarding: create a tenant, seed its system roles and make the caller its Owner.
   * Everything happens in one transaction scoped to the new organization id.
   */
  async create(
    actor: ActorCtx,
    input: CreateOrganizationInput,
  ): Promise<{ organization: OrganizationProfile; memberId: string }> {
    const taken = await withoutTenant(
      this.db,
      async (tx) => (await tx.query("SELECT app_slug_taken($1) AS t", [input.slug])).rows[0].t,
    );
    if (taken)
      throw conflict("This organization URL is already taken", [
        { field: "slug", code: "taken", message: "Choose another slug" },
      ]);

    const orgId = newId();
    try {
      return await withTenant(this.db, orgId, async (tx) => {
        const { rows } = await tx.query<OrganizationProfile>(
          `INSERT INTO organizations (id, slug, legal_name, display_name, country, timezone, default_currency, fy_start_month)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${PROFILE_COLUMNS}`,
          [
            orgId,
            input.slug,
            input.legal_name,
            input.display_name,
            input.country,
            input.timezone,
            input.default_currency,
            input.fy_start_month,
          ],
        );
        const memberId = newId();
        await tx.query(
          "INSERT INTO organization_members (id, organization_id, user_id, created_by) VALUES ($1, $2, $3, $3)",
          [memberId, orgId, actor.userId],
        );
        const roleIds = await seedSystemRoles(tx, orgId, actor.userId);
        await tx.query("INSERT INTO member_roles (organization_id, member_id, role_id) VALUES ($1, $2, $3)", [
          orgId,
          memberId,
          roleIds.get("owner"),
        ]);

        for (const init of this.initializers) await init(tx, orgId);

        const ctx = { ...actor, orgId, memberId };
        await writeAudit(tx, ctx, {
          action: "organization.created",
          entityType: "organization",
          entityId: orgId,
          changes: { ...input },
        });
        await enqueueEvent(tx, ctx, {
          type: "organization.created",
          subjectType: "organization",
          subjectId: orgId,
          data: {
            organization_id: orgId,
            slug: input.slug,
            display_name: input.display_name,
            owner_user_id: actor.userId,
          },
        });
        return { organization: rows[0]!, memberId };
      });
    } catch (err) {
      if (isUniqueViolation(err, "organizations_slug_key"))
        throw conflict("This organization URL is already taken");
      throw err;
    }
  }

  async get(ctx: RequestContext): Promise<OrganizationProfile> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:read");
      const { rows } = await tx.query<OrganizationProfile>(
        `SELECT ${PROFILE_COLUMNS} FROM organizations WHERE id = $1`,
        [ctx.orgId],
      );
      if (!rows[0]) throw notFound("Organization");
      return rows[0];
    });
  }

  async update(
    ctx: RequestContext,
    patch: Partial<Omit<CreateOrganizationInput, "slug">>,
  ): Promise<OrganizationProfile> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { rows: before } = await tx.query<OrganizationProfile>(
        `SELECT ${PROFILE_COLUMNS} FROM organizations WHERE id = $1 FOR UPDATE`,
        [ctx.orgId],
      );
      if (!before[0]) throw notFound("Organization");
      const changes = diff(before[0] as unknown as Record<string, unknown>, patch);
      if (Object.keys(changes).length === 0) return before[0];
      const cols = Object.keys(changes);
      const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(", ");
      const { rows } = await tx.query<OrganizationProfile>(
        `UPDATE organizations SET ${sets} WHERE id = $1 RETURNING ${PROFILE_COLUMNS}`,
        [ctx.orgId, ...cols.map((c) => changes[c]!.to)],
      );
      await writeAudit(tx, ctx, {
        action: "organization.updated",
        entityType: "organization",
        entityId: ctx.orgId,
        changes,
      });
      return rows[0]!;
    });
  }
}

async function seedSystemRoles(tx: Tx, orgId: string, userId: string): Promise<Map<string, string>> {
  const { rows: catalogue } = await tx.query<{ key: string; scoped: boolean }>(
    "SELECT key, scoped FROM permissions",
  );
  const ids = new Map<string, string>();
  for (const role of SYSTEM_ROLES) {
    const roleId = newId();
    ids.set(role.key, roleId);
    await tx.query(
      "INSERT INTO roles (id, organization_id, key, name, description, is_system, created_by) VALUES ($1, $2, $3, $4, $5, true, $6)",
      [roleId, orgId, role.key, role.name, role.description, userId],
    );
    const grants =
      role.grants === "*" ? Object.fromEntries(catalogue.map((p) => [p.key, "all"])) : role.grants;
    const scopedKeys = new Set(catalogue.filter((p) => p.scoped).map((p) => p.key));
    const keys = Object.keys(grants);
    const unknown = keys.filter((k) => !catalogue.some((p) => p.key === k));
    if (unknown.length)
      throw new Error(`Role template ${role.key} references unknown permissions: ${unknown.join(", ")}`);
    await tx.query(
      `INSERT INTO role_permissions (organization_id, role_id, permission_key, scope)
       SELECT $1, $2, k, s FROM unnest($3::text[], $4::text[]) AS t(k, s)`,
      [orgId, roleId, keys, keys.map((k) => (scopedKeys.has(k) ? grants[k] : null))],
    );
  }
  return ids;
}
