import { Decimal, getCurrency, roundMoney } from "@veyra-sales/money";
import { writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { forbidden, notFound, validation } from "../../../shared/errors.js";
import { orgToday } from "../../catalogue/index.js";
import type { ReceivablesService } from "../../billing/index.js";
import { ownerFilter, ownersFor } from "../../crm/index.js";
import { loadGrants, type Grants } from "../../organization/index.js";
import { schedule } from "../../subscription/index.js";

/**
 * Reports (Phase 6a, spec Module N, ADR-0010). Each report is a table: typed columns, rows, and
 * totals per currency. Amounts are computed by PostgreSQL NUMERIC from stored document figures and
 * are never added across currencies. Every report needs `report:read` and respects the caller's
 * record scope for the records it reads (own / team / all).
 */
export type ColumnType = "text" | "number" | "money" | "percent" | "date" | "currency";
export interface Column {
  key: string;
  label: string;
  type: ColumnType;
}
export type Row = Record<string, string | number | null>;

export interface ReportQuery {
  from?: string;
  to?: string;
  owner_member_id?: string;
  company_id?: string;
  currency?: string;
  status?: string;
  group_by?: string;
  pipeline_id?: string;
}

export interface ReportResult {
  key: ReportKey;
  title: string;
  description: string;
  period: { from: string; to: string } | { as_of: string } | null;
  columns: Column[];
  rows: Row[];
  totals: Row[];
  /** Links from a row to the record it is about (the web app turns them into drill-downs). */
  link?: { key: string; path: string };
  notes: string[];
}

export const REPORTS = {
  lead_sources: { title: "Lead source report", category: "Sales" },
  lead_conversion: { title: "Lead conversion report", category: "Sales" },
  pipeline: { title: "Sales pipeline report", category: "Sales" },
  win_loss: { title: "Deal win/loss report", category: "Sales" },
  sales_performance: { title: "Sales performance report", category: "Sales" },
  quotation_conversion: { title: "Quotation conversion report", category: "Sales" },
  invoice_register: { title: "Invoice register", category: "Billing" },
  payment_register: { title: "Payment register", category: "Billing" },
  receivables: { title: "Outstanding receivables", category: "Billing" },
  ageing: { title: "Ageing report", category: "Billing" },
  customer_revenue: { title: "Customer revenue report", category: "Billing" },
  recurring_billing: { title: "Recurring billing report", category: "Billing" },
} as const;
export type ReportKey = keyof typeof REPORTS;

const col = (key: string, label: string, type: ColumnType = "text"): Column => ({ key, label, type });
const rate = (part: number, whole: number) =>
  whole === 0 ? null : new Decimal(part).times(100).dividedBy(whole).toDecimalPlaces(1).toFixed(1);
const money = (v: Decimal | string, currency: string) =>
  roundMoney(new Decimal(v), getCurrency(currency).minorUnits).toFixed(getCurrency(currency).minorUnits);

/** Sum money columns per currency for the totals rows; text and count columns are summed or left out. */
function totalsByCurrency(rows: Row[], columns: Column[], label = "Total"): Row[] {
  const out = new Map<string, Row>();
  for (const r of rows) {
    const cur = String(r.currency ?? "");
    const t =
      out.get(cur) ?? Object.fromEntries(columns.map((c) => [c.key, c.type === "currency" ? cur : null]));
    for (const c of columns) {
      if (c.type === "money")
        t[c.key] = money(new Decimal(String(t[c.key] ?? 0)).plus(String(r[c.key] ?? 0)), cur);
      else if (c.type === "number") t[c.key] = Number(t[c.key] ?? 0) + Number(r[c.key] ?? 0);
    }
    out.set(cur, t);
  }
  const first = columns.find((c) => c.type === "text");
  return [...out.values()].map((t) => (first ? { ...t, [first.key]: label } : t));
}

export class ReportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly receivables: ReceivablesService,
  ) {}

  catalogue(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const g = await loadGrants(tx, ctx.memberId);
      g.require("report:read");
      return (Object.keys(REPORTS) as ReportKey[]).map((key) => ({
        key,
        ...REPORTS[key],
        available: this.allowed(key, g),
      }));
    });
  }

  private allowed(key: ReportKey, g: Grants): boolean {
    const need: Record<ReportKey, string[]> = {
      lead_sources: ["lead:read"],
      lead_conversion: ["lead:read"],
      pipeline: ["deal:read"],
      win_loss: ["deal:read"],
      sales_performance: ["deal:read"],
      quotation_conversion: ["quotation:read"],
      invoice_register: ["invoice:read"],
      payment_register: ["payment:read"],
      receivables: ["receivable:read"],
      ageing: ["receivable:read"],
      customer_revenue: ["receivable:read"],
      recurring_billing: ["invoice:read"],
    };
    return need[key].every((p) => g.has(p));
  }

  async run(ctx: RequestContext, key: string, q: ReportQuery): Promise<ReportResult> {
    if (!(key in REPORTS)) throw notFound("Report");
    const k = key as ReportKey;
    if (k === "receivables" || k === "ageing") return this.ageingReport(ctx, k, q);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const g = await loadGrants(tx, ctx.memberId);
      g.require("report:read");
      if (!this.allowed(k, g))
        throw forbidden(`This report needs access to ${REPORTS[k].title.toLowerCase()} data`);
      const today = await orgToday(tx, this.clock.now());
      const to = q.to ?? today;
      const from = q.from ?? `${to.slice(0, 7)}-01`;
      if (from > to)
        throw validation("The start date is after the end date", [
          { field: "from", code: "invalid_range", message: "Choose a start date on or before the end date" },
        ]);
      // The period in the organization's timezone, for timestamps (created, converted, won, ...).
      const { rows: b } = await tx.query<{ start: Date; end: Date }>(
        `SELECT ($1::date::timestamp AT TIME ZONE o.timezone) AS start, (($2::date + 1)::timestamp AT TIME ZONE o.timezone) AS end
           FROM organizations o WHERE o.id = app_current_org()`,
        [from, to],
      );
      const c: Ctx = { tx, g, ctx, q, from, to, today, start: b[0]!.start, end: b[0]!.end };
      const result = await this[k](c);
      // Every money cell is shown to the currency's minor units (SQL sums of zero come back as "0").
      const fix = (rows: Row[]) =>
        rows.map((r) => {
          const out = { ...r };
          for (const col of result.columns)
            if (col.type === "money" && out[col.key] !== null && out[col.key] !== undefined && r.currency)
              out[col.key] = money(String(out[col.key]), String(r.currency));
          return out;
        });
      return {
        key: k,
        title: REPORTS[k].title,
        notes: [],
        ...result,
        rows: fix(result.rows),
        totals: fix(result.totals),
      };
    });
  }

  // ------------------------------------------------------------------ sales
  private async lead_sources(c: Ctx): Promise<Part> {
    const p: unknown[] = [c.start, c.end];
    const scope = await this.scope(c, "lead:read", "l.owner_member_id", p);
    const { rows } = await c.tx.query(
      `SELECT coalesce(nullif(trim(l.source), ''), 'Not set') AS source, count(*)::int AS leads,
              count(*) FILTER (WHERE l.status IN ('contacted','qualified','converted'))::int AS contacted,
              count(*) FILTER (WHERE l.status IN ('qualified','converted'))::int AS qualified,
              count(*) FILTER (WHERE l.status = 'converted')::int AS converted,
              count(*) FILTER (WHERE l.status IN ('unqualified','lost'))::int AS lost
         FROM leads l WHERE l.created_at >= $1 AND l.created_at < $2 AND l.archived_at IS NULL AND ${scope}
        GROUP BY 1 ORDER BY count(*) DESC, 1`,
      p,
    );
    const out = rows.map((r) => ({ ...r, conversion_rate: rate(r.converted, r.leads) }));
    const sum = (k: string) => out.reduce((s, r) => s + Number(r[k]), 0);
    return {
      description: "Leads created in the period by source, and how far they have got since.",
      period: { from: c.from, to: c.to },
      columns: [
        col("source", "Source"),
        col("leads", "Leads", "number"),
        col("contacted", "Contacted or later", "number"),
        col("qualified", "Qualified or converted", "number"),
        col("converted", "Converted", "number"),
        col("lost", "Lost or unqualified", "number"),
        col("conversion_rate", "Conversion rate", "percent"),
      ],
      rows: out,
      totals: out.length
        ? [
            {
              source: "Total",
              leads: sum("leads"),
              contacted: sum("contacted"),
              qualified: sum("qualified"),
              converted: sum("converted"),
              lost: sum("lost"),
              conversion_rate: rate(sum("converted"), sum("leads")),
            },
          ]
        : [],
    };
  }

  private async lead_conversion(c: Ctx): Promise<Part> {
    const p: unknown[] = [c.start, c.end];
    const scope = await this.scope(c, "lead:read", "l.owner_member_id", p);
    const { rows } = await c.tx.query(
      `SELECT l.owner_member_id, u.name AS owner,
              count(*) FILTER (WHERE l.created_at >= $1 AND l.created_at < $2)::int AS created,
              count(*) FILTER (WHERE l.created_at >= $1 AND l.created_at < $2 AND l.status = 'converted')::int AS created_converted,
              count(*) FILTER (WHERE l.converted_at >= $1 AND l.converted_at < $2)::int AS converted_in_period,
              round(avg(extract(epoch FROM l.converted_at - l.created_at) / 86400)
                    FILTER (WHERE l.converted_at >= $1 AND l.converted_at < $2), 1)::text AS avg_days_to_convert
         FROM leads l JOIN organization_members m ON m.id = l.owner_member_id JOIN users u ON u.id = m.user_id
        WHERE l.archived_at IS NULL AND ${scope}
          AND ((l.created_at >= $1 AND l.created_at < $2) OR (l.converted_at >= $1 AND l.converted_at < $2))
        GROUP BY 1, 2 ORDER BY count(*) FILTER (WHERE l.converted_at >= $1 AND l.converted_at < $2) DESC, 2`,
      p,
    );
    const out = rows.map((r) => ({ ...r, conversion_rate: rate(r.created_converted, r.created) }));
    const sum = (k: string) => out.reduce((s, r) => s + Number(r[k]), 0);
    return {
      description:
        "Per lead owner: leads created in the period and how many of them are converted, and leads converted in the period with the average days from creation.",
      period: { from: c.from, to: c.to },
      columns: [
        col("owner", "Owner"),
        col("created", "Leads created", "number"),
        col("created_converted", "Of these converted", "number"),
        col("conversion_rate", "Conversion rate", "percent"),
        col("converted_in_period", "Converted in period", "number"),
        col("avg_days_to_convert", "Average days to convert", "number"),
      ],
      rows: out,
      totals: out.length
        ? [
            {
              owner: "Total",
              created: sum("created"),
              created_converted: sum("created_converted"),
              conversion_rate: rate(sum("created_converted"), sum("created")),
              converted_in_period: sum("converted_in_period"),
              avg_days_to_convert: null,
            },
          ]
        : [],
    };
  }

  private async pipeline(c: Ctx): Promise<Part> {
    const p: unknown[] = [c.q.pipeline_id ?? null, c.today];
    const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
    const { rows } = await c.tx.query(
      `SELECT pl.name AS pipeline, s.name AS stage, trim_scale(s.probability)::text AS probability, d.currency,
              count(*)::int AS deals, sum(d.value)::text AS value,
              sum(d.value * s.probability / 100)::text AS weighted_value,
              round(avg($2::date - (d.stage_entered_at AT TIME ZONE o.timezone)::date), 0)::int AS avg_days_in_stage,
              count(*) FILTER (WHERE d.expected_close_date < $2::date)::int AS past_close_date
         FROM organizations o, deals d JOIN pipeline_stages s ON s.id = d.stage_id JOIN pipelines pl ON pl.id = d.pipeline_id
        WHERE o.id = app_current_org() AND d.status = 'open' AND d.archived_at IS NULL
          AND ($1::uuid IS NULL OR d.pipeline_id = $1) AND ${scope}
        GROUP BY pl.name, s.position, s.name, s.probability, d.currency ORDER BY pl.name, s.position, d.currency`,
      p,
    );
    const out = rows.map((r) => ({
      ...r,
      value: money(r.value, r.currency),
      weighted_value: money(r.weighted_value, r.currency),
    }));
    const columns = [
      col("pipeline", "Pipeline"),
      col("stage", "Stage"),
      col("probability", "Probability", "percent"),
      col("currency", "Currency", "currency"),
      col("deals", "Open deals", "number"),
      col("value", "Value", "money"),
      col("weighted_value", "Weighted value", "money"),
      col("avg_days_in_stage", "Average days in stage", "number"),
      col("past_close_date", "Past expected close", "number"),
    ];
    return {
      description:
        "Open deals today by pipeline and stage. Weighted value is value × stage probability. Not limited by the date range.",
      period: { as_of: c.today },
      columns,
      rows: out,
      totals: totalsByCurrency(out, columns).map((t) => ({
        ...t,
        avg_days_in_stage: null,
        probability: null,
      })),
    };
  }

  private async win_loss(c: Ctx): Promise<Part> {
    const by = c.q.group_by ?? "owner";
    if (!["owner", "source", "lost_reason"].includes(by))
      throw validation("Unknown grouping", [
        { field: "group_by", code: "invalid", message: "Use owner, source or lost_reason" },
      ]);
    const key =
      by === "owner"
        ? "u.name"
        : by === "source"
          ? "coalesce(nullif(trim(d.source), ''), 'Not set')"
          : "coalesce(nullif(trim(d.lost_reason), ''), 'Not given')";
    const p: unknown[] = [c.start, c.end];
    const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
    const { rows } = await c.tx.query(
      `SELECT ${key} AS grp, d.currency,
              count(*) FILTER (WHERE d.status = 'won')::int AS won,
              coalesce(sum(d.value) FILTER (WHERE d.status = 'won'), 0)::text AS won_value,
              count(*) FILTER (WHERE d.status = 'lost')::int AS lost,
              coalesce(sum(d.value) FILTER (WHERE d.status = 'lost'), 0)::text AS lost_value
         FROM deals d JOIN organization_members m ON m.id = d.owner_member_id JOIN users u ON u.id = m.user_id
        WHERE d.archived_at IS NULL AND ${scope}
          AND ((d.status = 'won' AND d.won_at >= $1 AND d.won_at < $2) OR (d.status = 'lost' AND d.lost_at >= $1 AND d.lost_at < $2))
          ${by === "lost_reason" ? "AND d.status = 'lost'" : ""}
        GROUP BY 1, 2 ORDER BY 2, count(*) DESC, 1`,
      p,
    );
    const out = rows.map((r) => ({
      ...r,
      won_value: money(r.won_value, r.currency),
      lost_value: money(r.lost_value, r.currency),
      win_rate: rate(r.won, r.won + r.lost),
    }));
    const label = { owner: "Owner", source: "Source", lost_reason: "Lost reason" }[by]!;
    const columns = [
      col("grp", label),
      col("currency", "Currency", "currency"),
      col("won", "Won", "number"),
      col("won_value", "Won value", "money"),
      col("lost", "Lost", "number"),
      col("lost_value", "Lost value", "money"),
      col("win_rate", "Win rate", "percent"),
    ];
    return {
      description: "Deals won or lost in the period (by the date they closed), with win rate by count.",
      period: { from: c.from, to: c.to },
      columns,
      rows: out,
      totals: totalsByCurrency(out, columns).map((t) => ({
        ...t,
        win_rate: rate(Number(t.won), Number(t.won) + Number(t.lost)),
      })),
    };
  }

  private async sales_performance(c: Ctx): Promise<Part> {
    // Each figure respects its own read permission and scope; figures the caller cannot see are left out.
    const rows = new Map<string, Row>();
    const row = (member: string, name: string, currency: string) => {
      const k = `${member}:${currency}`;
      const r =
        rows.get(k) ??
        ({
          owner_member_id: member,
          salesperson: name,
          currency,
          deals_won: 0,
          won_value: "0",
          quotations_accepted: 0,
          accepted_value: "0",
          invoices_issued: 0,
          invoiced_value: "0",
          collected: "0",
        } as Row);
      rows.set(k, r);
      return r;
    };
    const member = c.q.owner_member_id ?? null;
    const notes: string[] = [];
    {
      const p: unknown[] = [c.start, c.end, member];
      const scope = await this.scope(c, "deal:read", "d.owner_member_id", p);
      const { rows: won } = await c.tx.query(
        `SELECT d.owner_member_id, u.name, d.currency, count(*)::int AS n, sum(d.value)::text AS v
           FROM deals d JOIN organization_members m ON m.id = d.owner_member_id JOIN users u ON u.id = m.user_id
          WHERE d.status = 'won' AND d.won_at >= $1 AND d.won_at < $2 AND ($3::uuid IS NULL OR d.owner_member_id = $3)
            AND d.archived_at IS NULL AND ${scope}
          GROUP BY 1, 2, 3`,
        p,
      );
      for (const w of won)
        Object.assign(row(w.owner_member_id, w.name, w.currency), { deals_won: w.n, won_value: w.v });
    }
    if (c.g.has("quotation:read")) {
      const p: unknown[] = [c.start, c.end, member];
      const scope = await this.scope(c, "quotation:read", "q.owner_member_id", p);
      const { rows: acc } = await c.tx.query(
        `SELECT q.owner_member_id, u.name, v.currency, count(*)::int AS n, sum(v.grand_total)::text AS v
           FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
           JOIN organization_members m ON m.id = q.owner_member_id JOIN users u ON u.id = m.user_id
          WHERE q.status = 'accepted' AND q.decided_at >= $1 AND q.decided_at < $2
            AND ($3::uuid IS NULL OR q.owner_member_id = $3) AND ${scope}
          GROUP BY 1, 2, 3`,
        p,
      );
      for (const a of acc)
        Object.assign(row(a.owner_member_id, a.name, a.currency), {
          quotations_accepted: a.n,
          accepted_value: a.v,
        });
    } else notes.push("Quotation figures are hidden: you cannot read quotations.");
    if (c.g.has("invoice:read")) {
      const p: unknown[] = [c.from, c.to, member];
      const scope = await this.scope(c, "invoice:read", "i.owner_member_id", p);
      const { rows: inv } = await c.tx.query(
        `SELECT i.owner_member_id, u.name, i.currency, count(*)::int AS n, sum(i.grand_total)::text AS v
           FROM invoices i JOIN organization_members m ON m.id = i.owner_member_id JOIN users u ON u.id = m.user_id
          WHERE i.status NOT IN ('draft','void') AND i.issue_date BETWEEN $1::date AND $2::date
            AND ($3::uuid IS NULL OR i.owner_member_id = $3) AND ${scope}
          GROUP BY 1, 2, 3`,
        p,
      );
      for (const i of inv)
        Object.assign(row(i.owner_member_id, i.name, i.currency), {
          invoices_issued: i.n,
          invoiced_value: i.v,
        });
      const { rows: col2 } = await c.tx.query(
        `SELECT i.owner_member_id, u.name, i.currency, sum(a.amount)::text AS v
           FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id
           JOIN organization_members m ON m.id = i.owner_member_id JOIN users u ON u.id = m.user_id
          WHERE a.reversed_at IS NULL AND a.allocated_on BETWEEN $1::date AND $2::date
            AND ($3::uuid IS NULL OR i.owner_member_id = $3) AND ${scope}
          GROUP BY 1, 2, 3`,
        p,
      );
      for (const x of col2) Object.assign(row(x.owner_member_id, x.name, x.currency), { collected: x.v });
    } else notes.push("Invoice figures are hidden: you cannot read invoices.");
    const out: Row[] = [...rows.values()]
      .map((r): Row => {
        const cur = String(r.currency);
        return {
          ...r,
          won_value: money(String(r.won_value), cur),
          accepted_value: money(String(r.accepted_value), cur),
          invoiced_value: money(String(r.invoiced_value), cur),
          collected: money(String(r.collected), cur),
        };
      })
      .sort(
        (a, b) =>
          String(a.currency).localeCompare(String(b.currency)) ||
          new Decimal(String(b.won_value)).comparedTo(String(a.won_value)) ||
          String(a.salesperson).localeCompare(String(b.salesperson)),
      );
    const columns = [
      col("salesperson", "Salesperson"),
      col("currency", "Currency", "currency"),
      col("deals_won", "Deals won", "number"),
      col("won_value", "Won value", "money"),
      col("quotations_accepted", "Quotations accepted", "number"),
      col("accepted_value", "Accepted value", "money"),
      col("invoices_issued", "Invoices issued", "number"),
      col("invoiced_value", "Invoiced", "money"),
      col("collected", "Collected", "money"),
    ];
    return {
      description:
        "Per salesperson (record owner): deals won, quotations accepted, invoices issued and money collected on their invoices in the period.",
      period: { from: c.from, to: c.to },
      columns,
      rows: out,
      totals: totalsByCurrency(out, columns),
      notes,
    };
  }

  private async quotation_conversion(c: Ctx): Promise<Part> {
    const p: unknown[] = [c.today, c.from, c.to];
    const scope = await this.scope(c, "quotation:read", "q.owner_member_id", p);
    const { rows } = await c.tx.query(
      `WITH qs AS (
         SELECT q.owner_member_id, v.currency, v.grand_total,
                CASE WHEN q.status = 'sent' AND v.valid_until < $1::date THEN 'expired' ELSE q.status END AS st
           FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
          WHERE ${scope}
            AND (SELECT v1.issue_date FROM quotation_versions v1 WHERE v1.quotation_id = q.id AND v1.version = 1)
                BETWEEN $2::date AND $3::date)
       SELECT u.name AS owner, qs.currency, count(*)::int AS created,
              count(*) FILTER (WHERE st <> 'draft')::int AS sent,
              count(*) FILTER (WHERE st = 'sent')::int AS open,
              count(*) FILTER (WHERE st = 'accepted')::int AS accepted,
              count(*) FILTER (WHERE st = 'rejected')::int AS rejected,
              count(*) FILTER (WHERE st = 'expired')::int AS expired,
              coalesce(sum(grand_total) FILTER (WHERE st = 'accepted'), 0)::text AS accepted_value,
              coalesce(sum(grand_total) FILTER (WHERE st <> 'draft'), 0)::text AS quoted_value
         FROM qs JOIN organization_members m ON m.id = qs.owner_member_id JOIN users u ON u.id = m.user_id
        GROUP BY 1, 2 ORDER BY 2, 1`,
      p,
    );
    const withRate = (r: Row) => ({
      ...r,
      win_rate: rate(Number(r.accepted), Number(r.accepted) + Number(r.rejected) + Number(r.expired)),
    });
    const out = rows.map((r) =>
      withRate({
        ...r,
        accepted_value: money(r.accepted_value, r.currency),
        quoted_value: money(r.quoted_value, r.currency),
      }),
    );
    const columns = [
      col("owner", "Owner"),
      col("currency", "Currency", "currency"),
      col("created", "Created", "number"),
      col("sent", "Sent", "number"),
      col("open", "Awaiting answer", "number"),
      col("accepted", "Accepted", "number"),
      col("rejected", "Rejected", "number"),
      col("expired", "Expired", "number"),
      col("win_rate", "Win rate", "percent"),
      col("quoted_value", "Quoted value", "money"),
      col("accepted_value", "Accepted value", "money"),
    ];
    return {
      description:
        "Quotations first issued in the period and where they stand today. Win rate = accepted ÷ (accepted + rejected + expired).",
      period: { from: c.from, to: c.to },
      columns,
      rows: out,
      totals: totalsByCurrency(out, columns).map(withRate),
    };
  }

  // ------------------------------------------------------------------ billing
  private async invoice_register(c: Ctx): Promise<Part> {
    const p: unknown[] = [
      c.from,
      c.to,
      c.today,
      c.q.company_id ?? null,
      c.q.currency ?? null,
      c.q.status ?? null,
    ];
    const scope = await this.scope(c, "invoice:read", "i.owner_member_id", p);
    const { rows } = await c.tx.query(
      `SELECT * FROM (
         SELECT i.id, i.number, i.issue_date::text, i.due_date::text, co.name AS customer, i.currency,
                i.taxable_total::text AS taxable, i.tax_total::text AS tax, i.grand_total::text AS total,
                i.amount_paid::text AS paid, i.credits_applied::text AS credited, i.balance_due::text AS balance,
                CASE WHEN i.status IN ('issued','partially_paid') AND i.due_date < $3::date AND i.balance_due > 0
                     THEN 'overdue' ELSE i.status END AS status
           FROM invoices i JOIN companies co ON co.id = i.company_id
          WHERE i.status <> 'draft' AND i.issue_date BETWEEN $1::date AND $2::date
            AND ($4::uuid IS NULL OR i.company_id = $4) AND ($5::text IS NULL OR i.currency = $5) AND ${scope}) x
        WHERE $6::text IS NULL OR x.status = $6
        ORDER BY x.issue_date, x.number`,
      p,
    );
    const columns = [
      col("number", "Invoice"),
      col("issue_date", "Date", "date"),
      col("due_date", "Due", "date"),
      col("customer", "Customer"),
      col("status", "Status"),
      col("currency", "Currency", "currency"),
      col("taxable", "Taxable value", "money"),
      col("tax", "Tax", "money"),
      col("total", "Invoice total", "money"),
      col("paid", "Paid", "money"),
      col("credited", "Credited", "money"),
      col("balance", "Balance due", "money"),
    ];
    return {
      description:
        "Invoices issued in the period (void ones are listed but not totalled). Paid, credited and balance are as of today.",
      period: { from: c.from, to: c.to },
      columns,
      rows,
      totals: totalsByCurrency(
        rows.filter((r) => r.status !== "void"),
        columns,
      ).map((t) => ({ ...t, number: "Total", status: null })),
      link: { key: "id", path: "/invoices/{id}" },
    };
  }

  private async payment_register(c: Ctx): Promise<Part> {
    const { rows } = await c.tx.query(
      `SELECT p.id, p.number, p.payment_date::text, co.name AS customer, p.method, coalesce(p.reference, '') AS reference,
              CASE WHEN p.gateway_id IS NULL THEN 'Manual' ELSE 'Online' END AS channel, p.status, p.currency,
              p.amount::text AS amount, p.amount_allocated::text AS allocated, p.unallocated::text AS unallocated,
              p.amount_refunded::text AS refunded
         FROM payments p JOIN companies co ON co.id = p.company_id
        WHERE p.payment_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR p.company_id = $3)
          AND ($4::text IS NULL OR p.currency = $4) AND ($5::text IS NULL OR p.method = $5)
        ORDER BY p.payment_date, p.number`,
      [c.from, c.to, c.q.company_id ?? null, c.q.currency ?? null, c.q.status ?? null],
    );
    const columns = [
      col("number", "Receipt"),
      col("payment_date", "Date", "date"),
      col("customer", "Customer"),
      col("method", "Method"),
      col("channel", "Channel"),
      col("reference", "Reference"),
      col("status", "Status"),
      col("currency", "Currency", "currency"),
      col("amount", "Amount", "money"),
      col("allocated", "Applied to invoices", "money"),
      col("unallocated", "On account", "money"),
      col("refunded", "Refunded", "money"),
    ];
    return {
      description:
        "Payments received in the period. Reversed payments are listed but not totalled. Filter by method with status.",
      period: { from: c.from, to: c.to },
      columns,
      rows,
      totals: totalsByCurrency(
        rows.filter((r) => r.status === "completed"),
        columns,
      ).map((t) => ({ ...t, number: "Total", status: null })),
      link: { key: "id", path: "/payments/{id}" },
    };
  }

  private async customer_revenue(c: Ctx): Promise<Part> {
    const { rows } = await c.tx.query(
      `WITH inv AS (
         SELECT company_id, currency, count(*)::int AS invoices, sum(taxable_total) AS taxable, sum(grand_total) AS total
           FROM invoices WHERE status NOT IN ('draft','void') AND issue_date BETWEEN $1::date AND $2::date GROUP BY 1, 2),
       cn AS (
         SELECT company_id, currency, sum(taxable_total) AS taxable, sum(grand_total) AS total
           FROM credit_notes WHERE status = 'issued' AND issue_date BETWEEN $1::date AND $2::date GROUP BY 1, 2),
       pay AS (
         SELECT company_id, currency, sum(amount - amount_refunded) AS amount
           FROM payments WHERE status = 'completed' AND payment_date BETWEEN $1::date AND $2::date GROUP BY 1, 2),
       keys AS (SELECT company_id, currency FROM inv UNION SELECT company_id, currency FROM cn UNION SELECT company_id, currency FROM pay)
       SELECT k.company_id AS id, co.name AS customer, k.currency, coalesce(inv.invoices, 0) AS invoices,
              coalesce(inv.total, 0)::text AS invoiced, coalesce(cn.total, 0)::text AS credited,
              (coalesce(inv.total, 0) - coalesce(cn.total, 0))::text AS net_billed,
              (coalesce(inv.taxable, 0) - coalesce(cn.taxable, 0))::text AS net_revenue,
              coalesce(pay.amount, 0)::text AS collected
         FROM keys k JOIN companies co ON co.id = k.company_id
         LEFT JOIN inv ON inv.company_id = k.company_id AND inv.currency = k.currency
         LEFT JOIN cn ON cn.company_id = k.company_id AND cn.currency = k.currency
         LEFT JOIN pay ON pay.company_id = k.company_id AND pay.currency = k.currency
        WHERE ($3::text IS NULL OR k.currency = $3)
        ORDER BY k.currency, coalesce(inv.taxable, 0) - coalesce(cn.taxable, 0) DESC, co.name`,
      [c.from, c.to, c.q.currency ?? null],
    );
    const columns = [
      col("customer", "Customer"),
      col("currency", "Currency", "currency"),
      col("invoices", "Invoices", "number"),
      col("invoiced", "Invoiced (with tax)", "money"),
      col("credited", "Credit notes (with tax)", "money"),
      col("net_billed", "Net billed", "money"),
      col("net_revenue", "Net revenue (before tax)", "money"),
      col("collected", "Collected (less refunds)", "money"),
    ];
    return {
      description:
        "Per customer in the period: invoices issued, credit notes issued, net billed and net revenue before tax, and payments received less refunds.",
      period: { from: c.from, to: c.to },
      columns,
      rows,
      totals: totalsByCurrency(rows, columns),
      link: { key: "id", path: "/companies/{id}" },
    };
  }

  private async recurring_billing(c: Ctx): Promise<Part> {
    const p: unknown[] = [c.from, c.to, c.start, c.end];
    const scope = await this.scope(c, "invoice:read", "s.owner_member_id", p);
    const { rows: subs } = await c.tx.query<{
      kind: string;
      plan: string | null;
      currency: string;
      status: string;
      items: schedule.RecurringItem[];
      interval_unit: schedule.Frequency["unit"];
      interval_count: number;
      created_in: boolean;
      ended_in: boolean;
      invoiced: string;
    }>(
      `SELECT s.kind, pl.name AS plan, s.currency, s.status, s.items, s.interval_unit, s.interval_count,
              (s.created_at >= $3 AND s.created_at < $4) AS created_in,
              (s.ended_at >= $3 AND s.ended_at < $4) AS ended_in,
              coalesce((SELECT sum(i.grand_total) FROM subscription_invoices si JOIN invoices i ON i.id = si.invoice_id
                         WHERE si.subscription_id = s.id AND i.status NOT IN ('draft','void')
                           AND i.issue_date BETWEEN $1::date AND $2::date), 0)::text AS invoiced
         FROM subscriptions s LEFT JOIN subscription_plans pl ON pl.id = s.plan_id
        WHERE ${scope}`,
      p,
    );
    // Monthly equivalent of one period's amount before tax.
    const perMonth: Record<string, Decimal> = {
      day: new Decimal(365).dividedBy(12),
      week: new Decimal(52).dividedBy(12),
      month: new Decimal(1),
      year: new Decimal(1).dividedBy(12),
    };
    type Group = { row: Row; mrr: Decimal; inv: Decimal };
    const groups = new Map<string, Group>();
    for (const s of subs) {
      const name = s.kind === "schedule" ? "Recurring invoices" : (s.plan ?? "Own lines");
      const k = `${s.kind}:${name}:${s.currency}`;
      const grp: Group = groups.get(k) ?? {
        row: {
          name,
          kind: s.kind === "schedule" ? "Schedule" : "Subscription",
          currency: s.currency,
          live: 0,
          trialing: 0,
          past_due: 0,
          paused: 0,
          started: 0,
          ended: 0,
        },
        mrr: new Decimal(0),
        inv: new Decimal(0),
      };
      const g = grp.row;
      const inc = (f: string) => (g[f] = Number(g[f]) + 1);
      if (["trialing", "active", "past_due", "paused"].includes(s.status)) inc("live");
      if (s.status === "trialing") inc("trialing");
      if (s.status === "past_due") inc("past_due");
      if (s.status === "paused") inc("paused");
      if (s.created_in) inc("started");
      if (s.ended_in) inc("ended");
      if (s.status === "active" || s.status === "past_due") {
        const period = s.items.reduce(
          (sum, it) => sum.plus(schedule.lineNet(it, s.currency)),
          new Decimal(0),
        );
        grp.mrr = grp.mrr.plus(period.times(perMonth[s.interval_unit]!).dividedBy(s.interval_count));
      }
      grp.inv = grp.inv.plus(s.invoiced);
      groups.set(k, grp);
    }
    const out: Row[] = [...groups.values()]
      .map(({ row, mrr, inv }): Row => ({
        ...row,
        mrr: money(mrr, String(row.currency)),
        invoiced: money(inv, String(row.currency)),
      }))
      .filter((r) => !c.q.currency || r.currency === c.q.currency)
      .sort(
        (a, b) =>
          String(a.currency).localeCompare(String(b.currency)) ||
          String(a.name).localeCompare(String(b.name)),
      );
    const columns = [
      col("name", "Plan"),
      col("kind", "Kind"),
      col("currency", "Currency", "currency"),
      col("live", "Live", "number"),
      col("trialing", "In trial", "number"),
      col("past_due", "Past due", "number"),
      col("paused", "Paused", "number"),
      col("started", "Started in period", "number"),
      col("ended", "Ended in period", "number"),
      col("mrr", "Monthly recurring (before tax)", "money"),
      col("invoiced", "Invoiced in period", "money"),
    ];
    return {
      description:
        "Live subscriptions and recurring invoices by plan today, starts and ends in the period, and what they invoiced. Monthly recurring amount counts active and past-due ones, before tax, converted to a month (a year ÷ 12, a week × 52 ÷ 12).",
      period: { from: c.from, to: c.to },
      columns,
      rows: out,
      totals: totalsByCurrency(out, columns).map((t) => ({ ...t, kind: null })),
    };
  }

  /** Outstanding receivables and ageing, as of the end date, from the receivables service. */
  private async ageingReport(
    ctx: RequestContext,
    key: "receivables" | "ageing",
    q: ReportQuery,
  ): Promise<ReportResult> {
    await withTenant(this.db, ctx.orgId, async (tx) =>
      (await loadGrants(tx, ctx.memberId)).require("report:read"),
    );
    const a = await this.receivables.ageing(ctx, { as_of: q.to, currency: q.currency });
    const customers = (a.customers as unknown as Row[]).map((r): Row => ({
      ...r,
      id: r.company_id ?? null,
      customer: r.company_name ?? null,
      overdue: money(new Decimal(String(r.outstanding)).minus(String(r.current)), String(r.currency)),
    }));
    const base = [
      col("customer", "Customer"),
      col("currency", "Currency", "currency"),
      col("open_invoices", "Open invoices", "number"),
    ];
    const columns =
      key === "receivables"
        ? [
            ...base,
            col("outstanding", "Outstanding", "money"),
            col("overdue", "Overdue", "money"),
            col("unapplied_credits", "Unapplied payments and credits", "money"),
            col("net_balance", "Net balance", "money"),
          ]
        : [
            ...base,
            col("current", "Not yet due", "money"),
            col("1_30", "1–30 days", "money"),
            col("31_60", "31–60 days", "money"),
            col("61_90", "61–90 days", "money"),
            col("90_plus", "Over 90 days", "money"),
            col("outstanding", "Outstanding", "money"),
          ];
    return {
      key,
      title: REPORTS[key].title,
      description:
        key === "receivables"
          ? "What each customer owes as of the date: invoice balances, the overdue part, and payments or credits not yet applied."
          : "Open invoice balances by days past due as of the date.",
      period: { as_of: a.as_of },
      columns,
      rows: customers,
      totals: totalsByCurrency(customers, columns),
      link: { key: "id", path: "/companies/{id}" },
      notes: [],
    };
  }

  /** The report as CSV (rows, then totals). Exports are audited because they take data out of the app. */
  async exportCsv(ctx: RequestContext, key: string, q: ReportQuery) {
    await withTenant(this.db, ctx.orgId, async (tx) =>
      (await loadGrants(tx, ctx.memberId)).require("report:export"),
    );
    const r = await this.run(ctx, key, q);
    await withTenant(this.db, ctx.orgId, (tx) =>
      writeAudit(tx, ctx, {
        action: "report.exported",
        entityType: "report",
        entityId: null,
        changes: { report: r.key, period: r.period, filters: q, rows: r.rows.length },
      }),
    );
    const period =
      r.period && "from" in r.period ? `${r.period.from}-to-${r.period.to}` : (r.period?.as_of ?? "");
    return { result: r, filename: `${r.key.replace(/_/g, "-")}-${period}.csv` };
  }

  private async scope(c: Ctx, permission: string, column: string, params: unknown[]) {
    const owners = await ownersFor(c.tx, c.g, c.ctx.memberId, permission);
    const parts = [ownerFilter(owners, column, params)];
    if (c.q.owner_member_id && permission !== "payment:read") {
      params.push(c.q.owner_member_id);
      parts.push(`${column} = $${params.length}::uuid`);
    }
    return parts.join(" AND ");
  }
}

interface Ctx {
  tx: Tx;
  g: Grants;
  ctx: RequestContext;
  q: ReportQuery;
  from: string;
  to: string;
  today: string;
  start: Date;
  end: Date;
}
type Part = Omit<ReportResult, "key" | "title" | "notes"> & { notes?: string[] };

/** CSV with the column labels as headers; money stays a plain decimal, percentages without %. */
export function reportCsv(r: ReportResult): { header: string[]; rows: Record<string, unknown>[] } {
  const header = r.columns.map((c) => c.label);
  const map = (row: Row) => Object.fromEntries(r.columns.map((c) => [c.label, row[c.key]]));
  return { header, rows: [...r.rows.map(map), ...r.totals.map(map)] };
}
