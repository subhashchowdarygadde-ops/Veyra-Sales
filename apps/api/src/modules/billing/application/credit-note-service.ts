import {
  Decimal,
  MoneyError,
  calculateCreditNote,
  financialYearOf,
  getCurrency,
  type TaxAmount,
} from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { withIdempotency } from "../../../shared/idempotency.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { orgToday } from "../../catalogue/index.js";
import {
  assertReadable,
  cursorFilter,
  decodeCursor,
  likePattern,
  ownerFilter,
  ownersFor,
  toPage,
} from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";
import {
  docEvents,
  insertItems,
  loadItems,
  nextDocumentNumber,
  recordDocEvent,
  type ResolvedLine,
} from "../../sales/index.js";
import {
  amountIn,
  invalidTransition,
  loadBillingSettings,
  loadInvoice,
  moneyIn,
  numbering,
} from "./billing-common.js";
import { allocateToInvoices, type RefundInput } from "./payment-service.js";

/**
 * Credit notes (spec §4.12): always against one issued invoice, at that invoice's tax rates, place
 * of supply and supply type. Lines say how much taxable value of each invoice line is credited;
 * the total credited per line can never exceed the line's taxable value.
 *
 *   draft ──issue──▶ issued (applied to the invoice balance by default; any remainder is customer
 *                     credit to apply to other invoices or refund)
 *   issued ──void──▶ void (only while nothing was applied or refunded)
 *
 * Applied and refunded amounts are tracked separately; remaining = total − applied − refunded.
 */
export interface CreditLineRequest {
  invoice_item_id: string;
  /** Taxable value to credit. Omit with `quantity` to credit that share of the line. */
  amount?: string;
  quantity?: string;
}

export interface CreditNoteInput {
  issue_date?: string;
  reason: "correction" | "discount" | "return" | "cancellation" | "refund" | "other";
  reason_note?: string | null;
  /** Omit to credit everything still creditable on the invoice. */
  lines?: CreditLineRequest[];
}

const CN_COLUMNS = `cn.id, cn.number, cn.status, cn.invoice_id, i.number AS invoice_number, i.issue_date AS invoice_date,
  cn.company_id, co.name AS company_name, cn.owner_member_id, cn.issue_date, cn.reason, cn.reason_note, cn.currency,
  cn.exchange_rate::text AS exchange_rate, cn.tax_regime, cn.tax_treatment, cn.place_of_supply_region,
  cn.place_of_supply_country, cn.sales_tax_rate_id, cn.supplier, cn.customer, cn.round_off_enabled, cn.taxable_total::text,
  cn.tax_totals, cn.tax_total::text, cn.round_off::text, cn.grand_total::text, cn.amount_applied::text,
  cn.amount_refunded::text, cn.remaining::text, cn.issued_at, cn.voided_at, cn.void_reason, cn.created_at`;
const CN_FROM =
  "credit_notes cn JOIN invoices i ON i.id = cn.invoice_id JOIN companies co ON co.id = cn.company_id";

async function loadCreditNote(tx: Tx, id: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM credit_notes WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(`SELECT ${CN_COLUMNS} FROM ${CN_FROM} WHERE cn.id = $1`, [id]);
  if (!rows[0]) throw notFound("Credit note");
  return rows[0];
}

/** Taxable value and tax per component already credited on each invoice line by issued notes. */
async function creditedSoFar(tx: Tx, invoiceId: string, excludeCreditNoteId?: string) {
  const { rows } = await tx.query<{ source_item_id: string; taxable: string; taxes: TaxAmount[] }>(
    `SELECT d.source_item_id, d.taxable::text, d.taxes FROM document_items d JOIN credit_notes cn ON cn.id = d.credit_note_id
      WHERE cn.invoice_id = $1 AND cn.status = 'issued' AND ($2::uuid IS NULL OR cn.id <> $2)`,
    [invoiceId, excludeCreditNoteId ?? null],
  );
  const map = new Map<string, { taxable: Decimal; taxes: Map<string, TaxAmount & { sum: Decimal }> }>();
  for (const r of rows) {
    const e = map.get(r.source_item_id) ?? { taxable: new Decimal(0), taxes: new Map() };
    e.taxable = e.taxable.plus(r.taxable);
    for (const t of r.taxes) {
      const k = `${t.type}@${new Decimal(t.rate).toString()}`;
      const x = e.taxes.get(k);
      if (x) x.sum = x.sum.plus(t.amount);
      else e.taxes.set(k, { ...t, sum: new Decimal(t.amount) });
    }
    map.set(r.source_item_id, e);
  }
  return map;
}

export class CreditNoteService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(
    ctx: RequestContext,
    query: {
      q?: string;
      status?: string;
      company_id?: string;
      invoice_id?: string;
      limit: number;
      cursor?: string;
    },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("credit_note:read");
      const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "cn.owner_member_id", params)];
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(
          `(cn.number ILIKE $${params.length} OR i.number ILIKE $${params.length} OR co.name ILIKE $${params.length})`,
        );
      }
      for (const col of ["status", "company_id", "invoice_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`cn.${col} = $${params.length}`);
        }
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "cn", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${CN_COLUMNS} FROM ${CN_FROM} WHERE ${where.join(" AND ")}
          ORDER BY cn.created_at DESC, cn.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, query.limit);
    });
  }

  private async readable(tx: Tx, ctx: RequestContext, id: string, lock = false) {
    const grants = await loadGrants(tx, ctx.memberId);
    grants.require("credit_note:read");
    const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
    const cn = await loadCreditNote(tx, id, lock);
    assertReadable(owners, cn.owner_member_id, "Credit note");
    return { grants, cn };
  }

  private async detail(tx: Tx, id: string) {
    const cn = await loadCreditNote(tx, id);
    const { rows: applications } = await tx.query(
      `SELECT c.id, c.invoice_id, i.number AS invoice_number, c.amount::text, c.applied_on
         FROM credit_applications c JOIN invoices i ON i.id = c.invoice_id WHERE c.credit_note_id = $1 ORDER BY c.created_at`,
      [id],
    );
    const { rows: refunds } = await tx.query(
      "SELECT id, refund_date, amount::text, method, reference, reason FROM refunds WHERE credit_note_id = $1 ORDER BY created_at",
      [id],
    );
    return {
      ...cn,
      items: await loadItems(tx, { credit_note_id: id }),
      applications,
      refunds,
      history: await docEvents(tx, id),
    };
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.readable(tx, ctx, id);
      return this.detail(tx, id);
    });
  }

  async pdfData(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.readable(tx, ctx, id);
      return { creditNote: await this.detail(tx, id), settings: await loadBillingSettings(tx, ctx.orgId) };
    });
  }

  /** Customer portal: an issued credit note of the signed-in customer, in the caller's transaction. */
  async portalPdfData(tx: Tx, orgId: string, companyId: string, id: string) {
    const cn = await loadCreditNote(tx, id);
    if (cn.status === "draft" || cn.status === "void" || cn.company_id !== companyId)
      throw notFound("Credit note");
    return { creditNote: await this.detail(tx, id), settings: await loadBillingSettings(tx, orgId) };
  }

  /** What can still be credited on each line of an invoice (for the credit-note form). */
  async creditable(ctx: RequestContext, invoiceId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("credit_note:read");
      const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
      const inv = await loadInvoice(tx, invoiceId, await orgToday(tx, this.clock.now()));
      assertReadable(owners, inv.owner_member_id, "Invoice");
      const items = await loadItems(tx, { invoice_id: invoiceId });
      const credited = await creditedSoFar(tx, invoiceId);
      const money = (d: Decimal) => amountIn(d, inv.currency);
      return items.map((it) => {
        const done = credited.get(it.id)?.taxable ?? new Decimal(0);
        return {
          invoice_item_id: it.id,
          position: it.position,
          name: it.name,
          quantity: it.quantity,
          unit: it.unit,
          taxable: it.taxable,
          currency: inv.currency,
          tax_rates: it.tax_rates,
          credited: money(done),
          creditable: money(new Decimal(it.taxable).minus(done)),
        };
      });
    });
  }

  /** Compute the lines and totals of a credit note against the invoice as it stands now. */
  private async compute(
    tx: Tx,
    invoice: { id: string; round_off_enabled: boolean; currency: string },
    requests: CreditLineRequest[] | undefined,
    excludeId?: string,
  ) {
    const items = await loadItems(tx, { invoice_id: invoice.id });
    const currency = getCurrency(invoice.currency);
    const money = (d: Decimal) => amountIn(d, invoice.currency);
    const byId = new Map(items.map((it) => [it.id as string, it]));
    const credited = await creditedSoFar(tx, invoice.id, excludeId);
    const remainingOf = (it: { id: string; taxable: string }) =>
      new Decimal(it.taxable).minus(credited.get(it.id)?.taxable ?? 0);
    const wanted: { item: (typeof items)[number]; amount: Decimal; quantity: string; index: number }[] = [];
    if (!requests) {
      for (const it of items) {
        const left = remainingOf(it);
        if (left.greaterThan(0))
          wanted.push({ item: it, amount: left, quantity: it.quantity, index: wanted.length });
      }
      if (!wanted.length) throw invalidTransition("Everything on this invoice has already been credited");
    } else {
      if (!requests.length)
        throw validation("Add at least one line", [
          { field: "lines", code: "required", message: "Choose what to credit" },
        ]);
      const seen = new Set<string>();
      requests.forEach((r, i) => {
        const it = byId.get(r.invoice_item_id);
        if (!it || seen.has(r.invoice_item_id))
          throw validation("Invoice line not found", [
            {
              field: `lines.${i}.invoice_item_id`,
              code: "not_found",
              message: "Choose a line of this invoice, once",
            },
          ]);
        seen.add(r.invoice_item_id);
        let amount: Decimal;
        let quantity: string;
        if (r.amount !== undefined) {
          amount = new Decimal(moneyIn(r.amount, `lines.${i}.amount`, invoice.currency));
          quantity = r.quantity ?? (amount.equals(it.taxable) ? it.quantity : "1");
        } else if (r.quantity !== undefined) {
          const q = new Decimal(r.quantity);
          if (!q.greaterThan(0) || q.greaterThan(it.quantity))
            throw validation("Quantity out of range", [
              { field: `lines.${i}.quantity`, code: "out_of_range", message: `Enter up to ${it.quantity}` },
            ]);
          amount = new Decimal(it.taxable)
            .times(q)
            .dividedBy(it.quantity)
            .toDecimalPlaces(currency.minorUnits, Decimal.ROUND_HALF_UP);
          quantity = q.toString();
        } else
          throw validation("Enter an amount or a quantity", [
            { field: `lines.${i}.amount`, code: "required", message: "Enter the amount to credit" },
          ]);
        wanted.push({ item: it, amount, quantity, index: i });
      });
    }
    let totals;
    try {
      totals = calculateCreditNote({
        currency,
        roundOffToWhole: invoice.round_off_enabled,
        lines: wanted.map((w) => {
          const done = credited.get(w.item.id);
          return {
            taxable: money(w.amount),
            source: { taxable: w.item.taxable, taxes: w.item.taxes },
            alreadyCredited: {
              taxable: done ? money(done.taxable) : "0",
              taxes: done
                ? [...done.taxes.values()].map((t) => ({
                    type: t.type,
                    rate: t.rate,
                    amount: money(t.sum),
                  }))
                : [],
            },
          };
        }),
      });
    } catch (err) {
      if (err instanceof MoneyError) {
        const m = /^lines\[(\d+)\]/.exec(err.message);
        const index = m ? wanted[Number(m[1])]!.index : 0;
        throw validation(err.message.replace(/^lines\[\d+\]\.taxable/, "Amount"), [
          {
            field: `lines.${index}.amount`,
            code: err.code,
            message: err.message.replace(/^lines\[\d+\]\.taxable/, "Amount"),
          },
        ]);
      }
      throw err;
    }
    const lines: (ResolvedLine & { source_item_id: string })[] = wanted.map((w, i) => ({
      position: i + 1,
      product_id: w.item.product_id,
      name: w.item.name,
      description: w.item.description,
      item_code: w.item.item_code,
      unit: w.item.unit,
      quantity: new Decimal(w.quantity).toString(),
      unit_price: w.amount.dividedBy(w.quantity).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4),
      discount: null,
      tax_category_id: w.item.tax_category_id,
      tax_category_name: w.item.tax_category_name,
      // Credit notes follow the invoice line's stored taxes; the kind is not used to compute them.
      tax_kind: (w.item.tax_rates as unknown[]).length ? "taxable" : "zero_rated",
      tax_rates: w.item.tax_rates,
      price_source: "manual",
      discount_allowed: true,
      source_item_id: w.item.id,
    }));
    return { lines, totals };
  }

  async create(ctx: RequestContext, invoiceId: string, input: CreditNoteInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("credit_note:write");
      const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      const inv = await loadInvoice(tx, invoiceId, today, true);
      assertReadable(owners, inv.owner_member_id, "Invoice");
      if (inv.status === "draft") throw invalidTransition("Edit the draft invoice instead of crediting it");
      if (inv.status === "void") throw invalidTransition("A void invoice cannot be credited");
      const issueDate = input.issue_date ?? today;
      if (issueDate < inv.issue_date)
        throw validation("A credit note cannot be dated before its invoice", [
          { field: "issue_date", code: "before_invoice", message: `Use ${inv.issue_date} or later` },
        ]);
      const { lines, totals } = await this.compute(tx, inv, input.lines);
      const id = newId();
      await tx.query(
        `INSERT INTO credit_notes (id, organization_id, status, invoice_id, company_id, owner_member_id, issue_date, reason,
           reason_note, currency, exchange_rate, tax_regime, tax_treatment, place_of_supply_region, place_of_supply_country,
           sales_tax_rate_id, supplier, customer, round_off_enabled, taxable_total, tax_totals,
           tax_total, round_off, grand_total, remaining, created_at, created_by, updated_by)
         VALUES ($1,$2,'draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23,$24,$25,$25)`,
        [
          id,
          ctx.orgId,
          invoiceId,
          inv.company_id,
          inv.owner_member_id,
          issueDate,
          input.reason,
          input.reason_note ?? null,
          inv.currency,
          inv.exchange_rate,
          inv.tax_regime,
          inv.tax_treatment,
          inv.place_of_supply_region,
          inv.place_of_supply_country,
          inv.sales_tax_rate_id,
          JSON.stringify(inv.supplier),
          JSON.stringify(inv.customer),
          inv.round_off_enabled,
          totals.taxableTotal,
          JSON.stringify(totals.taxTotals),
          totals.taxTotal,
          totals.roundOff,
          totals.grandTotal,
          now,
          ctx.userId,
        ],
      );
      await insertItems(tx, ctx.orgId, { credit_note_id: id }, lines, totals.lines);
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "credit_note",
        documentId: id,
        event: "created",
        actorType: "user",
        actorId: ctx.userId,
        note: `Against invoice ${inv.number}`,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "credit_note.created",
        entityType: "credit_note",
        entityId: id,
        changes: { invoice_id: invoiceId, reason: input.reason, grand_total: totals.grandTotal },
      });
      return this.detail(tx, id);
    });
  }

  /**
   * Issue: recompute against what has been credited by then, take the next number, and (by
   * default) apply it to the original invoice up to its balance. Any remainder stays as credit.
   */
  async issue(ctx: RequestContext, id: string, input: { apply_to_invoice?: boolean } = {}) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { cn, grants } = await this.readable(tx, ctx, id, true);
      grants.require("credit_note:write");
      if (cn.status !== "draft") throw invalidTransition(`A ${cn.status} credit note cannot be issued`);
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      if (cn.issue_date > today)
        throw validation("A credit note cannot be issued with a future date", [
          { field: "issue_date", code: "in_future", message: "Use today's date or an earlier one" },
        ]);
      const inv = await loadInvoice(tx, cn.invoice_id, today, true);
      if (inv.status === "void") throw invalidTransition("The invoice was voided");
      // Recompute: another credit note may have been issued since this draft was made.
      const draftItems = await loadItems(tx, { credit_note_id: id });
      const { lines, totals } = await this.compute(
        tx,
        inv,
        draftItems.map((d) => ({
          invoice_item_id: d.source_item_id,
          amount: d.taxable,
          quantity: d.quantity,
        })),
        id,
      );
      await tx.query("DELETE FROM document_items WHERE credit_note_id = $1", [id]);
      await insertItems(tx, ctx.orgId, { credit_note_id: id }, lines, totals.lines);
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const number = await nextDocumentNumber(
        tx,
        ctx.orgId,
        "credit_note",
        settings.credit_note_prefix,
        cn.issue_date,
        settings.fy_start_month,
        numbering(settings),
      );
      await tx.query(
        `UPDATE credit_notes SET status = 'issued', number = $2, financial_year = $3, issued_at = $4, taxable_total = $5,
           tax_totals = $6, tax_total = $7, round_off = $8, grand_total = $9, remaining = $9, updated_by = $10 WHERE id = $1`,
        [
          id,
          number,
          financialYearOf(cn.issue_date, settings.fy_start_month),
          now,
          totals.taxableTotal,
          JSON.stringify(totals.taxTotals),
          totals.taxTotal,
          totals.roundOff,
          totals.grandTotal,
          ctx.userId,
        ],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "credit_note",
        documentId: id,
        event: "issued",
        actorType: "user",
        actorId: ctx.userId,
        note: `Issued as ${number}`,
        at: now,
      });
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "invoice",
        documentId: inv.id,
        event: "credit_note_issued",
        actorType: "user",
        actorId: ctx.userId,
        note: `${number} for ${cn.currency} ${totals.grandTotal} (${cn.reason})`,
        at: now,
      });
      let applied = new Decimal(0);
      const balance = new Decimal(inv.balance_due);
      if (input.apply_to_invoice !== false && balance.greaterThan(0) && inv.status !== "void") {
        const amount = Decimal.min(balance, totals.grandTotal);
        applied = await allocateToInvoices(
          tx,
          ctx,
          { kind: "credit_note", id, number, currency: cn.currency },
          cn.company_id,
          new Decimal(totals.grandTotal),
          [{ invoice_id: inv.id, amount: amountIn(amount, cn.currency) }],
          cn.issue_date,
          now,
        );
        await tx.query(
          "UPDATE credit_notes SET amount_applied = $2, remaining = grand_total - $2 WHERE id = $1",
          [id, amountIn(applied, cn.currency)],
        );
      }
      await writeAudit(tx, ctx, {
        action: "credit_note.issued",
        entityType: "credit_note",
        entityId: id,
        changes: {
          number,
          invoice_id: inv.id,
          grand_total: totals.grandTotal,
          applied: amountIn(applied, cn.currency),
        },
      });
      await enqueueEvent(tx, ctx, {
        type: "credit_note.issued",
        subjectType: "credit_note",
        subjectId: id,
        data: {
          credit_note_id: id,
          number,
          invoice_id: inv.id,
          grand_total: totals.grandTotal,
          currency: cn.currency,
        },
      });
      return this.detail(tx, id);
    });
  }

  /** Apply remaining credit to open invoices of the same customer. */
  async apply(ctx: RequestContext, id: string, allocations: { invoice_id: string; amount: string }[]) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { cn, grants } = await this.readable(tx, ctx, id, true);
      grants.require("credit_note:write");
      if (cn.status !== "issued") throw invalidTransition("Only an issued credit note can be applied");
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      const applied = await allocateToInvoices(
        tx,
        ctx,
        { kind: "credit_note", id, number: cn.number, currency: cn.currency },
        cn.company_id,
        new Decimal(cn.remaining),
        allocations,
        today,
        now,
      );
      await tx.query(
        "UPDATE credit_notes SET amount_applied = amount_applied + $2, remaining = remaining - $2 WHERE id = $1",
        [id, amountIn(applied, cn.currency)],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "credit_note",
        documentId: id,
        event: "applied",
        actorType: "user",
        actorId: ctx.userId,
        note: `${cn.currency} ${amountIn(applied, cn.currency)} applied`,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "credit_note.applied",
        entityType: "credit_note",
        entityId: id,
        changes: { allocations },
      });
      return this.detail(tx, id);
    });
  }

  /** Pay the remaining credit back to the customer. */
  async refund(ctx: RequestContext, id: string, input: RefundInput, idempotencyKey?: string) {
    return withTenant(this.db, ctx.orgId, (tx) =>
      withIdempotency(tx, ctx, idempotencyKey, { op: "credit_note.refund", id, input }, async () => {
        const { cn, grants } = await this.readable(tx, ctx, id, true);
        grants.require("payment:reverse");
        if (cn.status !== "issued") throw invalidTransition("Only an issued credit note can be refunded");
        const amount = new Decimal(moneyIn(input.amount, "amount", cn.currency));
        if (amount.greaterThan(cn.remaining))
          throw validation("More than the remaining credit", [
            {
              field: "amount",
              code: "exceeds_available",
              message: `Only ${cn.currency} ${cn.remaining} remains`,
            },
          ]);
        const now = this.clock.now();
        const today = await orgToday(tx, now);
        const refundDate = input.refund_date ?? today;
        if (refundDate > today || refundDate < cn.issue_date)
          throw validation("Refund date out of range", [
            {
              field: "refund_date",
              code: "out_of_range",
              message: `Use a date from ${cn.issue_date} to today`,
            },
          ]);
        await tx.query(
          `INSERT INTO refunds (id, organization_id, company_id, credit_note_id, refund_date, amount, method, reference, reason,
             created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            newId(),
            ctx.orgId,
            cn.company_id,
            id,
            refundDate,
            amountIn(amount, cn.currency),
            input.method,
            input.reference ?? null,
            input.reason,
            now,
            ctx.userId,
          ],
        );
        await tx.query(
          "UPDATE credit_notes SET amount_refunded = amount_refunded + $2, remaining = remaining - $2 WHERE id = $1",
          [id, amountIn(amount, cn.currency)],
        );
        await recordDocEvent(tx, ctx.orgId, {
          documentType: "credit_note",
          documentId: id,
          event: "refunded",
          actorType: "user",
          actorId: ctx.userId,
          note: `${cn.currency} ${amountIn(amount, cn.currency)} refunded: ${input.reason}`,
          at: now,
        });
        await writeAudit(tx, ctx, {
          action: "credit_note.refunded",
          entityType: "credit_note",
          entityId: id,
          reason: input.reason,
          changes: { amount: amountIn(amount, cn.currency), currency: cn.currency, method: input.method },
        });
        return this.detail(tx, id);
      }),
    );
  }

  async void(ctx: RequestContext, id: string, reason: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { cn, grants } = await this.readable(tx, ctx, id, true);
      grants.require("credit_note:write");
      if (cn.status !== "issued") throw invalidTransition(`A ${cn.status} credit note cannot be voided`);
      if (new Decimal(cn.amount_applied).greaterThan(0) || new Decimal(cn.amount_refunded).greaterThan(0))
        throw invalidTransition("This credit note was applied or refunded, so it cannot be voided");
      const now = this.clock.now();
      await tx.query(
        "UPDATE credit_notes SET status = 'void', voided_at = $2, voided_on = $3, void_reason = $4, updated_by = $5 WHERE id = $1",
        [id, now, await orgToday(tx, now), reason, ctx.userId],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "credit_note",
        documentId: id,
        event: "voided",
        actorType: "user",
        actorId: ctx.userId,
        note: reason,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "credit_note.voided",
        entityType: "credit_note",
        entityId: id,
        reason,
      });
      return this.detail(tx, id);
    });
  }

  async remove(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { cn, grants } = await this.readable(tx, ctx, id, true);
      grants.require("credit_note:write");
      if (cn.status !== "draft") throw invalidTransition("Only a draft credit note can be deleted");
      await tx.query("DELETE FROM credit_notes WHERE id = $1", [id]);
      await writeAudit(tx, ctx, {
        action: "credit_note.draft_deleted",
        entityType: "credit_note",
        entityId: id,
      });
    });
  }
}
