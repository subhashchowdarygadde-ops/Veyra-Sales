import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { orgToday } from "../../catalogue/index.js";
import { ownerFilter, ownersFor } from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";

/**
 * Sales reporting (Phase 3) for a date range: quotation funnel (by first issue date), win rate
 * (accepted / decided, where expired counts as decided), sales orders (by order date), and top
 * products and salespeople (accepted quotations, by acceptance date). Every figure is computed by PostgreSQL NUMERIC from stored
 * document totals and respects the caller's quotation / sales order read scope.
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
      const { rows: funnel } = await tx.query(
        `SELECT CASE WHEN q.status = 'sent' AND v.valid_until < $1::date THEN 'expired' ELSE q.status END AS status,
                count(*)::int AS count, coalesce(sum(v.grand_total), 0)::text AS value
           FROM organizations o, quotations q
           JOIN quotation_versions v ON v.id = q.current_version_id
          WHERE o.id = app_current_org() AND ${qScope}
            AND (SELECT v1.issue_date FROM quotation_versions v1 WHERE v1.quotation_id = q.id AND v1.version = 1)
                BETWEEN $2::date AND $3::date
          GROUP BY 1 ORDER BY 1`,
        qp,
      );
      const count = (s: string) => funnel.find((f) => f.status === s)?.count ?? 0;
      const decided = count("accepted") + count("rejected") + count("expired");
      const { rows: winRate } = await tx.query<{ rate: string | null }>(
        "SELECT CASE WHEN $2::int = 0 THEN NULL ELSE round($1::numeric * 100 / $2::int, 1)::text END AS rate",
        [count("accepted"), decided],
      );

      const { rows: topProducts } = await tx.query(
        `SELECT coalesce(di.product_id::text, di.name) AS key, di.product_id, max(di.name) AS name,
                sum(di.quantity)::text AS quantity, sum(di.taxable)::text AS taxable_value, count(DISTINCT q.id)::int AS quotations
           FROM organizations o, quotations q
           JOIN quotation_versions v ON v.id = q.current_version_id
           JOIN document_items di ON di.quotation_version_id = v.id
          WHERE o.id = app_current_org() AND q.status = 'accepted' AND ${qScope} AND $1::date IS NOT NULL
            AND q.decided_at >= ($2::date::timestamp AT TIME ZONE o.timezone)
            AND q.decided_at < (($3::date + 1)::timestamp AT TIME ZONE o.timezone)
          GROUP BY 1, 2 ORDER BY sum(di.taxable) DESC LIMIT 10`,
        qp,
      );
      const { rows: bySalesperson } = await tx.query(
        `SELECT q.owner_member_id, u.name, count(*)::int AS accepted_count, sum(v.grand_total)::text AS accepted_value
           FROM organizations o, quotations q
           JOIN quotation_versions v ON v.id = q.current_version_id
           JOIN organization_members m ON m.id = q.owner_member_id JOIN users u ON u.id = m.user_id
          WHERE o.id = app_current_org() AND q.status = 'accepted' AND ${qScope} AND $1::date IS NOT NULL
            AND q.decided_at >= ($2::date::timestamp AT TIME ZONE o.timezone)
            AND q.decided_at < (($3::date + 1)::timestamp AT TIME ZONE o.timezone)
          GROUP BY 1, 2 ORDER BY sum(v.grand_total) DESC`,
        qp,
      );

      let orders: { status: string; count: number; value: string }[] = [];
      if (grants.has("sales_order:read")) {
        const soOwners = await ownersFor(tx, grants, ctx.memberId, "sales_order:read");
        const sp: unknown[] = [from, to];
        const soScope = ownerFilter(soOwners, "so.owner_member_id", sp);
        orders = (
          await tx.query(
            `SELECT status, count(*)::int AS count, sum(grand_total)::text AS value FROM sales_orders so
              WHERE ${soScope} AND so.order_date BETWEEN $1::date AND $2::date GROUP BY status ORDER BY status`,
            sp,
          )
        ).rows;
      }
      return {
        from,
        to,
        currency: "INR",
        quotations: funnel,
        win_rate_percent: winRate[0]!.rate,
        sales_orders: orders,
        top_products: topProducts.map(({ key: _k, ...r }) => r),
        by_salesperson: bySalesperson,
      };
    });
  }
}
