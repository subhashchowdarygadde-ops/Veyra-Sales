import { writeAudit, diff } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { getCountryPack, isCountryCode } from "@veyra-sales/country-packs";
import { isSupportedCurrency, type TaxRegimeId } from "@veyra-sales/money";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { LOCKED_ROLE_KEYS, SYSTEM_ROLES } from "../domain/default-roles.js";
import { loadGrants } from "./authorization.js";

export interface OrganizationProfile {
  id: string;
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  timezone: string;
  locale: string;
  default_currency: string;
  fy_start_month: number;
  tax_regime: TaxRegimeId;
  data_region: string;
  status: string;
  created_at: Date;
}

/** Onboarding input: only the country is required; the rest defaults from the country pack. */
export interface CreateOrganizationInput {
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  timezone?: string;
  locale?: string;
  default_currency?: string;
  fy_start_month?: number;
  tax_regime?: TaxRegimeId;
  /** Generic-pack VAT/GST organizations: the standard rate to seed as their first tax category. */
  standard_tax_rate?: string;
}

export type OrganizationPatch = Partial<
  Pick<
    OrganizationProfile,
    | "legal_name"
    | "display_name"
    | "country"
    | "timezone"
    | "locale"
    | "default_currency"
    | "fy_start_month"
    | "tax_regime"
  >
>;

export interface TenantInitOptions {
  standardTaxRate?: string;
}

type ActorCtx = Omit<RequestContext, "orgId" | "memberId">;

/**
 * Runs inside the organization-creation transaction, after roles exist, so other modules can seed
 * per-tenant defaults (e.g. the CRM's default sales pipeline) without this module importing them.
 */
export type TenantInitializer = (tx: Tx, orgId: string, options: TenantInitOptions) => Promise<void>;

const PROFILE_COLUMNS =
  "id, slug, legal_name, display_name, country, timezone, locale, default_currency, fy_start_month, tax_regime, data_region, status, created_at";

function invalid(field: string, message: string) {
  return validation(message, [{ field, code: "invalid", message }]);
}

/** Fill onboarding defaults from the country pack and check the combination is coherent. */
export function resolveOrganizationSettings(input: {
  country: string;
  timezone?: string | undefined;
  locale?: string | undefined;
  default_currency?: string | undefined;
  fy_start_month?: number | undefined;
  tax_regime?: TaxRegimeId | undefined;
}) {
  const country = input.country.toUpperCase();
  if (!isCountryCode(country)) throw invalid("country", "Choose a country");
  const pack = getCountryPack(country);
  const timezone = input.timezone ?? pack.timezone;
  if (!timezone) throw invalid("timezone", "Choose a timezone");
  const currency = input.default_currency ?? pack.currency;
  if (!isSupportedCurrency(currency))
    throw invalid("default_currency", `Currency ${currency} is not supported`);
  const regime = input.tax_regime ?? pack.taxRegimes[0]!;
  if (!pack.taxRegimes.includes(regime))
    throw invalid("tax_regime", `Tax regime ${regime} is not available for ${pack.name}`);
  return {
    country,
    timezone,
    locale: input.locale ?? pack.locale,
    default_currency: currency,
    fy_start_month: input.fy_start_month ?? pack.fyStartMonth,
    tax_regime: regime,
  };
}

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

    const settings = resolveOrganizationSettings(input);
    const pack = getCountryPack(settings.country);
    if (settings.tax_regime === "vat" && !pack.dedicated && !input.standard_tax_rate)
      throw invalid("standard_tax_rate", "Enter your standard VAT/GST rate");
    const orgId = newId();
    try {
      return await withTenant(this.db, orgId, async (tx) => {
        const { rows } = await tx.query<OrganizationProfile>(
          `INSERT INTO organizations (id, slug, legal_name, display_name, country, timezone, locale, default_currency,
             fy_start_month, tax_regime)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${PROFILE_COLUMNS}`,
          [
            orgId,
            input.slug,
            input.legal_name,
            input.display_name,
            settings.country,
            settings.timezone,
            settings.locale,
            settings.default_currency,
            settings.fy_start_month,
            settings.tax_regime,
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

        const initOptions: TenantInitOptions = input.standard_tax_rate
          ? { standardTaxRate: input.standard_tax_rate }
          : {};
        for (const init of this.initializers) await init(tx, orgId, initOptions);

        const ctx = { ...actor, orgId, memberId };
        await writeAudit(tx, ctx, {
          action: "organization.created",
          entityType: "organization",
          entityId: orgId,
          changes: { ...input, ...settings },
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

  /**
   * The workspace basics (name, country, currency, time zone, locale, tax regime). Every active
   * member can read them: the app needs them to format anything. Settings pages beyond this
   * profile still need "org:read".
   */
  async get(ctx: RequestContext): Promise<OrganizationProfile> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query<OrganizationProfile>(
        `SELECT ${PROFILE_COLUMNS} FROM organizations WHERE id = $1`,
        [ctx.orgId],
      );
      if (!rows[0]) throw notFound("Organization");
      return rows[0];
    });
  }

  /**
   * Country, base currency and tax regime decide how documents are taxed and numbered, so they can
   * change only while the organization has no quotations, orders or invoices.
   */
  async update(ctx: RequestContext, patch: OrganizationPatch): Promise<OrganizationProfile> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { rows: before } = await tx.query<OrganizationProfile>(
        `SELECT ${PROFILE_COLUMNS} FROM organizations WHERE id = $1 FOR UPDATE`,
        [ctx.orgId],
      );
      if (!before[0]) throw notFound("Organization");
      const current = before[0];
      const merged = resolveOrganizationSettings({
        country: patch.country ?? current.country,
        timezone: patch.timezone ?? current.timezone,
        locale: patch.locale ?? current.locale,
        default_currency: patch.default_currency ?? current.default_currency,
        fy_start_month: patch.fy_start_month ?? current.fy_start_month,
        tax_regime:
          patch.tax_regime ??
          (patch.country && patch.country !== current.country ? undefined : current.tax_regime),
      });
      const fixed = (["country", "default_currency", "tax_regime"] as const).filter(
        (k) => merged[k] !== current[k],
      );
      if (fixed.length) {
        const { rows: docs } = await tx.query(
          `SELECT (SELECT count(*) FROM quotations) + (SELECT count(*) FROM sales_orders) + (SELECT count(*) FROM invoices) AS n`,
        );
        if (Number(docs[0].n) > 0)
          throw new AppError(
            "conflict",
            "Country, base currency and tax regime cannot change after documents have been created",
          );
      }
      const changes = diff(current as unknown as Record<string, unknown>, {
        ...patch,
        ...(patch.country ? { country: merged.country, tax_regime: merged.tax_regime } : {}),
      });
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
      `INSERT INTO roles (id, organization_id, key, name, description, is_system, template_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $3, $7)`,
      [roleId, orgId, role.key, role.name, role.description, LOCKED_ROLE_KEYS.has(role.key), userId],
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
