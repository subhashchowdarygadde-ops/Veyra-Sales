import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants } from "../../organization/index.js";
import { decimal4 } from "./product-service.js";

/**
 * Price lists give customer-specific prices: a company may be assigned one list, and its prices
 * override the product's selling price on new quotation lines. Lists hold only the products whose
 * price differs; everything else falls back to the selling price.
 */
export interface PriceListInput {
  name: string;
  description?: string | null;
  currency?: string;
  prices_include_tax?: boolean;
}

export interface PriceListItemInput {
  product_id: string;
  unit_price: string;
}

/** Unit price for a product for a given company: the company's price list, else the selling price. */
/**
 * The customer's price for a product in a document currency: the customer's price list when it is
 * in that currency, otherwise the product's selling price when the product is priced in that
 * currency. Prices are never converted between currencies; null means the user enters the price.
 */
export async function priceFor(
  tx: Tx,
  companyId: string | null,
  productId: string,
  currency?: string,
): Promise<{
  unit_price: string;
  source: "price_list" | "selling_price";
  price_list_id: string | null;
} | null> {
  const { rows } = await tx.query<{
    selling_price: string;
    product_currency: string;
    list_price: string | null;
    list_currency: string | null;
    price_list_id: string | null;
  }>(
    `SELECT p.selling_price::text AS selling_price, p.currency AS product_currency, pli.unit_price::text AS list_price,
            pl.currency AS list_currency, pl.id AS price_list_id
       FROM products p
       LEFT JOIN companies c ON c.id = $1
       LEFT JOIN price_lists pl ON pl.id = c.price_list_id AND pl.archived_at IS NULL
       LEFT JOIN price_list_items pli ON pli.price_list_id = pl.id AND pli.product_id = p.id
      WHERE p.id = $2`,
    [companyId, productId],
  );
  const row = rows[0];
  if (!row) throw notFound("Product");
  if (row.list_price !== null && (!currency || row.list_currency === currency))
    return { unit_price: row.list_price, source: "price_list", price_list_id: row.price_list_id };
  if (!currency || row.product_currency === currency)
    return { unit_price: row.selling_price, source: "selling_price", price_list_id: null };
  return null;
}

export class PriceListService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:read");
      const { rows } = await tx.query(
        `SELECT pl.id, pl.name, pl.description, pl.currency, pl.prices_include_tax, pl.archived_at, pl.created_at,
                (SELECT count(*)::int FROM price_list_items i WHERE i.price_list_id = pl.id) AS item_count,
                (SELECT count(*)::int FROM companies c WHERE c.price_list_id = pl.id) AS company_count
           FROM price_lists pl ORDER BY pl.archived_at NULLS FIRST, pl.name`,
      );
      return rows;
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:read");
      const { rows } = await tx.query(
        "SELECT id, name, description, currency, prices_include_tax, archived_at, created_at, updated_at FROM price_lists WHERE id = $1",
        [id],
      );
      if (!rows[0]) throw notFound("Price list");
      const { rows: items } = await tx.query(
        `SELECT pli.product_id, p.name AS product_name, p.sku, p.unit, p.selling_price::text AS selling_price,
                pli.unit_price::text AS unit_price
           FROM price_list_items pli JOIN products p ON p.id = pli.product_id
          WHERE pli.price_list_id = $1 ORDER BY p.name`,
        [id],
      );
      const { rows: companies } = await tx.query(
        "SELECT id, name FROM companies WHERE price_list_id = $1 ORDER BY name",
        [id],
      );
      return { ...rows[0], items, companies };
    });
  }

  async create(ctx: RequestContext, input: PriceListInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:write");
      const id = newId();
      try {
        await tx.query(
          `INSERT INTO price_lists (id, organization_id, name, description, currency, prices_include_tax)
           VALUES ($1, $2, $3, $4, coalesce($5, (SELECT default_currency FROM organizations WHERE id = $2)), $6)`,
          [
            id,
            ctx.orgId,
            input.name,
            input.description ?? null,
            input.currency ?? null,
            input.prices_include_tax ?? false,
          ],
        );
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppError("conflict", "A price list with this name already exists");
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "price_list.created",
        entityType: "price_list",
        entityId: id,
        changes: { ...input },
      });
      return { id };
    });
  }

  async update(ctx: RequestContext, id: string, patch: Partial<PriceListInput> & { archived?: boolean }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:write");
      const { rows } = await tx.query(
        "SELECT name, description, archived_at FROM price_lists WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!rows[0]) throw notFound("Price list");
      try {
        await tx.query(
          `UPDATE price_lists SET name = coalesce($2, name), description = CASE WHEN $3 THEN $4 ELSE description END,
                  archived_at = CASE WHEN $5::boolean IS NULL THEN archived_at WHEN $5 THEN coalesce(archived_at, now()) ELSE NULL END
            WHERE id = $1`,
          [id, patch.name ?? null, "description" in patch, patch.description ?? null, patch.archived ?? null],
        );
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppError("conflict", "A price list with this name already exists");
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "price_list.updated",
        entityType: "price_list",
        entityId: id,
        changes: { ...patch },
      });
      return { id };
    });
  }

  /** Replace the list's prices in one go (the UI edits the whole table and saves). */
  async setItems(ctx: RequestContext, id: string, items: PriceListItemInput[]) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:write");
      const { rows } = await tx.query("SELECT 1 FROM price_lists WHERE id = $1 FOR UPDATE", [id]);
      if (!rows[0]) throw notFound("Price list");
      const seen = new Set<string>();
      const normalized = items.map((it, i) => {
        if (seen.has(it.product_id))
          throw validation("A product appears twice", [
            { field: `items.${i}.product_id`, code: "duplicate", message: "Each product can appear once" },
          ]);
        seen.add(it.product_id);
        return { product_id: it.product_id, unit_price: decimal4(it.unit_price, `items.${i}.unit_price`) };
      });
      if (normalized.length) {
        const { rows: found } = await tx.query<{ id: string }>(
          "SELECT id FROM products WHERE id = ANY($1::uuid[])",
          [normalized.map((n) => n.product_id)],
        );
        const known = new Set(found.map((f) => f.id));
        const missing = normalized.findIndex((n) => !known.has(n.product_id));
        if (missing >= 0)
          throw validation("Product not found", [
            {
              field: `items.${missing}.product_id`,
              code: "not_found",
              message: "Choose an existing product",
            },
          ]);
      }
      const { rows: before } = await tx.query(
        "SELECT product_id, unit_price::text AS unit_price FROM price_list_items WHERE price_list_id = $1",
        [id],
      );
      await tx.query("DELETE FROM price_list_items WHERE price_list_id = $1", [id]);
      for (const n of normalized)
        await tx.query(
          "INSERT INTO price_list_items (organization_id, price_list_id, product_id, unit_price) VALUES ($1, $2, $3, $4)",
          [ctx.orgId, id, n.product_id, n.unit_price],
        );
      await writeAudit(tx, ctx, {
        action: "price_list.items_replaced",
        entityType: "price_list",
        entityId: id,
        changes: { from: before, to: normalized },
      });
      return { id, item_count: normalized.length };
    });
  }

  /** What a company would pay for a product today (used by the quotation builder). */
  async quote(ctx: RequestContext, companyId: string | null, productId: string, currency?: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:read");
      return priceFor(tx, companyId, productId, currency);
    });
  }
}
