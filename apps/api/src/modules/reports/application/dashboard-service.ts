import { Decimal, getCurrency, roundMoney } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { orgToday } from "../../catalogue/index.js";
import { ownerFilter, ownersFor } from "../../crm/index.js";
import { loadGrants, type Grants } from "../../organization/index.js";

/**
 * Role-aware dashboard (Phase 6b, spec §4.1 / Module A, ADR-0011). One request returns the sales
 * metrics, billing metrics and action lists the caller is allowed to see: each block is present
 * only with its read permission and is limited to the caller's record scope (own / team / all).
 * Money is decimal and grouped per currency; nothing is converted or added across currencies.
 */
export interface DashboardQuery {
  from?: string;
  to?: string;
  owner_member_id?: string;
  team_id?: string;
  pipeline_id?: string;
}

/** Days without any activity after which an open deal counts as stale. */
export const STALE_DEAL_DAYS = 14;
/** Invoices due within this many days are "approaching due date". */
export const DUE_SOON_DAYS = 7;
/** Deals won within this many days are "recently won". */
export const RECENT_WIN_DAYS = 7;
const LIST_LIMIT = 5;

const money = (v: string | Decimal, currency: string) =>
  roundMoney(new Decimal(v), getCurrency(currency).minorUnits).toFixed(getCurrency(currency).minorUnits);
const rate = (part: number, whole: number) =>
  whole === 0 ? null : new Decimal(part).times(100).dividedBy(whole).toDecimalPlaces(1).toFixed(1);

interface Ctx {
  tx: Tx;
  g: Grants;
  ctx: RequestContext;
  q: DashboardQuery;
  from: string;
  to: string;
  today: string;
  start: Date;
  end: Date;
  now: Date;
}

export class DashboardService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async get(ctx: RequestContext, q: DashboardQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const g = await loadGrants(tx, ctx.memberId);
      g.require("dashboard:read");
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      const to = q.to ?? today;
      const from = q.from ?? `${to.slice(0, 7)}-01`;
      if (from > to)
        throw validation("The start date is after the end date", [
          { field: "from", code: "invalid_range", message: "Choose a start date on or before the end date" },
        ]);
      if (q.team_id) {
        const { rowCount } = await tx.query("SELECT 1 FROM teams WHERE id = $1", [q.team_id]);
        if (!rowCount)
          throw validation("Unknown team", [
            { field: "team_id", code: "not_found", message: "Choose a team" },
          ]);
      }
      const { rows: b } = await tx.query<{ start: Date; end: Date }>(
        `SELECT ($1::date::timestamp AT TIME ZONE o.timezone) AS start, (($2::date + 1)::timestamp AT TIME ZONE o.timezone) AS end
           FROM organizations o WHERE o.id = app_current_org()`,
        [from, to],
      );
      const c: Ctx = { tx, g, ctx, q, from, to, today, start: b[0]!.start, end: b[0]!.end, now };
      const { rows: base } = await tx.query<{ base_currency: string }>(
        "SELECT default_currency AS base_currency FROM organizations WHERE id = app_current_org()",
      );
      return {
        period: { from, to },
        today,
        base_currency: base[0]!.base_currency,
        filters: {
          owner_member_id: q.owner_member_id ?? null,
          team_id: q.team_id ?? null,
          pipeline_id: q.pipeline_id ?? null,
        },
        leads: g.has("lead:read") ? await this.leads(c) : null,
        deals: g.has("deal:read") ? await this.deals(c) : null,
        invoices: g.has("invoice:read") ? await this.invoices(c) : null,
        actions: {
          deals_without_next_activity: g.has("deal:read") ? await this.dealsWithoutNextActivity(c) : null,
          stale_deals: g.has("deal:read") ? await this.staleDeals(c) : null,
          recently_won: g.has("deal:read") ? await this.recentlyWon(c) : null,
          quotations_awaiting_response: g.has("quotation:read") ? await this.quotationsAwaiting(c) : null,
          invoices_due_soon: g.has("invoice:read") ? await this.invoicesDueSoon(c) : null,
          overdue_invoices: g.has("invoice:read") ? await this.overdueInvoices(c) : null,
        },
        thresholds: {
          stale_deal_days: STALE_DEAL_DAYS,
          due_soon_days: DUE_SOON_DAYS,
          recent_win_days: RECENT_WIN_DAYS,
        },
      };
    });
  }

  /** Record scope plus the owner and team filters, as SQL on `column`. */
  private async scope(c: Ctx, permission: string, column: string, params: unknown[]) {
    const owners = await ownersFor(c.tx, c.g, c.ctx.memberId, permission);
    const parts = [ownerFilter(owners, column, params)];
    if (c.q.owner_member_id) {
      params.push(c.q.owner_member_id);
      parts.push(`${column} = $${params.length}::uuid`);
    }
    if (c.q.team_id) {
      params.push(c.q.team_id);
      parts.push(
        `${column} IN (SELECT tm.member_id FROM team_members tm WHERE tm.team_id = $${params.length}::uuid)`,
      );
    }
    return parts.join(" AND ");
  }

  private pipeline(c: Ctx, params: unknown[], column = "d.pipeline_id") {
    if (!c.q.pipeline_id) return "TRUE";
    params.push(c.q.pipeline_id);
    return `${column} = $${params.length}::uuid`;
  }

  private async leads(c: Ctx) {
    const p: unknown[] = [c.start, c.end];
    const scope = await this.scope(c, "lead:read", "l.owner_member_id", p);
    const { rows } = await c.tx.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE l.status = 'qualified')::int AS qualified,
              count(*) FILTER (WHERE l.created_at >= $1 AND l.created_at < $2)::int AS new,
              count(*) FILTER (WHERE l.created_at >= $1 AND l.created_at < $2 AND l.status = 'converted')::int AS new_converted,
              count(*) FILTER (WHERE l.converted_at >= $1 AND l.converted_at < $2)::int AS converted
         FROM leads l WHERE l.archived_at IS NULL AND ${scope}`,
      p,
    );
    const r = rows[0]!;
    return {
      /** Leads not archived, as of now. */
      total: r.total,
      /** Leads in status Qualified now. */
      qualified: r.qualified,
      /** Leads created in the period. */
      new: r.new,
      /** Leads converted in the period (whenever they were created). */
      converted: r.converted,
      /** Of the leads created in the period, the share already converted. */
      conversion_rate: rate(r.new_converted, r.new),
    };
  }

  private async deals(c: Ctx) {
    const p: unknown[] = [c.start, c.end];
    const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
    const pl = this.pipeline(c, p);
    const { rows } = await c.tx.query<{
      currency: string;
      open: number;
      value: string;
      weighted: string;
      won: number;
      won_value: string;
      lost: number;
      cycle_days_sum: string | null;
    }>(
      `SELECT d.currency,
              count(*) FILTER (WHERE d.status = 'open')::int AS open,
              coalesce(sum(d.value) FILTER (WHERE d.status = 'open'), 0)::text AS value,
              coalesce(sum(d.value * s.probability / 100) FILTER (WHERE d.status = 'open'), 0)::text AS weighted,
              count(*) FILTER (WHERE d.status = 'won' AND d.won_at >= $1 AND d.won_at < $2)::int AS won,
              coalesce(sum(d.value) FILTER (WHERE d.status = 'won' AND d.won_at >= $1 AND d.won_at < $2), 0)::text AS won_value,
              count(*) FILTER (WHERE d.status = 'lost' AND d.lost_at >= $1 AND d.lost_at < $2)::int AS lost,
              sum(extract(epoch FROM d.won_at - d.created_at) / 86400)
                FILTER (WHERE d.status = 'won' AND d.won_at >= $1 AND d.won_at < $2)::text AS cycle_days_sum
         FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
        WHERE d.archived_at IS NULL AND ${scope} AND ${pl}
        GROUP BY d.currency ORDER BY d.currency`,
      p,
    );
    const won = rows.reduce((n, r) => n + r.won, 0);
    const lost = rows.reduce((n, r) => n + r.lost, 0);
    const cycle = rows.reduce((s, r) => s.plus(r.cycle_days_sum ?? 0), new Decimal(0));
    return {
      open: rows.reduce((n, r) => n + r.open, 0),
      won,
      lost,
      /** Won ÷ (won + lost), by the date deals closed in the period. */
      win_rate: rate(won, won + lost),
      /** Average days from creating a deal to winning it, for deals won in the period. */
      sales_cycle_days: won ? cycle.dividedBy(won).toDecimalPlaces(1).toFixed(1) : null,
      by_currency: rows
        .filter((r) => r.open || r.won)
        .map((r) => ({
          currency: r.currency,
          open_deals: r.open,
          pipeline_value: money(r.value, r.currency),
          weighted_value: money(r.weighted, r.currency),
          won_deals: r.won,
          won_value: money(r.won_value, r.currency),
          average_deal_size: r.won ? money(new Decimal(r.won_value).dividedBy(r.won), r.currency) : null,
        })),
    };
  }

  private async invoices(c: Ctx) {
    const p: unknown[] = [c.from, c.to, c.today];
    const scope = await this.scope(c, "invoice:read", "i.owner_member_id", p);
    const { rows: counts } = await c.tx.query(
      `SELECT count(*)::int AS issued,
              count(*) FILTER (WHERE i.status = 'paid')::int AS paid,
              count(*) FILTER (WHERE i.status = 'partially_paid')::int AS partially_paid,
              count(*) FILTER (WHERE i.status = 'issued')::int AS unpaid,
              count(*) FILTER (WHERE i.status IN ('issued','partially_paid') AND i.due_date < $3::date AND i.balance_due > 0)::int AS overdue
         FROM invoices i
        WHERE i.status NOT IN ('draft','void') AND i.issue_date BETWEEN $1::date AND $2::date AND ${scope}`,
      p,
    );
    // Amounts per currency: invoiced and collected in the period; outstanding and overdue as of today.
    const { rows: amounts } = await c.tx.query<{
      currency: string;
      invoiced: string;
      collected: string;
      outstanding: string;
      overdue: string;
    }>(
      `WITH vis AS (SELECT i.* FROM invoices i WHERE i.status NOT IN ('draft','void') AND ${scope}),
       inv AS (SELECT currency, sum(grand_total) AS v FROM vis WHERE issue_date BETWEEN $1::date AND $2::date GROUP BY 1),
       col AS (SELECT vis.currency, sum(a.amount) AS v FROM payment_allocations a JOIN vis ON vis.id = a.invoice_id
                WHERE a.reversed_at IS NULL AND a.allocated_on BETWEEN $1::date AND $2::date GROUP BY 1),
       out AS (SELECT currency, sum(balance_due) AS v,
                      coalesce(sum(balance_due) FILTER (WHERE due_date < $3::date), 0) AS overdue
                 FROM vis WHERE balance_due > 0 GROUP BY 1),
       cur AS (SELECT currency FROM inv UNION SELECT currency FROM col UNION SELECT currency FROM out)
       SELECT cur.currency, coalesce(inv.v, 0)::text AS invoiced, coalesce(col.v, 0)::text AS collected,
              coalesce(out.v, 0)::text AS outstanding, coalesce(out.overdue, 0)::text AS overdue
         FROM cur LEFT JOIN inv USING (currency) LEFT JOIN col USING (currency) LEFT JOIN out USING (currency)
        ORDER BY cur.currency`,
      p,
    );
    return {
      /** Invoices issued in the period (void ones left out), by their status today. */
      ...counts[0],
      by_currency: amounts.map((a) => ({
        currency: a.currency,
        invoiced: money(a.invoiced, a.currency),
        collected: money(a.collected, a.currency),
        outstanding: money(a.outstanding, a.currency),
        overdue: money(a.overdue, a.currency),
      })),
    };
  }

  // ------------------------------------------------------------------ action lists
  private async list<T>(c: Ctx, sql: string, p: unknown[]): Promise<{ count: number; items: T[] }> {
    p.push(LIST_LIMIT);
    const { rows } = await c.tx.query(
      `SELECT count(*) OVER ()::int AS list_count__, x.* FROM (${sql}) x LIMIT $${p.length}`,
      p,
    );
    return {
      count: rows[0]?.list_count__ ?? 0,
      items: rows.map(({ list_count__: _c, ...r }) => r as T),
    };
  }

  private dealColumns = `d.id, d.number, d.name, d.currency, d.value::text AS value, s.name AS stage, u.name AS owner,
       co.name AS company`;
  private dealJoins = `FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       JOIN organization_members m ON m.id = d.owner_member_id JOIN users u ON u.id = m.user_id
       LEFT JOIN companies co ON co.id = d.company_id`;

  /** Open deals with no open task, call, meeting or follow-up planned. */
  private async dealsWithoutNextActivity(c: Ctx) {
    const p: unknown[] = [];
    const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
    const pl = this.pipeline(c, p);
    return this.list(
      c,
      `SELECT ${this.dealColumns} ${this.dealJoins}
        WHERE d.status = 'open' AND d.archived_at IS NULL AND ${scope} AND ${pl}
          AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.deal_id = d.id AND a.status = 'open' AND a.type <> 'note')
        ORDER BY d.value DESC, d.created_at`,
      p,
    );
  }

  /** Open deals with no activity logged or completed, and no stage move, in the last STALE_DEAL_DAYS days. */
  private async staleDeals(c: Ctx) {
    const p: unknown[] = [new Date(c.now.getTime() - STALE_DEAL_DAYS * 86_400_000)];
    const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
    const pl = this.pipeline(c, p);
    return this.list(
      c,
      `SELECT ${this.dealColumns},
              greatest(d.stage_entered_at, (SELECT max(greatest(a.created_at, coalesce(a.completed_at, a.created_at)))
                                              FROM activities a WHERE a.deal_id = d.id)) AS last_activity_at
         ${this.dealJoins}
        WHERE d.status = 'open' AND d.archived_at IS NULL AND ${scope} AND ${pl}
          AND d.stage_entered_at < $1
          AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.deal_id = d.id
                           AND (a.created_at >= $1 OR a.completed_at >= $1))
        ORDER BY d.value DESC, d.stage_entered_at`,
      p,
    );
  }

  private async recentlyWon(c: Ctx) {
    const p: unknown[] = [new Date(c.now.getTime() - RECENT_WIN_DAYS * 86_400_000)];
    const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
    const pl = this.pipeline(c, p);
    return this.list(
      c,
      `SELECT ${this.dealColumns}, d.won_at ${this.dealJoins}
        WHERE d.status = 'won' AND d.won_at >= $1 AND d.archived_at IS NULL AND ${scope} AND ${pl}
        ORDER BY d.won_at DESC`,
      p,
    );
  }

  /** Sent quotations still within their validity, soonest expiry first. */
  private async quotationsAwaiting(c: Ctx) {
    const p: unknown[] = [c.today];
    const scope = await this.scope(c, "quotation:read", "q.owner_member_id", p);
    return this.list(
      c,
      `SELECT q.id, q.number, co.name AS company, v.currency, v.grand_total::text AS total, v.valid_until::text,
              q.sent_at, u.name AS owner
         FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
         JOIN companies co ON co.id = q.company_id
         JOIN organization_members m ON m.id = q.owner_member_id JOIN users u ON u.id = m.user_id
        WHERE q.status = 'sent' AND v.valid_until >= $1::date AND ${scope}
        ORDER BY v.valid_until, q.sent_at`,
      p,
    );
  }

  private invoiceColumns = `i.id, i.number, co.name AS company, i.currency, i.grand_total::text AS total,
       i.balance_due::text AS balance, i.due_date::text`;

  private async invoicesDueSoon(c: Ctx) {
    const p: unknown[] = [c.today, DUE_SOON_DAYS];
    const scope = await this.scope(c, "invoice:read", "i.owner_member_id", p);
    return this.list(
      c,
      `SELECT ${this.invoiceColumns} FROM invoices i JOIN companies co ON co.id = i.company_id
        WHERE i.status IN ('issued','partially_paid') AND i.balance_due > 0
          AND i.due_date BETWEEN $1::date AND $1::date + $2::int AND ${scope}
        ORDER BY i.due_date, i.number`,
      p,
    );
  }

  private async overdueInvoices(c: Ctx) {
    const p: unknown[] = [c.today];
    const scope = await this.scope(c, "invoice:read", "i.owner_member_id", p);
    return this.list(
      c,
      `SELECT ${this.invoiceColumns}, ($1::date - i.due_date) AS days_overdue
         FROM invoices i JOIN companies co ON co.id = i.company_id
        WHERE i.status IN ('issued','partially_paid') AND i.balance_due > 0 AND i.due_date < $1::date AND ${scope}
        ORDER BY i.due_date, i.number`,
      p,
    );
  }
}
