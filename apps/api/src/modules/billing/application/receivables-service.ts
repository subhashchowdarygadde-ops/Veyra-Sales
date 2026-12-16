import { Decimal, ageingBucket, type AgeingBucket } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { orgToday } from "../../catalogue/index.js";
import { loadGrants } from "../../organization/index.js";
import { amountIn } from "./billing-common.js";

/**
 * Receivables (spec §4.13 and module L). Every figure is computed from the ledger as of a date, so
 * a report for a past date shows what was outstanding then:
 *   invoice balance as of D = total − allocations made by D and not reversed by D − credits applied by D
 *   (invoices count from their issue date until the day they are voided)
 *   unapplied credit as of D = payments not yet allocated or refunded + credit notes not yet applied
 *   or refunded, as of D
 * Outstanding invoices and unapplied credits are reported separately; the net balance is their
 * difference. Every figure is per currency: amounts in different currencies are never added and
 * never converted. Calculation notes: docs/finance/calculation-rules-and-gst.md §9a.
 */
const BUCKETS: AgeingBucket[] = ["current", "1_30", "31_60", "61_90", "90_plus"];

function assertDate(value: string, field: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw validation("Invalid date", [{ field, code: "invalid_date", message: "Use YYYY-MM-DD" }]);
}

/** Open invoices with their balance as of $1 (optionally for one customer, $2). */
const OPEN_AS_OF = `
  SELECT i.id, i.number, i.company_id, co.name AS company_name, i.currency, i.issue_date, i.due_date, i.grand_total::text,
         (i.grand_total
           - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.invoice_id = i.id AND a.allocated_on <= $1::date
                         AND (a.reversed_on IS NULL OR a.reversed_on > $1::date)), 0)
           - coalesce((SELECT sum(c.amount) FROM credit_applications c WHERE c.invoice_id = i.id AND c.applied_on <= $1::date), 0)
         )::text AS balance,
         ($1::date - i.due_date) AS days_past_due
    FROM invoices i JOIN companies co ON co.id = i.company_id
   WHERE i.status <> 'draft' AND i.issue_date <= $1::date AND (i.voided_on IS NULL OR i.voided_on > $1::date)
     AND ($2::uuid IS NULL OR i.company_id = $2)`;

/** Unapplied credit per customer as of $1 (payments and credit notes). */
const CREDITS_AS_OF = `
  SELECT company_id, currency, sum(amount)::text AS amount, kind FROM (
    SELECT p.company_id, p.currency, 'payment' AS kind,
           p.amount
           - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id AND a.allocated_on <= $1::date
                         AND (a.reversed_on IS NULL OR a.reversed_on > $1::date)), 0)
           - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id = p.id AND r.refund_date <= $1::date), 0) AS amount
      FROM payments p
     WHERE p.payment_date <= $1::date AND (p.reversed_on IS NULL OR p.reversed_on > $1::date)
       AND ($2::uuid IS NULL OR p.company_id = $2)
    UNION ALL
    SELECT cn.company_id, cn.currency, 'credit_note',
           cn.grand_total
           - coalesce((SELECT sum(c.amount) FROM credit_applications c WHERE c.credit_note_id = cn.id AND c.applied_on <= $1::date), 0)
           - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.credit_note_id = cn.id AND r.refund_date <= $1::date), 0)
      FROM credit_notes cn
     WHERE cn.status <> 'draft' AND cn.issue_date <= $1::date AND (cn.voided_on IS NULL OR cn.voided_on > $1::date)
       AND ($2::uuid IS NULL OR cn.company_id = $2)
  ) x WHERE amount > 0 GROUP BY company_id, currency, kind`;

/** Customer ledger in one currency: debits raise what the customer owes, credits lower it. $1 = company, $4 = currency. */
const LEDGER = `
  SELECT * FROM (
    SELECT i.issue_date AS date, i.issued_at AS seq, 'invoice' AS type, i.id AS document_id, i.number AS reference,
           'Invoice' AS description, i.grand_total AS debit, 0::numeric AS credit
      FROM invoices i WHERE i.company_id = $1 AND i.currency = $4 AND i.status <> 'draft'
    UNION ALL
    SELECT i.voided_on, i.voided_at, 'invoice_void', i.id, i.number, 'Invoice voided: ' || i.void_reason, 0, i.grand_total
      FROM invoices i WHERE i.company_id = $1 AND i.currency = $4 AND i.status = 'void'
    UNION ALL
    SELECT p.payment_date, p.created_at, 'payment', p.id, p.number,
           'Payment received (' || replace(p.method, '_', ' ') || coalesce(', ' || p.reference, '') || ')', 0, p.amount
      FROM payments p WHERE p.company_id = $1 AND p.currency = $4
    UNION ALL
    SELECT p.reversed_on, p.reversed_at, 'payment_reversal', p.id, p.number, 'Payment reversed: ' || p.reversal_reason,
           p.amount, 0
      FROM payments p WHERE p.company_id = $1 AND p.currency = $4 AND p.status = 'reversed'
    UNION ALL
    SELECT cn.issue_date, cn.issued_at, 'credit_note', cn.id, cn.number, 'Credit note against ' || i.number, 0, cn.grand_total
      FROM credit_notes cn JOIN invoices i ON i.id = cn.invoice_id WHERE cn.company_id = $1 AND cn.currency = $4 AND cn.status <> 'draft'
    UNION ALL
    SELECT cn.voided_on, cn.voided_at, 'credit_note_void', cn.id, cn.number, 'Credit note voided', cn.grand_total, 0
      FROM credit_notes cn WHERE cn.company_id = $1 AND cn.currency = $4 AND cn.status = 'void'
    UNION ALL
    SELECT r.refund_date, r.created_at, 'refund', r.id, coalesce(p.number, cn.number),
           'Refund paid (' || replace(r.method, '_', ' ') || ')', r.amount, 0
      FROM refunds r LEFT JOIN payments p ON p.id = r.payment_id LEFT JOIN credit_notes cn ON cn.id = r.credit_note_id
     WHERE r.company_id = $1 AND coalesce(p.currency, cn.currency) = $4
  ) l`;

export class ReceivablesService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  private async begin(tx: Tx, ctx: RequestContext) {
    (await loadGrants(tx, ctx.memberId)).require("receivable:read");
    return orgToday(tx, this.clock.now());
  }

  /** Receivables ageing by customer and currency as of a date (default today). */
  async ageing(ctx: RequestContext, query: { as_of?: string; company_id?: string; currency?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const today = await this.begin(tx, ctx);
      const asOf = query.as_of ?? today;
      assertDate(asOf, "as_of");
      const { rows: allOpen } = await tx.query(`${OPEN_AS_OF} ORDER BY i.due_date, i.number`, [
        asOf,
        query.company_id ?? null,
      ]);
      const { rows: allCredits } = await tx.query(CREDITS_AS_OF, [asOf, query.company_id ?? null]);
      const open = allOpen.filter((r) => !query.currency || r.currency === query.currency);
      const credits = allCredits.filter((r) => !query.currency || r.currency === query.currency);
      const zero = () =>
        Object.fromEntries(BUCKETS.map((b) => [b, new Decimal(0)])) as Record<AgeingBucket, Decimal>;
      type Row = {
        company_id: string;
        company_name: string;
        currency: string;
        buckets: Record<AgeingBucket, Decimal>;
        invoices: number;
        credits: Decimal;
      };
      const customers = new Map<string, Row>();
      const totals = new Map<string, { buckets: Record<AgeingBucket, Decimal>; credits: Decimal }>();
      const totalFor = (currency: string) => {
        const t = totals.get(currency) ?? { buckets: zero(), credits: new Decimal(0) };
        totals.set(currency, t);
        return t;
      };
      const invoices = [];
      for (const r of open) {
        const balance = new Decimal(r.balance);
        if (!balance.greaterThan(0)) continue;
        const bucket = ageingBucket(Number(r.days_past_due));
        const key = `${r.company_id}:${r.currency}`;
        const c = customers.get(key) ?? {
          company_id: r.company_id,
          company_name: r.company_name,
          currency: r.currency,
          buckets: zero(),
          invoices: 0,
          credits: new Decimal(0),
        };
        c.buckets[bucket] = c.buckets[bucket].plus(balance);
        c.invoices++;
        customers.set(key, c);
        const t = totalFor(r.currency);
        t.buckets[bucket] = t.buckets[bucket].plus(balance);
        invoices.push({
          ...r,
          balance: amountIn(balance, r.currency),
          bucket,
          days_past_due: Math.max(0, Number(r.days_past_due)),
        });
      }
      if (credits.length) {
        const { rows: names } = await tx.query("SELECT id, name FROM companies WHERE id = ANY($1)", [
          credits.map((c) => c.company_id),
        ]);
        const nameOf = new Map(names.map((n) => [n.id, n.name]));
        for (const cr of credits) {
          const key = `${cr.company_id}:${cr.currency}`;
          const c = customers.get(key) ?? {
            company_id: cr.company_id,
            company_name: nameOf.get(cr.company_id),
            currency: cr.currency,
            buckets: zero(),
            invoices: 0,
            credits: new Decimal(0),
          };
          c.credits = c.credits.plus(cr.amount);
          customers.set(key, c);
          const t = totalFor(cr.currency);
          t.credits = t.credits.plus(cr.amount);
        }
      }
      const f = (b: Record<AgeingBucket, Decimal>, currency: string) =>
        Object.fromEntries(BUCKETS.map((k) => [k, amountIn(b[k], currency)]));
      const sum = (b: Record<AgeingBucket, Decimal>) =>
        BUCKETS.reduce((s, k) => s.plus(b[k]), new Decimal(0));
      const rows = [...customers.values()]
        .map((c) => ({
          company_id: c.company_id,
          company_name: c.company_name,
          currency: c.currency,
          open_invoices: c.invoices,
          ...f(c.buckets, c.currency),
          outstanding: amountIn(sum(c.buckets), c.currency),
          unapplied_credits: amountIn(c.credits, c.currency),
          net_balance: amountIn(sum(c.buckets).minus(c.credits), c.currency),
        }))
        .sort(
          (a, b) =>
            a.currency.localeCompare(b.currency) ||
            new Decimal(b.outstanding).comparedTo(a.outstanding) ||
            a.company_name.localeCompare(b.company_name),
        );
      const baseCurrency = await orgCurrency(tx);
      return {
        as_of: asOf,
        base_currency: baseCurrency,
        buckets: BUCKETS,
        customers: rows,
        invoices,
        totals: [...totals.entries()]
          .sort(([a], [b]) => (a === baseCurrency ? -1 : b === baseCurrency ? 1 : a.localeCompare(b)))
          .map(([currency, t]) => ({
            currency,
            ...f(t.buckets, currency),
            outstanding: amountIn(sum(t.buckets), currency),
            overdue: amountIn(sum(t.buckets).minus(t.buckets.current), currency),
            unapplied_credits: amountIn(t.credits, currency),
            net_balance: amountIn(sum(t.buckets).minus(t.credits), currency),
          })),
      };
    });
  }

  /**
   * Customer statement for a period in one currency: opening balance, every transaction, closing
   * balance. The currency defaults to the customer's billing currency, else the organization's.
   */
  async statement(
    ctx: RequestContext,
    companyId: string,
    query: { from?: string; to?: string; currency?: string },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) =>
      this.statementTx(tx, companyId, query, await this.begin(tx, ctx)),
    );
  }

  /** Customer portal: the signed-in customer's own statement, in the caller's transaction. */
  async portalStatement(tx: Tx, companyId: string, query: { from?: string; to?: string; currency?: string }) {
    return this.statementTx(tx, companyId, query, await orgToday(tx, this.clock.now()));
  }

  private async statementTx(
    tx: Tx,
    companyId: string,
    query: { from?: string; to?: string; currency?: string },
    today: string,
  ) {
    const to = query.to ?? today;
    const from = query.from ?? `${to.slice(0, 4)}-${to.slice(5, 7)}-01`;
    assertDate(from, "from");
    assertDate(to, "to");
    if (from > to)
      throw validation("The start date is after the end date", [
        { field: "from", code: "after_to", message: "Choose a start date on or before the end date" },
      ]);
    const { rows: co } = await tx.query(
      `SELECT c.id, c.name, c.legal_name, c.tax_id, c.tax_id_type, c.default_currency,
                (SELECT row_to_json(a) FROM (SELECT line1, line2, city, region_code, region_name, postal_code, country
                  FROM addresses WHERE company_id = c.id AND kind = 'billing' ORDER BY is_default DESC, created_at LIMIT 1) a)
                  AS address
           FROM companies c WHERE c.id = $1`,
      [companyId],
    );
    if (!co[0]) throw notFound("Company");
    const { rows: used } = await tx.query<{ currency: string }>(
      `SELECT currency FROM invoices WHERE company_id = $1 AND status <> 'draft'
          UNION SELECT currency FROM payments WHERE company_id = $1
          UNION SELECT currency FROM credit_notes WHERE company_id = $1 AND status <> 'draft' ORDER BY 1`,
      [companyId],
    );
    const currency = query.currency ?? co[0].default_currency ?? (await orgCurrency(tx));
    const { rows: opening } = await tx.query<{ v: string }>(
      `SELECT coalesce(sum(debit - credit), 0)::text AS v FROM (${LEDGER}) x WHERE date < $2::date AND $3::date IS NOT NULL`,
      [companyId, from, to, currency],
    );
    const { rows: entries } = await tx.query(
      `SELECT date, type, document_id, reference, description, debit::text, credit::text FROM (${LEDGER}) x
          WHERE date BETWEEN $2::date AND $3::date ORDER BY date, seq, reference`,
      [companyId, from, to, currency],
    );
    const money = (d: Decimal | string) => amountIn(d, currency);
    let running = new Decimal(opening[0]!.v);
    let debits = new Decimal(0);
    let credits = new Decimal(0);
    const lines = entries.map((e) => {
      running = running.plus(e.debit).minus(e.credit);
      debits = debits.plus(e.debit);
      credits = credits.plus(e.credit);
      return { ...e, debit: money(e.debit), credit: money(e.credit), balance: money(running) };
    });
    const { rows: open } = await tx.query(`${OPEN_AS_OF} ORDER BY i.due_date`, [to, companyId]);
    const openInvoices = open
      .filter((r) => r.currency === currency && new Decimal(r.balance).greaterThan(0))
      .map((r) => ({
        ...r,
        balance: money(r.balance),
        days_past_due: Math.max(0, Number(r.days_past_due)),
      }));
    const { rows: allCredits } = await tx.query(CREDITS_AS_OF, [to, companyId]);
    const cr = allCredits.filter((r) => r.currency === currency);
    const outstanding = openInvoices.reduce((s, r) => s.plus(r.balance), new Decimal(0));
    const unapplied = cr.reduce((s, r) => s.plus(r.amount), new Decimal(0));
    const { rows: org } = await tx.query(
      "SELECT display_name, legal_name, country, locale FROM organizations WHERE id = app_current_org()",
    );
    return {
      organization: org[0],
      customer: co[0],
      from,
      to,
      currency,
      currencies: [...new Set([currency, ...used.map((u) => u.currency)])].sort(),
      opening_balance: money(opening[0]!.v),
      total_debits: money(debits),
      total_credits: money(credits),
      closing_balance: money(running),
      entries: lines,
      open_invoices: openInvoices,
      outstanding_invoices: money(outstanding),
      unapplied_credits: money(unapplied),
      unapplied_credit_detail: cr.map((r) => ({ kind: r.kind, amount: money(r.amount) })),
    };
  }

  /** Billing figures for Customer 360, one row per currency the customer has been billed in. */
  async customerSummary(ctx: RequestContext, companyId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      if (!grants.has("receivable:read") && !grants.has("invoice:read")) grants.require("receivable:read");
      const today = await orgToday(tx, this.clock.now());
      const { rows } = await tx.query(
        `SELECT currency,
                count(*) FILTER (WHERE status <> 'draft' AND status <> 'void')::int AS invoices_issued,
                coalesce(sum(grand_total) FILTER (WHERE status <> 'draft' AND status <> 'void'), 0)::text AS invoiced,
                coalesce(sum(amount_paid) FILTER (WHERE status <> 'void'), 0)::text AS paid,
                coalesce(sum(credits_applied) FILTER (WHERE status <> 'void'), 0)::text AS credited,
                coalesce(sum(balance_due) FILTER (WHERE status IN ('issued','partially_paid')), 0)::text AS outstanding,
                coalesce(sum(balance_due) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < $2::date), 0)::text AS overdue,
                count(*) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < $2::date AND balance_due > 0)::int AS overdue_invoices,
                count(*) FILTER (WHERE status = 'draft')::int AS drafts
           FROM invoices WHERE company_id = $1 GROUP BY currency`,
        [companyId, today],
      );
      const { rows: credit } = await tx.query<{ currency: string; v: string }>(
        `SELECT currency, sum(v)::text AS v FROM (
           SELECT currency, unallocated AS v FROM payments WHERE company_id = $1 AND status = 'completed'
           UNION ALL SELECT currency, remaining FROM credit_notes WHERE company_id = $1 AND status = 'issued') x
          GROUP BY currency`,
        [companyId],
      );
      const { rows: last } = await tx.query(
        `SELECT payment_date, amount::text, currency FROM payments WHERE company_id = $1 AND status = 'completed'
          ORDER BY payment_date DESC, created_at DESC LIMIT 1`,
        [companyId],
      );
      const currencies = [
        ...new Set([...rows.map((r) => r.currency as string), ...credit.map((c) => c.currency)]),
      ].sort();
      const byCurrency = currencies.map((currency) => {
        const r = rows.find((x) => x.currency === currency);
        const unapplied = credit.find((c) => c.currency === currency)?.v ?? "0";
        const money = (v: string | Decimal) => amountIn(v, currency);
        return {
          currency,
          invoices_issued: r?.invoices_issued ?? 0,
          invoiced: money(r?.invoiced ?? "0"),
          paid: money(r?.paid ?? "0"),
          credited: money(r?.credited ?? "0"),
          outstanding: money(r?.outstanding ?? "0"),
          overdue: money(r?.overdue ?? "0"),
          overdue_invoices: r?.overdue_invoices ?? 0,
          unapplied_credits: money(unapplied),
          net_balance: money(new Decimal(r?.outstanding ?? "0").minus(unapplied)),
        };
      });
      return {
        currencies: byCurrency,
        drafts: rows.reduce((n, r) => n + Number(r.drafts), 0),
        last_payment: last[0] ?? null,
      };
    });
  }
}

async function orgCurrency(tx: Tx): Promise<string> {
  const { rows } = await tx.query<{ default_currency: string }>(
    "SELECT default_currency FROM organizations WHERE id = app_current_org()",
  );
  return rows[0]!.default_currency;
}
