import { Decimal } from "@veyra-sales/money";
import { writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants } from "../../organization/index.js";

/**
 * Tax categories and their effective-dated GST rates.
 *
 * Rates are data, never code. The defaults below follow the GST rate structure in force from
 * 22 September 2025 (5%, 18% and 40% slabs; the 12% and 28% slabs were removed) and are marked
 * [Verify]: an organization's accountant confirms the category of each product, and rates can be
 * changed here with a new effective date without touching documents already issued.
 */
export type TaxKind = "taxable" | "exempt" | "nil_rated" | "non_gst";

export const GST_RATES_EFFECTIVE_FROM = "2025-09-22";

export const DEFAULT_TAX_CATEGORIES: {
  name: string;
  kind: TaxKind;
  rate: string | null;
  description: string;
}[] = [
  { name: "GST 0%", kind: "taxable", rate: "0", description: "Taxable supply at 0%" },
  { name: "GST 5%", kind: "taxable", rate: "5", description: "Merit rate" },
  { name: "GST 18%", kind: "taxable", rate: "18", description: "Standard rate" },
  { name: "GST 40%", kind: "taxable", rate: "40", description: "Special rate" },
  { name: "Exempt", kind: "exempt", rate: null, description: "Exempt supply: no GST charged" },
  { name: "Nil rated", kind: "nil_rated", rate: null, description: "Nil-rated supply: no GST charged" },
  { name: "Non-GST", kind: "non_gst", rate: null, description: "Outside GST: no GST charged" },
];

/** Tenant initializer: sales settings and default tax categories for a new organization. */
export async function seedSalesDefaults(tx: Tx, orgId: string): Promise<void> {
  await tx.query("INSERT INTO sales_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING", [orgId]);
  for (const c of DEFAULT_TAX_CATEGORIES) {
    const id = newId();
    const { rowCount } = await tx.query(
      `INSERT INTO tax_categories (id, organization_id, name, kind, description) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (organization_id, name) DO NOTHING`,
      [id, orgId, c.name, c.kind, c.description],
    );
    if (rowCount && c.rate !== null)
      await tx.query(
        "INSERT INTO tax_rates (id, organization_id, tax_category_id, gst_rate, effective_from) VALUES ($1, $2, $3, $4, $5)",
        [newId(), orgId, id, c.rate, GST_RATES_EFFECTIVE_FROM],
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
  gst_rate: string;
  cess_rate: string;
}

/** The category's rate on `date` (YYYY-MM-DD). Taxable categories without a rate on that date fail. */
export async function resolveTaxCategory(tx: Tx, categoryId: string, date: string): Promise<ResolvedTax> {
  const { rows } = await tx.query<{
    id: string;
    name: string;
    kind: TaxKind;
    archived_at: Date | null;
    gst_rate: string | null;
    cess_rate: string | null;
  }>(
    `SELECT tc.id, tc.name, tc.kind, tc.archived_at, tr.gst_rate::text, tr.cess_rate::text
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
  if (row.kind !== "taxable")
    return {
      tax_category_id: row.id,
      tax_category_name: row.name,
      kind: row.kind,
      gst_rate: "0",
      cess_rate: "0",
    };
  if (row.gst_rate === null)
    throw validation(`Tax category ${row.name} has no rate on ${date}`, [
      {
        field: "tax_category_id",
        code: "no_rate",
        message: `Add a rate for ${row.name} effective on ${date}`,
      },
    ]);
  return {
    tax_category_id: row.id,
    tax_category_name: row.name,
    kind: row.kind,
    gst_rate: new Decimal(row.gst_rate).toString(),
    cess_rate: new Decimal(row.cess_rate ?? "0").toString(),
  };
}

export interface TaxCategoryInput {
  name: string;
  kind: TaxKind;
  description?: string | null;
  gst_rate?: string;
  cess_rate?: string;
  effective_from?: string;
}

export interface TaxRateInput {
  gst_rate: string;
  cess_rate?: string;
  effective_from: string;
}

function rate(value: string, field: string): string {
  const d = new Decimal(value);
  if (d.isNegative() || d.greaterThan(100) || d.decimalPlaces() > 4)
    throw validation("Enter a rate between 0 and 100", [
      { field, code: "invalid_rate", message: "Enter a rate between 0 and 100" },
    ]);
  return d.toString();
}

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
        `SELECT tc.id, tc.name, tc.kind, tc.description, tc.archived_at,
                cur.gst_rate::text AS gst_rate, cur.cess_rate::text AS cess_rate
           FROM tax_categories tc
           LEFT JOIN tax_rates cur ON cur.tax_category_id = tc.id AND cur.effective_from <= $1::date
                AND (cur.effective_to IS NULL OR cur.effective_to > $1::date)
          ORDER BY tc.archived_at NULLS FIRST, tc.kind <> 'taxable', cur.gst_rate NULLS LAST, tc.name`,
        [date],
      );
      const { rows: rates } = await tx.query(
        `SELECT id, tax_category_id, gst_rate::text, cess_rate::text, effective_from, effective_to
           FROM tax_rates ORDER BY effective_from DESC`,
      );
      return cats.map((c) => ({ ...c, rates: rates.filter((r) => r.tax_category_id === c.id) }));
    });
  }

  async create(ctx: RequestContext, input: TaxCategoryInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("tax:manage");
      if (input.kind === "taxable" && input.gst_rate === undefined)
        throw validation("A taxable category needs a GST rate", [
          { field: "gst_rate", code: "required", message: "Enter the GST rate" },
        ]);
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
      if (input.kind === "taxable")
        await tx.query(
          "INSERT INTO tax_rates (id, organization_id, tax_category_id, gst_rate, cess_rate, effective_from) VALUES ($1,$2,$3,$4,$5,$6)",
          [
            newId(),
            ctx.orgId,
            id,
            rate(input.gst_rate!, "gst_rate"),
            rate(input.cess_rate ?? "0", "cess_rate"),
            input.effective_from ?? GST_RATES_EFFECTIVE_FROM,
          ],
        );
      await writeAudit(tx, ctx, {
        action: "tax_category.created",
        entityType: "tax_category",
        entityId: id,
        changes: { ...input },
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
      if (rows[0].kind !== "taxable")
        throw validation("Only taxable categories have rates", [
          { field: "gst_rate", code: "not_taxable", message: "This category carries no GST" },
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
      const values = {
        gst_rate: rate(input.gst_rate, "gst_rate"),
        cess_rate: rate(input.cess_rate ?? "0", "cess_rate"),
      };
      await tx.query(
        "INSERT INTO tax_rates (id, organization_id, tax_category_id, gst_rate, cess_rate, effective_from) VALUES ($1,$2,$3,$4,$5,$6)",
        [id, ctx.orgId, categoryId, values.gst_rate, values.cess_rate, input.effective_from],
      );
      await writeAudit(tx, ctx, {
        action: "tax_category.rate_added",
        entityType: "tax_category",
        entityId: categoryId,
        changes: { ...values, effective_from: input.effective_from },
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
}
