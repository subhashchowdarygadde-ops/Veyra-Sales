import { Decimal, ageingBucket, type AgeingBucket } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { orgToday } from "../../catalogue/index.js";
import { loadGrants } from "../../organization/index.js";

/**
 * Receivables (spec §4.13 and module L). Every figure is computed from the ledger as of a date, so
 * a report for a past date shows what was outstanding then:
 *   invoice balance as of D = total − allocations made by D and not reversed by D − credits applied by D
 *   (invoices count from their issue date until the day they are voided)
 *   unapplied credit as of D = payments not yet allocated or refunded + credit notes not yet applied
 *   or refunded, as of D
 * Outstanding invoices and unapplied credits are reported separately; the net balance is their
 * difference. Calculation notes: docs/finance/calculation-rules-and-gst.md §9a.
 */
const BUCKETS: AgeingBucket[] = ["current", "1_30", "31_60", "61_90", "90_plus"];

function assertDate(value: string, field: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw validation("Invalid date", [{ field, code: "invalid_date", message: "Use YYYY-MM-DD" }]);
}

/** Open invoices with their balance as of $1 (optionally for one customer, $2). */
const OPEN_AS_OF = `
  SELECT i.id, i.number, i.company_id, co.name AS company_name, i.issue_date, i.due_date, i.grand_total::text,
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
  SELECT company_id, sum(amount)::text AS amount, kind FROM (
    SELECT p.company_id, 'payment' AS kind,
           p.amount
           - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id AND a.allocated_on <= $1::date
                         AND (a.reversed_on IS NULL OR a.reversed_on > $1::date)), 0)
           - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id = p.id AND r.refund_date <= $1::date), 0) AS amount
      FROM payments p
     WHERE p.payment_date <= $1::date AND (p.reversed_on IS NULL OR p.reversed_on > $1::date)
       AND ($2::uuid IS NULL OR p.company_id = $2)
    UNION ALL
    SELECT cn.company_id, 'credit_note',
           cn.grand_total
           - coalesce((SELECT sum(c.amount) FROM credit_applications c WHERE c.credit_note_id = cn.id AND c.applied_on <= $1::date), 0)
           - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.credit_note_id = cn.id AND r.refund_date <= $1::date), 0)
      FROM credit_notes cn
     WHERE cn.status <> 'draft' AND cn.issue_date <= $1::date AND (cn.voided_on IS NULL OR cn.voided_on > $1::date)
       AND ($2::uuid IS NULL OR cn.company_id = $2)
  ) x WHERE amount > 0 GROUP BY company_id, kind`;

/** Customer ledger: debits raise what the customer owes, credits lower it. $1 = company. */
const LEDGER = `
  SELECT * FROM (
    SELECT i.issue_date AS date, i.issued_at AS seq, 'invoice' AS type, i.id AS document_id, i.number AS reference,
           'Invoice' AS description, i.grand_total AS debit, 0::numeric AS credit
      FROM invoices i WHERE i.company_id = $1 AND i.status <> 'draft'
    UNION ALL
    SELECT i.voided_on, i.voided_at, 'invoice_void', i.id, i.number, 'Invoice voided: ' || i.void_reason, 0, i.grand_total
      FROM invoices i WHERE i.company_id = $1 AND i.status = 'void'
    UNION ALL
    SELECT p.payment_date, p.created_at, 'payment', p.id, p.number,
           'Payment received (' || replace(p.method, '_', ' ') || coalesce(', ' || p.reference, '') || ')', 0, p.amount
      FROM payments p WHERE p.company_id = $1
    UNION ALL
    SELECT p.reversed_on, p.reversed_at, 'payment_reversal', p.id, p.number, 'Payment reversed: ' || p.reversal_reason,
           p.amount, 0
      FROM payments p WHERE p.company_id = $1 AND p.status = 'reversed'
    UNION ALL
    SELECT cn.issue_date, cn.issued_at, 'credit_note', cn.id, cn.number, 'Credit note against ' || i.number, 0, cn.grand_total
      FROM credit_notes cn JOIN invoices i ON i.id = cn.invoice_id WHERE cn.company_id = $1 AND cn.status <> 'draft'
    UNION ALL
    SELECT cn.voided_on, cn.voided_at, 'credit_note_void', cn.id, cn.number, 'Credit note voided', cn.grand_total, 0
      FROM credit_notes cn WHERE cn.company_id = $1 AND cn.status = 'void'
    UNION ALL
    SELECT r.refund_date, r.created_at, 'refund', r.id, coalesce(p.number, cn.number),
           'Refund paid (' || replace(r.method, '_', ' ') || ')', r.amount, 0
      FROM refunds r LEFT JOIN payments p ON p.id = r.payment_id LEFT JOIN credit_notes cn ON cn.id = r.credit_note_id
     WHERE r.company_id = $1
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

  /** Receivables ageing by customer as of a date (default today). */
  async ageing(ctx: RequestContext, query: { as_of?: string; company_id?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const today = await this.begin(tx, ctx);
      const asOf = query.as_of ?? today;
      assertDate(asOf, "as_of");
      const { rows: open } = await tx.query(`${OPEN_AS_OF} ORDER BY i.due_date, i.number`, [
        asOf,
        query.company_id ?? null,
      ]);
      const { rows: credits } = await tx.query(CREDITS_AS_OF, [asOf, query.company_id ?? null]);
      const zero = () =>
        Object.fromEntries(BUCKETS.map((b) => [b, new Decimal(0)])) as Record<AgeingBucket, Decimal>;
      const customers = new Map<
        string,
        {
          company_id: string;
          company_name: string;
          buckets: Record<AgeingBucket, Decimal>;
          invoices: number;
          credits: Decimal;
        }
      >();
      const totals = zero();
      const invoices = [];
      for (const r of open) {
        const balance = new Decimal(r.balance);
        if (!balance.greaterThan(0)) continue;
        const bucket = ageingBucket(Number(r.days_past_due));
        const c = customers.get(r.company_id) ?? {
          company_id: r.company_id,
          company_name: r.company_name,
          buckets: zero(),
          invoices: 0,
          credits: new Decimal(0),
        };
        c.buckets[bucket] = c.buckets[bucket].plus(balance);
        c.invoices++;
        customers.set(r.company_id, c);
        totals[bucket] = totals[bucket].plus(balance);
        invoices.push({
          ...r,
          balance: balance.toFixed(2),
          bucket,
          days_past_due: Math.max(0, Number(r.days_past_due)),
        });
      }
      let creditTotal = new Decimal(0);
      if (credits.length) {
        const { rows: names } = await tx.query("SELECT id, name FROM companies WHERE id = ANY($1)", [
          credits.map((c) => c.company_id),
        ]);
        const nameOf = new Map(names.map((n) => [n.id, n.name]));
        for (const cr of credits) {
          const c = customers.get(cr.company_id) ?? {
            company_id: cr.company_id,
            company_name: nameOf.get(cr.company_id),
            buckets: zero(),
            invoices: 0,
            credits: new Decimal(0),
          };
          c.credits = c.credits.plus(cr.amount);
          customers.set(cr.company_id, c);
          creditTotal = creditTotal.plus(cr.amount);
        }
      }
      const f = (b: Record<AgeingBucket, Decimal>) =>
        Object.fromEntries(BUCKETS.map((k) => [k, b[k].toFixed(2)]));
      const sum = (b: Record<AgeingBucket, Decimal>) =>
        BUCKETS.reduce((s, k) => s.plus(b[k]), new Decimal(0));
      const rows = [...customers.values()]
        .map((c) => ({
          company_id: c.company_id,
          company_name: c.company_name,
          open_invoices: c.invoices,
          ...f(c.buckets),
          outstanding: sum(c.buckets).toFixed(2),
          unapplied_credits: c.credits.toFixed(2),
          net_balance: sum(c.buckets).minus(c.credits).toFixed(2),
        }))
        .sort(
          (a, b) =>
            new Decimal(b.outstanding).comparedTo(a.outstanding) ||
            a.company_name.localeCompare(b.company_name),
        );
      return {
        as_of: asOf,
        currency: "INR",
        buckets: BUCKETS,
        customers: rows,
        invoices,
        totals: {
          ...f(totals),
          outstanding: sum(totals).toFixed(2),
          overdue: sum(totals).minus(totals.current).toFixed(2),
          unapplied_credits: creditTotal.toFixed(2),
          net_balance: sum(totals).minus(creditTotal).toFixed(2),
        },
      };
    });
  }

  /** Customer statement for a period: opening balance, every transaction, closing balance. */
  async statement(ctx: RequestContext, companyId: string, query: { from?: string; to?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const today = await this.begin(tx, ctx);
      const to = query.to ?? today;
      const from = query.from ?? `${to.slice(0, 4)}-${to.slice(5, 7)}-01`;
      assertDate(from, "from");
      assertDate(to, "to");
      if (from > to)
        throw validation("The start date is after the end date", [
          { field: "from", code: "after_to", message: "Choose a start date on or before the end date" },
        ]);
      const { rows: co } = await tx.query(
        `SELECT c.id, c.name, c.legal_name, c.gstin,
                (SELECT row_to_json(a) FROM (SELECT line1, line2, city, state_code, postal_code, country FROM addresses
                  WHERE company_id = c.id AND kind = 'billing' ORDER BY is_default DESC, created_at LIMIT 1) a) AS address
           FROM companies c WHERE c.id = $1`,
        [companyId],
      );
      if (!co[0]) throw notFound("Company");
      const { rows: opening } = await tx.query<{ v: string }>(
        `SELECT coalesce(sum(debit - credit), 0)::text AS v FROM (${LEDGER}) x WHERE date < $2::date`,
        [companyId, from],
      );
      const { rows: entries } = await tx.query(
        `SELECT date, type, document_id, reference, description, debit::text, credit::text FROM (${LEDGER}) x
          WHERE date BETWEEN $2::date AND $3::date ORDER BY date, seq, reference`,
        [companyId, from, to],
      );
      let running = new Decimal(opening[0]!.v);
      let debits = new Decimal(0);
      let credits = new Decimal(0);
      const lines = entries.map((e) => {
        running = running.plus(e.debit).minus(e.credit);
        debits = debits.plus(e.debit);
        credits = credits.plus(e.credit);
        return {
          ...e,
          debit: new Decimal(e.debit).toFixed(2),
          credit: new Decimal(e.credit).toFixed(2),
          balance: running.toFixed(2),
        };
      });
      const { rows: open } = await tx.query(`${OPEN_AS_OF} ORDER BY i.due_date`, [to, companyId]);
      const openInvoices = open
        .filter((r) => new Decimal(r.balance).greaterThan(0))
        .map((r) => ({
          ...r,
          balance: new Decimal(r.balance).toFixed(2),
          days_past_due: Math.max(0, Number(r.days_past_due)),
        }));
      const { rows: cr } = await tx.query(CREDITS_AS_OF, [to, companyId]);
      const outstanding = openInvoices.reduce((s, r) => s.plus(r.balance), new Decimal(0));
      const unapplied = cr.reduce((s, r) => s.plus(r.amount), new Decimal(0));
      const { rows: org } = await tx.query(
        "SELECT display_name, legal_name FROM organizations WHERE id = app_current_org()",
      );
      return {
        organization: org[0],
        customer: co[0],
        from,
        to,
        currency: "INR",
        opening_balance: new Decimal(opening[0]!.v).toFixed(2),
        total_debits: debits.toFixed(2),
        total_credits: credits.toFixed(2),
        closing_balance: running.toFixed(2),
        entries: lines,
        open_invoices: openInvoices,
        outstanding_invoices: outstanding.toFixed(2),
        unapplied_credits: unapplied.toFixed(2),
        unapplied_credit_detail: cr.map((r) => ({ kind: r.kind, amount: new Decimal(r.amount).toFixed(2) })),
      };
    });
  }

  /** Billing figures for Customer 360. */
  async customerSummary(ctx: RequestContext, companyId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      if (!grants.has("receivable:read") && !grants.has("invoice:read")) grants.require("receivable:read");
      const today = await orgToday(tx, this.clock.now());
      const { rows } = await tx.query(
        `SELECT count(*) FILTER (WHERE status <> 'draft' AND status <> 'void')::int AS invoices_issued,
                coalesce(sum(grand_total) FILTER (WHERE status <> 'draft' AND status <> 'void'), 0)::numeric(18,2)::text AS invoiced,
                coalesce(sum(amount_paid) FILTER (WHERE status <> 'void'), 0)::numeric(18,2)::text AS paid,
                coalesce(sum(credits_applied) FILTER (WHERE status <> 'void'), 0)::numeric(18,2)::text AS credited,
                coalesce(sum(balance_due) FILTER (WHERE status IN ('issued','partially_paid')), 0)::numeric(18,2)::text AS outstanding,
                coalesce(sum(balance_due) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < $2::date), 0)::numeric(18,2)::text AS overdue,
                count(*) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < $2::date AND balance_due > 0)::int AS overdue_invoices,
                count(*) FILTER (WHERE status = 'draft')::int AS drafts
           FROM invoices WHERE company_id = $1`,
        [companyId, today],
      );
      const { rows: credit } = await tx.query(
        `SELECT (coalesce((SELECT sum(unallocated) FROM payments WHERE company_id = $1 AND status = 'completed'), 0)
               + coalesce((SELECT sum(remaining) FROM credit_notes WHERE company_id = $1 AND status = 'issued'), 0))::text AS v`,
        [companyId],
      );
      const { rows: last } = await tx.query(
        `SELECT payment_date, amount::text FROM payments WHERE company_id = $1 AND status = 'completed'
          ORDER BY payment_date DESC, created_at DESC LIMIT 1`,
        [companyId],
      );
      const r = rows[0]!;
      return {
        currency: "INR",
        ...r,
        unapplied_credits: new Decimal(credit[0]!.v).toFixed(2),
        net_balance: new Decimal(r.outstanding).minus(credit[0]!.v).toFixed(2),
        last_payment: last[0] ?? null,
      };
    });
  }
}
