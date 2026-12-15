import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { orgToday } from "../../catalogue/index.js";
import {
  assertReadable,
  assertWritable,
  cursorFilter,
  decodeCursor,
  likePattern,
  ownerFilter,
  ownersFor,
  toPage,
} from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";
import { loadItems, TAX_HEADER_INSERT, taxHeaderColumns } from "./document-builder.js";
import { loadQuotation } from "./quotation-service.js";
import { docEvents, loadSettings, nextDocumentNumber, recordDocEvent } from "./sales-common.js";

/**
 * Sales orders (spec module H): a lightweight confirmation of an accepted quotation, with order
 * and expected delivery dates. No inventory, stock or fulfilment logistics.
 *   confirmed ──▶ in_progress ──▶ fulfilled
 *   confirmed | in_progress ──▶ cancelled (reason required; the quotation can be ordered again)
 * Invoices are created from an order by the billing module (POST /sales-orders/:id/invoice).
 */
export type OrderStatus = "confirmed" | "in_progress" | "fulfilled" | "cancelled";

const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  confirmed: ["in_progress", "fulfilled", "cancelled"],
  in_progress: ["fulfilled", "cancelled"],
  fulfilled: [],
  cancelled: [],
};

export interface OrderFromQuotationInput {
  order_date?: string;
  expected_delivery_date?: string | null;
  customer_po_number?: string | null;
  notes?: string | null;
}

export interface OrderListQuery {
  q?: string;
  status?: OrderStatus;
  company_id?: string;
  owner_member_id?: string;
  limit: number;
  cursor?: string;
}

const ORDER_COLUMNS = `so.id, so.number, so.company_id, co.name AS company_name, so.contact_id, so.deal_id, so.quotation_id,
  q.number AS quotation_number, qv.version AS quotation_version, so.owner_member_id, so.status, so.order_date,
  so.expected_delivery_date, so.customer_po_number, so.prices_include_tax, ${taxHeaderColumns("so")},
  so.supplier, so.customer, so.subtotal::text, so.discount_total::text, so.taxable_total::text, so.tax_totals,
  so.tax_total::text, so.round_off::text, so.grand_total::text, so.terms, so.notes, so.cancel_reason, so.created_at,
  so.updated_at,
  (SELECT u.name FROM organization_members m JOIN users u ON u.id = m.user_id WHERE m.id = so.owner_member_id) AS owner_name`;
const ORDER_FROM = `sales_orders so JOIN companies co ON co.id = so.company_id
  LEFT JOIN quotations q ON q.id = so.quotation_id LEFT JOIN quotation_versions qv ON qv.id = so.quotation_version_id`;

async function loadOrder(tx: Tx, id: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM sales_orders WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(`SELECT ${ORDER_COLUMNS} FROM ${ORDER_FROM} WHERE so.id = $1`, [id]);
  if (!rows[0]) throw notFound("Sales order");
  return rows[0];
}

export class SalesOrderService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Scenario 3: accepted quotation -> sales order. Amounts are copied from the accepted version. */
  async createFromQuotation(ctx: RequestContext, quotationId: string, input: OrderFromQuotationInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("sales_order:write");
      const quoteOwners = await ownersFor(tx, grants, ctx.memberId, "quotation:read");
      const today = await orgToday(tx, this.clock.now());
      const q = await loadQuotation(tx, quotationId, today, true);
      assertReadable(quoteOwners, q.owner_member_id, "Quotation");
      await assertWritable(tx, grants, ctx.memberId, "sales_order:write", q.owner_member_id);
      if (q.status !== "accepted")
        throw new AppError("invalid_state_transition", "Only an accepted quotation can become a sales order");
      const settings = await loadSettings(tx, ctx.orgId);
      if (!settings.sales_orders_enabled)
        throw new AppError("invalid_state_transition", "Sales orders are turned off in sales settings");
      const orderDate = input.order_date ?? today;
      if (input.expected_delivery_date && input.expected_delivery_date < orderDate)
        throw validation("Expected delivery is before the order date", [
          {
            field: "expected_delivery_date",
            code: "before_order_date",
            message: "Choose a date on or after the order date",
          },
        ]);
      const id = newId();
      const number = await nextDocumentNumber(
        tx,
        ctx.orgId,
        "sales_order",
        settings.sales_order_prefix,
        orderDate,
        settings.fy_start_month,
        { pattern: settings.number_pattern, maxLength: settings.number_max_length },
      );
      try {
        await tx.query(
          `INSERT INTO sales_orders (id, organization_id, number, company_id, contact_id, deal_id, quotation_id, quotation_version_id,
             owner_member_id, status, order_date, expected_delivery_date, customer_po_number, prices_include_tax,
             ${TAX_HEADER_INSERT}, supplier, customer, document_discount_type, document_discount_value, round_off_enabled,
             subtotal, discount_total, taxable_total, tax_totals, tax_total, round_off, grand_total, terms, notes, created_by, updated_by)
           SELECT $1, q.organization_id, $2, q.company_id, q.contact_id, q.deal_id, q.id, v.id, q.owner_member_id, 'confirmed', $3,
                  $4, $5, v.prices_include_tax, v.currency, v.exchange_rate, v.tax_regime, v.tax_treatment,
                  v.place_of_supply_region, v.place_of_supply_country, v.sales_tax_rate_id, v.supplier, v.customer,
                  v.document_discount_type, v.document_discount_value, v.round_off_enabled, v.subtotal, v.discount_total,
                  v.taxable_total, v.tax_totals, v.tax_total, v.round_off, v.grand_total, v.terms, coalesce($6, v.notes), $7, $7
             FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id WHERE q.id = $8`,
          [
            id,
            number,
            orderDate,
            input.expected_delivery_date ?? null,
            input.customer_po_number ?? null,
            input.notes ?? null,
            ctx.userId,
            quotationId,
          ],
        );
      } catch (err) {
        if (isUniqueViolation(err, "sales_orders_one_per_quotation"))
          throw new AppError("conflict", "This quotation already has a sales order");
        throw err;
      }
      await tx.query(
        `INSERT INTO document_items (id, organization_id, sales_order_id, position, product_id, name, description, item_code, unit,
           quantity, unit_price, discount_type, discount_value, tax_category_id, tax_category_name, tax_rates, gross,
           line_discount, document_discount, taxable, taxes, tax_total, total)
         SELECT gen_random_uuid(), organization_id, $1, position, product_id, name, description, item_code, unit, quantity, unit_price,
                discount_type, discount_value, tax_category_id, tax_category_name, tax_rates, gross, line_discount,
                document_discount, taxable, taxes, tax_total, total
           FROM document_items WHERE quotation_version_id = $2 ORDER BY position`,
        [id, q.current_version_id],
      );
      const now = this.clock.now();
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "sales_order",
        documentId: id,
        event: "created",
        actorType: "user",
        actorId: ctx.userId,
        note: `From quotation ${q.number} v${q.version}`,
        at: now,
      });
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: quotationId,
        version: q.version,
        event: "converted_to_sales_order",
        actorType: "user",
        actorId: ctx.userId,
        note: number,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "sales_order.created",
        entityType: "sales_order",
        entityId: id,
        changes: {
          number,
          quotation_id: quotationId,
          quotation_version: q.version,
          grand_total: q.grand_total,
          order_date: orderDate,
        },
      });
      await enqueueEvent(tx, ctx, {
        type: "sales_order.created",
        subjectType: "sales_order",
        subjectId: id,
        data: {
          sales_order_id: id,
          number,
          quotation_id: quotationId,
          company_id: q.company_id,
          grand_total: q.grand_total,
          currency: q.currency,
        },
      });
      return this.getIn(tx, id);
    });
  }

  private async getIn(tx: Tx, id: string) {
    const order = await loadOrder(tx, id);
    return { ...order, items: await loadItems(tx, { sales_order_id: id }) };
  }

  async list(ctx: RequestContext, query: OrderListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "sales_order:read");
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "so.owner_member_id", params)];
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(
          `(so.number ILIKE $${params.length} OR co.name ILIKE $${params.length} OR so.customer_po_number ILIKE $${params.length})`,
        );
      }
      for (const col of ["status", "company_id", "owner_member_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`so.${col} = $${params.length}`);
        }
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "so", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${ORDER_COLUMNS} FROM ${ORDER_FROM} WHERE ${where.join(" AND ")} ORDER BY so.created_at DESC, so.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, query.limit);
    });
  }

  private async readable(tx: Tx, ctx: RequestContext, id: string, lock = false) {
    const grants = await loadGrants(tx, ctx.memberId);
    const owners = await ownersFor(tx, grants, ctx.memberId, "sales_order:read");
    const order = await loadOrder(tx, id, lock);
    assertReadable(owners, order.owner_member_id, "Sales order");
    return { grants, order };
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.readable(tx, ctx, id);
      return { ...(await this.getIn(tx, id)), history: await docEvents(tx, id) };
    });
  }

  async update(
    ctx: RequestContext,
    id: string,
    patch: {
      expected_delivery_date?: string | null;
      customer_po_number?: string | null;
      notes?: string | null;
    },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { grants, order } = await this.readable(tx, ctx, id, true);
      await assertWritable(tx, grants, ctx.memberId, "sales_order:write", order.owner_member_id);
      if (["fulfilled", "cancelled"].includes(order.status))
        throw new AppError("invalid_state_transition", `A ${order.status} order cannot be changed`);
      if (patch.expected_delivery_date && patch.expected_delivery_date < order.order_date)
        throw validation("Expected delivery is before the order date", [
          {
            field: "expected_delivery_date",
            code: "before_order_date",
            message: "Choose a date on or after the order date",
          },
        ]);
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const k of ["expected_delivery_date", "customer_po_number", "notes"] as const)
        if (k in patch && patch[k] !== order[k]) changes[k] = { from: order[k], to: patch[k] ?? null };
      const cols = Object.keys(changes);
      if (cols.length) {
        await tx.query(
          `UPDATE sales_orders SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_by = $${cols.length + 2} WHERE id = $1`,
          [id, ...cols.map((c) => changes[c]!.to), ctx.userId],
        );
        await recordDocEvent(tx, ctx.orgId, {
          documentType: "sales_order",
          documentId: id,
          event: "updated",
          actorType: "user",
          actorId: ctx.userId,
          note: cols.join(", "),
          at: this.clock.now(),
        });
        await writeAudit(tx, ctx, {
          action: "sales_order.updated",
          entityType: "sales_order",
          entityId: id,
          changes,
        });
      }
      return this.getIn(tx, id);
    });
  }

  async setStatus(ctx: RequestContext, id: string, input: { status: OrderStatus; reason?: string | null }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { grants, order } = await this.readable(tx, ctx, id, true);
      await assertWritable(tx, grants, ctx.memberId, "sales_order:write", order.owner_member_id);
      const from = order.status as OrderStatus;
      if (!TRANSITIONS[from].includes(input.status))
        throw new AppError(
          "invalid_state_transition",
          `A ${from.replace("_", " ")} order cannot become ${input.status.replace("_", " ")}`,
        );
      if (input.status === "cancelled" && !input.reason?.trim())
        throw validation("Give a reason for cancelling", [
          { field: "reason", code: "required", message: "Enter a reason" },
        ]);
      await tx.query(
        "UPDATE sales_orders SET status = $2, cancel_reason = $3, updated_by = $4 WHERE id = $1",
        [id, input.status, input.status === "cancelled" ? input.reason!.trim() : null, ctx.userId],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "sales_order",
        documentId: id,
        event: input.status,
        actorType: "user",
        actorId: ctx.userId,
        note: input.reason ?? null,
        at: this.clock.now(),
      });
      await writeAudit(tx, ctx, {
        action: `sales_order.${input.status}`,
        entityType: "sales_order",
        entityId: id,
        changes: { status: { from, to: input.status } },
        reason: input.reason ?? null,
      });
      await enqueueEvent(tx, ctx, {
        type: "sales_order.status_changed",
        subjectType: "sales_order",
        subjectId: id,
        data: { sales_order_id: id, number: order.number, from, to: input.status },
      });
      return this.getIn(tx, id);
    });
  }
}
