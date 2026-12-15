import { getCountryPack } from "@veyra-sales/country-packs";
import { Decimal, type ConfiguredRate, type TaxCategoryKind, type TaxRegimeId } from "@veyra-sales/money";
import { writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants, type TenantInitOptions } from "../../organization/index.js";

/**
 * Tax categories with effective-dated rate components, and US sales tax jurisdiction rates.
 *
 * Rates are data, never code. New organizations get the default categories of their country pack
 * (packages/country-packs), flagged [Verify] until an adviser confirms them. A rate is a list of
 * components: India GST uses GST (+ CESS), VAT regimes use VAT. Under US sales tax the category only
 * says whether an item is taxable; the rate comes from the jurisdiction chosen on the document.
 */
export type TaxKind = TaxCategoryKind;

/** Start date of seeded rates: the Indian GST slabs in force from 22 Sep 2025; other packs from 2000. */
export const GST_RATES_EFFECTIVE_FROM = "2025-09-22";
const DEFAULT_EFFECTIVE_FROM = "2000-01-01";

/** Component codes each regime accepts on a category rate. */
const REGIME_CODES: Record<TaxRegimeId, string[]> = {
  in_gst: ["GST", "CESS"],
  vat: ["VAT", "GST", "SST", "TAX"],
  us_sales_tax: [],
  none: [],
};

async function orgTax(tx: Tx): Promise<{ country: string; tax_regime: TaxRegimeId }> {
  const { rows } = await tx.query(
    "SELECT country, tax_regime FROM organizations WHERE id = app_current_org()",
  );
  return rows[0];
}

function normalizeRates(
  regime: TaxRegimeId,
  kind: TaxKind,
  rates: ConfiguredRate[] | undefined,
): ConfiguredRate[] {
  const list = (rates ?? []).map((r, i) => {
    const code = r.code.trim().toUpperCase();
    const d = new Decimal(String(r.rate));
    if (d.isNegative() || d.greaterThan(100) || d.decimalPlaces() > 4)
      throw validation("Enter a rate between 0 and 100", [
        { field: `components.${i}.rate`, code: "invalid_rate", message: "Enter a rate between 0 and 100" },
      ]);
    if (!REGIME_CODES[regime].includes(code))
      throw validation(`Component ${code} is not used by this tax regime`, [
        {
          field: `components.${i}.code`,
          code: "invalid_code",
          message: `Use ${REGIME_CODES[regime].join(" or ") || "no rate components"}`,
        },
      ]);
    return { code, rate: d.toString() };
  });
  if (new Set(list.map((r) => r.code)).size !== list.length)
    throw validation("Each component may appear once", [
      { field: "components", code: "duplicate", message: "Each component may appear once" },
    ]);
  const needsRate =
    (kind === "taxable" && (regime === "in_gst" || regime === "vat")) ||
    (kind === "zero_rated" && regime === "vat");
  if (needsRate && list.length === 0)
    throw validation("This category needs a rate", [
      { field: "components", code: "required", message: "Enter the rate" },
    ]);
  if (regime === "in_gst" && list.length && !list.some((r) => r.code === "GST"))
    throw validation("India GST rates need a GST component", [
      { field: "components", code: "required", message: "Enter the GST rate" },
    ]);
  if (kind === "zero_rated") return list.map((r) => ({ code: r.code, rate: "0" }));
  if (kind === "exempt" || kind === "out_of_scope") return [];
  return list;
}

/** Tenant initializer: sales settings and the country pack's tax categories for a new organization. */
export async function seedSalesDefaults(
  tx: Tx,
  orgId: string,
  options: TenantInitOptions = {},
): Promise<void> {
  const { rows } = await tx.query("SELECT country, tax_regime FROM organizations WHERE id = $1", [orgId]);
  const { country, tax_regime: regime } = rows[0] as { country: string; tax_regime: TaxRegimeId };
  const pack = getCountryPack(country);
  await tx.query(
    `INSERT INTO sales_settings (organization_id, round_off_to_whole, number_pattern) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [orgId, pack.roundOffToWholeDefault, pack.numbering.defaultPattern],
  );
  const categories = [...pack.defaultTaxCategories];
  if (regime === "vat" && options.standardTaxRate) {
    const rate = new Decimal(options.standardTaxRate).toString();
    categories.unshift({
      name: `Standard ${rate}%`,
      kind: "taxable",
      rates: [{ code: "VAT", rate }],
      description: "Standard rate",
    });
  }
  if (regime === "none")
    categories.unshift({
      name: "No tax",
      kind: "out_of_scope",
      rates: [],
      description: "Not registered for tax",
    });
  const effectiveFrom = country === "IN" ? GST_RATES_EFFECTIVE_FROM : DEFAULT_EFFECTIVE_FROM;
  for (const c of categories) {
    const id = newId();
    const { rowCount } = await tx.query(
      `INSERT INTO tax_categories (id, organization_id, name, kind, description, reporting_code) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (organization_id, name) DO NOTHING`,
      [id, orgId, c.name, c.kind, c.description, c.reportingCode ?? null],
    );
    if (rowCount && c.rates.length)
      await tx.query(
        "INSERT INTO tax_rates (id, organization_id, tax_category_id, components, effective_from) VALUES ($1, $2, $3, $4, $5)",
        [newId(), orgId, id, JSON.stringify(c.rates), effectiveFrom],
      );
  }
}

/** Today's calendar date (YYYY-MM-DD) in the current organization's timezone. */
export async function orgToday(tx: Tx, now: Date): Promise<string> {
  const { rows } = await tx.query<{ today: string }>(
    "SELECT ($1::timestamptz AT TIME ZONE o.timezone)::date AS today FROM organizations o WHERE o.id = app_current_org()",
    [now],
  );
  return rows[0]!.today;
}

export interface ResolvedTax {
  tax_category_id: string;
  tax_category_name: string;
  kind: TaxKind;
  /** Rate components in force on the date (empty for non-taxable categories and US sales tax). */
  rates: ConfiguredRate[];
}

/** The category's rate on `date` (YYYY-MM-DD). Categories that need a rate and have none on that date fail. */
export async function resolveTaxCategory(tx: Tx, categoryId: string, date: string): Promise<ResolvedTax> {
  const { rows } = await tx.query<{
    id: string;
    name: string;
    kind: TaxKind;
    components: { code: string; rate: string }[] | null;
  }>(
    `SELECT tc.id, tc.name, tc.kind, tr.components
       FROM tax_categories tc
       LEFT JOIN tax_rates tr ON tr.tax_category_id = tc.id
        AND tr.effective_from <= $2::date AND (tr.effective_to IS NULL OR tr.effective_to > $2::date)
      WHERE tc.id = $1`,
    [categoryId, date],
  );
  const row = rows[0];
  if (!row)
    throw validation("Tax category not found", [
      { field: "tax_category_id", code: "not_found", message: "Choose a tax category" },
    ]);
  const { tax_regime: regime } = await orgTax(tx);
  const needsRate =
    (row.kind === "taxable" && (regime === "in_gst" || regime === "vat")) ||
    (row.kind === "zero_rated" && regime === "vat");
  if (needsRate && !row.components)
    throw validation(`Tax category ${row.name} has no rate on ${date}`, [
      {
        field: "tax_category_id",
        code: "no_rate",
        message: `Add a rate for ${row.name} effective on ${date}`,
      },
    ]);
  const rates =
    row.kind === "exempt" || row.kind === "out_of_scope"
      ? []
      : (row.components ?? []).map((c) => ({ code: c.code, rate: new Decimal(c.rate).toString() }));
  return { tax_category_id: row.id, tax_category_name: row.name, kind: row.kind, rates };
}

export interface TaxCategoryInput {
  name: string;
  kind: TaxKind;
  description?: string | null;
  components?: ConfiguredRate[];
  effective_from?: string;
}

export interface TaxRateInput {
  components: ConfiguredRate[];
  effective_from: string;
}

export interface SalesTaxRateInput {
  name: string;
  region_code?: string | null;
  components: ConfiguredRate[];
  is_default?: boolean;
}

const US_CODES = /^(STATE|COUNTY|CITY|DISTRICT|LOCAL)$/;

export class TaxService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Categories with the rate in force on `date` (default today) and the full rate history. */
  async list(ctx: RequestContext, on?: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:read");
      const date = on ?? (await orgToday(tx, this.clock.now()));
      const { rows: cats } = await tx.query(
        `SELECT tc.id, tc.name, tc.kind, tc.reporting_code, tc.description, tc.archived_at,
                cur.components AS components,
                (SELECT coalesce(sum((e->>'rate')::numeric), 0) FROM jsonb_array_elements(cur.components) e)::text AS total_rate
           FROM tax_categories tc
           LEFT JOIN tax_rates cur ON cur.tax_category_id = tc.id AND cur.effective_from <= $1::date
                AND (cur.effective_to IS NULL OR cur.effective_to > $1::date)
          ORDER BY tc.archived_at NULLS FIRST, tc.kind <> 'taxable',
                   (SELECT sum((e->>'rate')::numeric) FROM jsonb_array_elements(cur.components) e) NULLS LAST, tc.name`,
        [date],
      );
      const { rows: rates } = await tx.query(
        `SELECT id, tax_category_id, components, effective_from, effective_to FROM tax_rates ORDER BY effective_from DESC`,
      );
      return cats.map((c) => ({
        ...c,
        total_rate: new Decimal(c.total_rate).toString(),
        rates: rates.filter((r) => r.tax_category_id === c.id),
      }));
    });
  }

  async create(ctx: RequestContext, input: TaxCategoryInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("tax:manage");
      const { tax_regime: regime, country } = await orgTax(tx);
      const components = normalizeRates(regime, input.kind, input.components);
      const id = newId();
      try {
        await tx.query(
          "INSERT INTO tax_categories (id, organization_id, name, kind, description) VALUES ($1, $2, $3, $4, $5)",
          [id, ctx.orgId, input.name, input.kind, input.description ?? null],
        );
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppError("conflict", "A tax category with this name already exists");
        throw err;
      }
      if (components.length)
        await tx.query(
          "INSERT INTO tax_rates (id, organization_id, tax_category_id, components, effective_from) VALUES ($1,$2,$3,$4,$5)",
          [
            newId(),
            ctx.orgId,
            id,
            JSON.stringify(components),
            input.effective_from ?? (country === "IN" ? GST_RATES_EFFECTIVE_FROM : DEFAULT_EFFECTIVE_FROM),
          ],
        );
      await writeAudit(tx, ctx, {
        action: "tax_category.created",
        entityType: "tax_category",
        entityId: id,
        changes: { ...input, components },
      });
      return { id };
    });
  }

  /**
   * A new rate from `effective_from`: the rate in force on that date is closed the day before.
   * Rates in the future of the new date are not allowed to be silently replaced.
   */
  async addRate(ctx: RequestContext, categoryId: string, input: TaxRateInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("tax:manage");
      const { rows } = await tx.query("SELECT kind FROM tax_categories WHERE id = $1 FOR UPDATE", [
        categoryId,
      ]);
      if (!rows[0]) throw notFound("Tax category");
      if (rows[0].kind === "exempt" || rows[0].kind === "out_of_scope")
        throw validation("Exempt and out-of-scope categories have no rates", [
          { field: "components", code: "not_taxable", message: "This category carries no tax" },
        ]);
      const { tax_regime: regime } = await orgTax(tx);
      const components = normalizeRates(regime, rows[0].kind, input.components);
      if (!components.length)
        throw validation("Enter the rate", [
          { field: "components", code: "required", message: "Enter the rate" },
        ]);
      const { rows: later } = await tx.query(
        "SELECT 1 FROM tax_rates WHERE tax_category_id = $1 AND effective_from >= $2::date",
        [categoryId, input.effective_from],
      );
      if (later[0])
        throw validation("A rate already starts on or after this date", [
          { field: "effective_from", code: "overlaps", message: "Choose a date after the latest rate" },
        ]);
      await tx.query(
        `UPDATE tax_rates SET effective_to = $2::date
          WHERE tax_category_id = $1 AND effective_from < $2::date AND (effective_to IS NULL OR effective_to > $2::date)`,
        [categoryId, input.effective_from],
      );
      const id = newId();
      await tx.query(
        "INSERT INTO tax_rates (id, organization_id, tax_category_id, components, effective_from) VALUES ($1,$2,$3,$4,$5)",
        [id, ctx.orgId, categoryId, JSON.stringify(components), input.effective_from],
      );
      await writeAudit(tx, ctx, {
        action: "tax_category.rate_added",
        entityType: "tax_category",
        entityId: categoryId,
        changes: { components, effective_from: input.effective_from },
      });
      return { id };
    });
  }

  async setArchived(ctx: RequestContext, categoryId: string, archived: boolean) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("tax:manage");
      const { rowCount } = await tx.query(
        `UPDATE tax_categories SET archived_at = ${archived ? "now()" : "NULL"} WHERE id = $1`,
        [categoryId],
      );
      if (!rowCount) throw notFound("Tax category");
      await writeAudit(tx, ctx, {
        action: archived ? "tax_category.archived" : "tax_category.restored",
        entityType: "tax_category",
        entityId: categoryId,
      });
      return { id: categoryId };
    });
  }

  // ---------------------------------------------------------------- US sales tax jurisdictions
  async listSalesTaxRates(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:read");
      const { rows } = await tx.query(
        `SELECT id, name, region_code, components, is_default, archived_at,
                (SELECT coalesce(sum((e->>'rate')::numeric), 0) FROM jsonb_array_elements(components) e)::text AS total_rate
           FROM sales_tax_rates ORDER BY archived_at NULLS FIRST, is_default DESC, name`,
      );
      return rows.map((r) => ({ ...r, total_rate: new Decimal(r.total_rate).toString() }));
    });
  }

  async createSalesTaxRate(ctx: RequestContext, input: SalesTaxRateInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("tax:manage");
      const { tax_regime: regime } = await orgTax(tx);
      if (regime !== "us_sales_tax")
        throw validation("Sales tax rates apply to US sales tax only", [
          {
            field: "components",
            code: "not_applicable",
            message: "Your organization does not use US sales tax",
          },
        ]);
      const components = input.components.map((c, i) => {
        const code = c.code.trim().toUpperCase();
        const d = new Decimal(String(c.rate));
        if (!US_CODES.test(code) || d.isNegative() || d.greaterThan(25) || d.decimalPlaces() > 4)
          throw validation("Invalid jurisdiction component", [
            {
              field: `components.${i}`,
              code: "invalid",
              message: "Use STATE, COUNTY, CITY, DISTRICT or LOCAL with a rate between 0 and 25",
            },
          ]);
        return { code, rate: d.toString() };
      });
      if (new Set(components.map((c) => c.code)).size !== components.length)
        throw validation("Each component may appear once", [
          { field: "components", code: "duplicate", message: "Each component may appear once" },
        ]);
      const { rows: existing } = await tx.query(
        "SELECT count(*)::int AS n FROM sales_tax_rates WHERE archived_at IS NULL",
      );
      const makeDefault = input.is_default ?? existing[0].n === 0;
      if (makeDefault) await tx.query("UPDATE sales_tax_rates SET is_default = false WHERE is_default");
      const id = newId();
      try {
        await tx.query(
          `INSERT INTO sales_tax_rates (id, organization_id, name, region_code, components, is_default)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [id, ctx.orgId, input.name, input.region_code ?? null, JSON.stringify(components), makeDefault],
        );
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppError("conflict", "A sales tax rate with this name already exists");
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "sales_tax_rate.created",
        entityType: "sales_tax_rate",
        entityId: id,
        changes: { ...input, components },
      });
      return {
        id,
        name: input.name,
        region_code: input.region_code ?? null,
        components,
        is_default: makeDefault,
        archived_at: null,
        total_rate: components.reduce((sum, c) => sum.plus(c.rate), new Decimal(0)).toString(),
      };
    });
  }

  async setDefaultSalesTaxRate(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("tax:manage");
      const { rows } = await tx.query(
        "SELECT id FROM sales_tax_rates WHERE id = $1 AND archived_at IS NULL",
        [id],
      );
      if (!rows[0]) throw notFound("Sales tax rate");
      await tx.query("UPDATE sales_tax_rates SET is_default = false WHERE is_default");
      await tx.query("UPDATE sales_tax_rates SET is_default = true WHERE id = $1", [id]);
      await writeAudit(tx, ctx, {
        action: "sales_tax_rate.default_set",
        entityType: "sales_tax_rate",
        entityId: id,
      });
      return { id };
    });
  }
}

/** A US sales tax jurisdiction rate by id, or the default one. Null when none is configured. */
export async function resolveSalesTaxRate(
  tx: Tx,
  id: string | null | undefined,
): Promise<{ id: string; name: string; components: ConfiguredRate[] } | null> {
  const { rows } = await tx.query(
    id
      ? "SELECT id, name, components FROM sales_tax_rates WHERE id = $1 AND archived_at IS NULL"
      : "SELECT id, name, components FROM sales_tax_rates WHERE is_default AND archived_at IS NULL",
    id ? [id] : [],
  );
  if (!rows[0]) {
    if (id)
      throw validation("Sales tax rate not found", [
        { field: "sales_tax_rate_id", code: "not_found", message: "Choose a sales tax rate" },
      ]);
    return null;
  }
  return rows[0];
}
