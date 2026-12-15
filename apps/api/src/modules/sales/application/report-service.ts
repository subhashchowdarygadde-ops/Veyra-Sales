import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { orgToday } from "../../catalogue/index.js";
import { ownerFilter, ownersFor } from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";

interface ValueRow {
  currency: string;
  value: string;
}

/**
 * Fold rows that are split by currency into one row per key with `values: [{currency, value}]`.
 * Amounts in different currencies are never added together (no exchange-rate conversion).
 */
function byCurrency<R extends { currency: string; value: string; count: number }>(
  rows: R[],
  key: (r: R) => string,
): (Omit<R, "currency" | "value"> & { values: ValueRow[] })[] {
  const out = new Map<string, Omit<R, "currency" | "value"> & { values: ValueRow[] }>();
  for (const r of rows) {
    const { currency, value, count, ...rest } = r;
    const k = key(r);
    const e = out.get(k);
    if (e) {
      e.count += count;
      e.values.push({ currency, value });
    } else
      out.set(k, {
        ...(rest as Omit<R, "currency" | "value" | "count">),
        count,
        values: [{ currency, value }],
      } as never);
  }
  return [...out.values()];
}

/**
 * Sales reporting (Phase 3) for a date range: quotation funnel (by first issue date), win rate
 * (accepted / decided, where expired counts as decided), sales orders (by order date), and top
 * products and salespeople (accepted quotations, by acceptance date). Every figure is computed by PostgreSQL NUMERIC from stored
 * document totals and respects the caller's quotation / sales order read scope. Values are reported
 * per document currency and never converted.
 */
export class SalesReportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async summary(ctx: RequestContext, range: { from?: string; to?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("report:read");
      const today = await orgToday(tx, this.clock.now());
      const to = range.to ?? today;
      const from = range.from ?? `${to.slice(0, 7)}-01`;
      if (from > to)
        throw validation("The start date is after the end date", [
          { field: "from", code: "invalid_range", message: "Choose a start date before the end date" },
        ]);

      const qOwners = await ownersFor(tx, grants, ctx.memberId, "quotation:read");
      const qp: unknown[] = [today, from, to];
      const qScope = ownerFilter(qOwners, "q.owner_member_id", qp);
      const { rows: funnelRows } = await tx.query<{
        status: string;
        currency: string;
        count: number;
        value: string;
      }>(
        `SELECT CASE WHEN q.status = 'sent' AND v.valid_until < $1::date THEN 'expired' ELSE q.status END AS status,
                v.currency, count(*)::int AS count, coalesce(sum(v.grand_total), 0)::text AS value
           FROM organizations o, quotations q
           JOIN quotation_versions v ON v.id = q.current_version_id
          WHERE o.id = app_current_org() AND ${qScope}
            AND (SELECT v1.issue_date FROM quotation_versions v1 WHERE v1.quotation_id = q.id AND v1.version = 1)
                BETWEEN $2::date AND $3::date
          GROUP BY 1, 2 ORDER BY 1, 2`,
        qp,
      );
      const funnel = byCurrency(funnelRows, (r) => r.status);
      const count = (s: string) => funnel.find((f) => f.status === s)?.count ?? 0;
      const decided = count("accepted") + count("rejected") + count("expired");
      const { rows: winRate } = await tx.query<{ rate: string | null }>(
        "SELECT CASE WHEN $2::int = 0 THEN NULL ELSE round($1::numeric * 100 / $2::int, 1)::text END AS rate",
        [count("accepted"), decided],
      );

      const { rows: topProducts } = await tx.query(
        `SELECT coalesce(di.product_id::text, di.name) AS key, di.product_id, max(di.name) AS name, v.currency,
                sum(di.quantity)::text AS quantity, sum(di.taxable)::text AS taxable_value, count(DISTINCT q.id)::int AS quotations
           FROM organizations o, quotations q
           JOIN quotation_versions v ON v.id = q.current_version_id
           JOIN document_items di ON di.quotation_version_id = v.id
          WHERE o.id = app_current_org() AND q.status = 'accepted' AND ${qScope} AND $1::date IS NOT NULL
            AND q.decided_at >= ($2::date::timestamp AT TIME ZONE o.timezone)
            AND q.decided_at < (($3::date + 1)::timestamp AT TIME ZONE o.timezone)
          GROUP BY 1, 2, v.currency ORDER BY v.currency, sum(di.taxable) DESC LIMIT 10`,
        qp,
      );
      const { rows: salespersonRows } = await tx.query<{
        owner_member_id: string;
        name: string;
        currency: string;
        count: number;
        value: string;
      }>(
        `SELECT q.owner_member_id, u.name, v.currency, count(*)::int AS count, sum(v.grand_total)::text AS value
           FROM organizations o, quotations q
           JOIN quotation_versions v ON v.id = q.current_version_id
           JOIN organization_members m ON m.id = q.owner_member_id JOIN users u ON u.id = m.user_id
          WHERE o.id = app_current_org() AND q.status = 'accepted' AND ${qScope} AND $1::date IS NOT NULL
            AND q.decided_at >= ($2::date::timestamp AT TIME ZONE o.timezone)
            AND q.decided_at < (($3::date + 1)::timestamp AT TIME ZONE o.timezone)
          GROUP BY 1, 2, 3 ORDER BY 3, sum(v.grand_total) DESC`,
        qp,
      );
      const bySalesperson = byCurrency(salespersonRows, (r) => r.owner_member_id).map(
        ({ count, values, ...r }) => ({ ...r, accepted_count: count, accepted_values: values }),
      );

      let orders: ReturnType<
        typeof byCurrency<{ status: string; currency: string; count: number; value: string }>
      > = [];
      if (grants.has("sales_order:read")) {
        const soOwners = await ownersFor(tx, grants, ctx.memberId, "sales_order:read");
        const sp: unknown[] = [from, to];
        const soScope = ownerFilter(soOwners, "so.owner_member_id", sp);
        const { rows } = await tx.query<{ status: string; currency: string; count: number; value: string }>(
          `SELECT status, currency, count(*)::int AS count, sum(grand_total)::text AS value FROM sales_orders so
            WHERE ${soScope} AND so.order_date BETWEEN $1::date AND $2::date GROUP BY 1, 2 ORDER BY 1, 2`,
          sp,
        );
        orders = byCurrency(rows, (r) => r.status);
      }
      return {
        from,
        to,
        base_currency: (
          await tx.query("SELECT default_currency FROM organizations WHERE id = app_current_org()")
        ).rows[0]!.default_currency,
        quotations: funnel,
        win_rate_percent: winRate[0]!.rate,
        sales_orders: orders,
        top_products: topProducts.map(({ key: _k, ...r }) => r),
        by_salesperson: bySalesperson,
      };
    });
  }
}
