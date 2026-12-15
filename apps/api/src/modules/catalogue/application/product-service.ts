import { Decimal } from "@veyra-sales/money";
import { diff, writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { cursorFilter, decodeCursor, likePattern, toPage } from "../../crm/index.js";
import { loadGrants, type Grants } from "../../organization/index.js";

/**
 * Products and services (spec module F). No inventory or warehouse management: a product is a
 * priced, taxed line that quotations, orders and invoices refer to and snapshot.
 */
export interface ProductInput {
  type: "goods" | "service";
  name: string;
  sku?: string | null;
  description?: string | null;
  category_id?: string | null;
  unit?: string;
  /** Classification code: HSN/SAC in India, a commodity or internal code elsewhere. */
  item_code?: string | null;
  selling_price: string;
  cost_price?: string | null;
  tax_category_id: string;
  discount_allowed?: boolean;
  is_active?: boolean;
}

const COLUMNS = `p.id, p.type, p.name, p.sku, p.description, p.category_id, pc.name AS category_name, p.unit, p.item_code,
  p.selling_price::text AS selling_price, p.cost_price::text AS cost_price, p.currency, p.tax_category_id,
  tc.name AS tax_category_name, tc.kind AS tax_kind, p.discount_allowed, p.is_active, p.created_at, p.updated_at`;
const FROM = `products p JOIN tax_categories tc ON tc.id = p.tax_category_id LEFT JOIN product_categories pc ON pc.id = p.category_id`;

/** Units of measurement offered in the UI (GST UQC codes). Any 2–8 letter code is accepted. */
export const UNITS = [
  "NOS",
  "PCS",
  "HRS",
  "DAY",
  "MON",
  "YRS",
  "KGS",
  "MTR",
  "LTR",
  "BOX",
  "SET",
  "UNT",
  "OTH",
];

/** Unit prices and quantities carry up to 4 decimals; normalised as strings, never floats. */
export function decimal4(value: string, field: string, opts: { positive?: boolean } = {}): string {
  let d: Decimal;
  try {
    d = new Decimal(value);
  } catch {
    throw validation("Enter a number", [{ field, code: "invalid_number", message: "Enter a number" }]);
  }
  if (
    !d.isFinite() ||
    d.isNegative() ||
    (opts.positive && d.isZero()) ||
    d.decimalPlaces() > 4 ||
    d.greaterThan("99999999999999")
  )
    throw validation(`Enter a valid ${opts.positive ? "positive " : ""}number with at most 4 decimals`, [
      {
        field,
        code: "invalid_number",
        message: `Enter a ${opts.positive ? "positive " : ""}number with at most 4 decimals`,
      },
    ]);
  return d.toFixed(4);
}

/**
 * Item code checks depend on the organization's country. India: HSN for goods (4, 6 or 8 digits),
 * SAC for services (6 digits, starting 99). Elsewhere the route's format check is enough.
 */
export async function validateItemCode(tx: Tx, type: "goods" | "service", code: string | null | undefined) {
  if (!code) return;
  const { rows } = await tx.query("SELECT country FROM organizations WHERE id = app_current_org()");
  if (rows[0]?.country !== "IN") return;
  const ok = type === "service" ? /^99[0-9]{4}$/.test(code) : /^([0-9]{4}|[0-9]{6}|[0-9]{8})$/.test(code);
  if (!ok)
    throw validation(
      type === "service" ? "SAC codes are 6 digits starting with 99" : "HSN codes are 4, 6 or 8 digits",
      [
        {
          field: "item_code",
          code: "invalid_hsn_sac",
          message: type === "service" ? "Enter a 6-digit SAC such as 998314" : "Enter a 4, 6 or 8 digit HSN",
        },
      ],
    );
}

/** Cost price is a field-level permission (product:read_cost). */
export function redactCost<T extends { cost_price?: unknown }>(grants: Grants, row: T): T {
  return grants.has("product:read_cost") ? row : { ...row, cost_price: null };
}

export async function loadProduct(tx: Tx, id: string) {
  const { rows } = await tx.query(`SELECT ${COLUMNS} FROM ${FROM} WHERE p.id = $1`, [id]);
  if (!rows[0]) throw notFound("Product");
  return rows[0];
}

async function assertRefs(tx: Tx, input: Partial<ProductInput>) {
  if (input.tax_category_id) {
    const { rows } = await tx.query("SELECT archived_at FROM tax_categories WHERE id = $1", [
      input.tax_category_id,
    ]);
    if (!rows[0] || rows[0].archived_at)
      throw validation("Tax category not found", [
        { field: "tax_category_id", code: "not_found", message: "Choose an active tax category" },
      ]);
  }
  if (input.category_id) {
    const { rows } = await tx.query("SELECT 1 FROM product_categories WHERE id = $1", [input.category_id]);
    if (!rows[0])
      throw validation("Category not found", [
        { field: "category_id", code: "not_found", message: "Choose a category" },
      ]);
  }
}

function skuConflict(err: unknown): never {
  if (isUniqueViolation(err, "products_sku_uniq"))
    throw new AppError("conflict", "Another product already uses this SKU", [
      { field: "sku", code: "duplicate", message: "SKU or service code must be unique" },
    ]);
  throw err;
}

export interface ProductListQuery {
  q?: string;
  type?: "goods" | "service";
  category_id?: string;
  active?: boolean;
  limit: number;
  cursor?: string;
}

export class ProductService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext, query: ProductListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("product:read");
      const params: unknown[] = [];
      const where: string[] = [];
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(
          `(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length} OR p.item_code ILIKE $${params.length})`,
        );
      }
      if (query.type) {
        params.push(query.type);
        where.push(`p.type = $${params.length}`);
      }
      if (query.category_id) {
        params.push(query.category_id);
        where.push(`p.category_id = $${params.length}`);
      }
      if (query.active !== undefined) {
        params.push(query.active);
        where.push(`p.is_active = $${params.length}`);
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "p", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${COLUMNS} FROM ${FROM} WHERE ${where.join(" AND ")} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`,
        params,
      );
      const page = toPage(rows, query.limit);
      return { ...page, items: page.items.map((r) => redactCost(grants, r)) };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("product:read");
      const product = await loadProduct(tx, id);
      const { rows: prices } = await tx.query(
        `SELECT pl.id AS price_list_id, pl.name AS price_list_name, pli.unit_price::text AS unit_price
           FROM price_list_items pli JOIN price_lists pl ON pl.id = pli.price_list_id
          WHERE pli.product_id = $1 ORDER BY pl.name`,
        [id],
      );
      return { ...redactCost(grants, product), price_lists: prices };
    });
  }

  async create(ctx: RequestContext, input: ProductInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("product:write");
      await validateItemCode(tx, input.type, input.item_code);
      await assertRefs(tx, input);
      const id = newId();
      const values = {
        selling_price: decimal4(input.selling_price, "selling_price"),
        cost_price: input.cost_price ? decimal4(input.cost_price, "cost_price") : null,
      };
      try {
        await tx.query(
          `INSERT INTO products (id, organization_id, type, name, sku, description, category_id, unit, item_code, selling_price,
             cost_price, tax_category_id, discount_allowed, is_active, created_by, updated_by, currency)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,
                   (SELECT default_currency FROM organizations WHERE id = $2))`,
          [
            id,
            ctx.orgId,
            input.type,
            input.name,
            input.sku ?? null,
            input.description ?? null,
            input.category_id ?? null,
            input.unit ?? "NOS",
            input.item_code ?? null,
            values.selling_price,
            values.cost_price,
            input.tax_category_id,
            input.discount_allowed ?? true,
            input.is_active ?? true,
            ctx.userId,
          ],
        );
      } catch (err) {
        skuConflict(err);
      }
      await writeAudit(tx, ctx, {
        action: "product.created",
        entityType: "product",
        entityId: id,
        changes: { ...input, ...values },
      });
      await enqueueEvent(tx, ctx, {
        type: "product.created",
        subjectType: "product",
        subjectId: id,
        data: {
          product_id: id,
          name: input.name,
          sku: input.sku ?? null,
          selling_price: values.selling_price,
        },
      });
      return redactCost(grants, await loadProduct(tx, id));
    });
  }

  async update(ctx: RequestContext, id: string, patch: Partial<ProductInput>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("product:write");
      await tx.query("SELECT 1 FROM products WHERE id = $1 FOR UPDATE", [id]);
      const before = await loadProduct(tx, id);
      const next: Record<string, unknown> = { ...patch };
      if (patch.selling_price !== undefined)
        next.selling_price = decimal4(patch.selling_price, "selling_price");
      if (patch.cost_price !== undefined) {
        if (!grants.has("product:read_cost"))
          throw new AppError("forbidden", "You cannot change cost prices");
        next.cost_price = patch.cost_price ? decimal4(patch.cost_price, "cost_price") : null;
      }
      await validateItemCode(
        tx,
        (patch.type ?? before.type) as "goods" | "service",
        "item_code" in patch ? patch.item_code : before.item_code,
      );
      await assertRefs(tx, patch);
      const changes = diff(before, next);
      if (Object.keys(changes).length) {
        const cols = Object.keys(changes);
        try {
          await tx.query(
            `UPDATE products SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_by = $${cols.length + 2} WHERE id = $1`,
            [id, ...cols.map((c) => changes[c]!.to), ctx.userId],
          );
        } catch (err) {
          skuConflict(err);
        }
        await writeAudit(tx, ctx, {
          action: "product.updated",
          entityType: "product",
          entityId: id,
          changes,
        });
      }
      return redactCost(grants, await loadProduct(tx, id));
    });
  }

  async categories(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:read");
      const { rows } = await tx.query(
        `SELECT pc.id, pc.name, count(p.id)::int AS product_count
           FROM product_categories pc LEFT JOIN products p ON p.category_id = pc.id
          GROUP BY pc.id ORDER BY pc.name`,
      );
      return rows;
    });
  }

  async createCategory(ctx: RequestContext, name: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:write");
      const id = newId();
      try {
        await tx.query("INSERT INTO product_categories (id, organization_id, name) VALUES ($1, $2, $3)", [
          id,
          ctx.orgId,
          name,
        ]);
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppError("conflict", "A category with this name already exists");
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "product_category.created",
        entityType: "product_category",
        entityId: id,
        changes: { name },
      });
      return { id, name };
    });
  }
}
