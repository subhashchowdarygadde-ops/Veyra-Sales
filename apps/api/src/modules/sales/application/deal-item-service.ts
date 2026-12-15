import { Decimal } from "@veyra-sales/money";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { AppError, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { decimal4, loadProduct, priceFor } from "../../catalogue/index.js";
import { assertReadable, assertWritable, loadDeal, ownersFor } from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";

/**
 * Products on a deal (scenario 2: create deal -> add products -> generate quotation). The deal's
 * value becomes the sum of its lines before tax, so the pipeline reflects what is being quoted.
 * Lines are a working list; the quotation snapshots them with taxes when it is generated.
 */
export interface DealItemInput {
  product_id?: string | null;
  name?: string;
  description?: string | null;
  quantity: string;
  unit_price?: string;
  discount_percent?: string;
}

const COLUMNS = `di.id, di.position, di.product_id, p.sku, di.name, di.description, di.quantity::text, di.unit_price::text,
  di.discount_percent::text,
  round(di.quantity * di.unit_price * (100 - di.discount_percent) / 100, app_currency_minor_units(d.currency))::text AS amount`;
/** Lines of a deal; amounts are rounded to the deal currency's minor units. */
const LIST = `SELECT ${COLUMNS} FROM deal_items di JOIN deals d ON d.id = di.deal_id
  LEFT JOIN products p ON p.id = di.product_id WHERE di.deal_id = $1 ORDER BY di.position`;

export class DealItemService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext, dealId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const deal = await loadDeal(tx, dealId);
      assertReadable(owners, deal.owner_member_id, "Deal");
      const { rows } = await tx.query(
        LIST,
        [dealId],
      );
      return { items: rows, value: deal.value, currency: deal.currency };
    });
  }

  /** Replace the deal's lines and recompute its value (NUMERIC arithmetic, rounded half-up). */
  async replace(ctx: RequestContext, dealId: string, items: DealItemInput[]) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const deal = await loadDeal(tx, dealId, true);
      assertReadable(owners, deal.owner_member_id, "Deal");
      await assertWritable(tx, grants, ctx.memberId, "deal:write", deal.owner_member_id);
      if (deal.status !== "open")
        throw new AppError("invalid_state_transition", "Products can only be changed on open deals");

      const resolved = [];
      for (const [i, it] of items.entries()) {
        const field = (f: string) => `items.${i}.${f}`;
        let name = it.name;
        let unitPrice = it.unit_price;
        let description = it.description;
        if (it.product_id) {
          const product = await loadProduct(tx, it.product_id).catch(() => {
            throw validation("Product not found", [
              { field: field("product_id"), code: "not_found", message: "Choose a product" },
            ]);
          });
          if (!product.is_active)
            throw validation(`${product.name} is inactive`, [
              { field: field("product_id"), code: "inactive", message: "Choose an active product" },
            ]);
          if (it.discount_percent && !new Decimal(it.discount_percent).isZero() && !product.discount_allowed)
            throw validation(`${product.name} does not allow discounts`, [
              {
                field: field("discount_percent"),
                code: "discount_not_allowed",
                message: "This product is not eligible for discounts",
              },
            ]);
          name ??= product.name;
          description ??= product.description;
          unitPrice ??= (await priceFor(tx, deal.company_id, it.product_id, deal.currency))?.unit_price;
        }
        if (!name)
          throw validation("Enter a name", [
            { field: field("name"), code: "required", message: "Enter a name" },
          ]);
        if (unitPrice === undefined)
          throw validation("Enter a unit price", [
            { field: field("unit_price"), code: "required", message: "Enter a unit price" },
          ]);
        const discount = new Decimal(it.discount_percent ?? "0");
        if (discount.isNegative() || discount.greaterThan(100) || discount.decimalPlaces() > 4)
          throw validation("Discount must be between 0 and 100%", [
            { field: field("discount_percent"), code: "invalid_discount", message: "Enter 0 to 100" },
          ]);
        resolved.push({
          product_id: it.product_id ?? null,
          name,
          description: description ?? null,
          quantity: decimal4(it.quantity, field("quantity"), { positive: true }),
          unit_price: decimal4(unitPrice, field("unit_price")),
          discount_percent: discount.toFixed(4),
        });
      }
      await tx.query("DELETE FROM deal_items WHERE deal_id = $1", [dealId]);
      for (const [i, r] of resolved.entries())
        await tx.query(
          `INSERT INTO deal_items (id, organization_id, deal_id, position, product_id, name, description, quantity, unit_price, discount_percent)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            newId(),
            ctx.orgId,
            dealId,
            i + 1,
            r.product_id,
            r.name,
            r.description,
            r.quantity,
            r.unit_price,
            r.discount_percent,
          ],
        );
      const { rows: total } = await tx.query<{ value: string }>(
        `SELECT coalesce(sum(round(quantity * unit_price * (100 - discount_percent) / 100, app_currency_minor_units($2))), 0)::text AS value
           FROM deal_items WHERE deal_id = $1`,
        [dealId, deal.currency],
      );
      const value = resolved.length ? total[0]!.value : deal.value;
      if (value !== deal.value)
        await tx.query("UPDATE deals SET value = $2, updated_by = $3 WHERE id = $1", [
          dealId,
          value,
          ctx.userId,
        ]);
      await writeAudit(tx, ctx, {
        action: "deal.items_replaced",
        entityType: "deal",
        entityId: dealId,
        changes: { items: resolved.length, value: { from: deal.value, to: value } },
      });
      const { rows } = await tx.query(
        LIST,
        [dealId],
      );
      return { items: rows, value, currency: deal.currency };
    });
  }
}
