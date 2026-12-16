import { Decimal, isSupportedCurrency } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import { actorUserId, type RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { withIdempotency } from "../../../shared/idempotency.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { orgToday } from "../../catalogue/index.js";
import { cursorFilter, decodeCursor, likePattern, toPage } from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";
import { docEvents, nextDocumentNumber, recordDocEvent } from "../../sales/index.js";
import {
  amountIn,
  invalidTransition,
  loadBillingSettings,
  lockInvoices,
  moneyIn,
  numbering,
  settleInvoice,
} from "./billing-common.js";

/**
 * Payments are a ledger, separate from invoices (spec §4.11): a payment is money received from a
 * customer; allocations link parts of it to invoices; whatever is not allocated stays as the
 * customer's unallocated credit (overpayments too) until it is allocated later or refunded.
 * Nothing is edited or deleted: mistakes are reversed (with a reason) and entered again.
 */
export type PaymentMethod =
  "bank_transfer" | "upi" | "cash" | "cheque" | "card" | "direct_debit" | "online" | "other";

export interface AllocationInput {
  invoice_id: string;
  amount: string;
}

export interface PaymentInput {
  company_id: string;
  payment_date?: string;
  amount: string;
  /** Defaults to the customer's currency, else the organization's. Allocations must be in the same currency. */
  currency?: string;
  method: PaymentMethod;
  reference?: string | null;
  notes?: string | null;
  allocations?: AllocationInput[];
}

export interface RefundInput {
  amount: string;
  refund_date?: string;
  method: PaymentMethod;
  reference?: string | null;
  reason: string;
}

export interface PaymentListQuery {
  q?: string;
  company_id?: string;
  method?: PaymentMethod;
  status?: "completed" | "reversed";
  unallocated?: boolean;
  from?: string;
  to?: string;
  limit: number;
  cursor?: string;
}

const PAYMENT_COLUMNS = `p.id, p.number, p.company_id, co.name AS company_name, p.payment_date, p.amount::text, p.currency,
  p.method, p.reference, p.notes, p.status, p.amount_allocated::text, p.amount_refunded::text, p.unallocated::text,
  p.reversed_at, p.reversed_on, p.reversal_reason, p.created_at, p.gateway_id, p.provider_payment_id,
  (SELECT g.provider FROM payment_gateways g WHERE g.id = p.gateway_id) AS gateway_provider,
  (SELECT u.name FROM users u WHERE u.id = p.created_by) AS recorded_by`;

async function loadPayment(tx: Tx, id: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM payments WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(
    `SELECT ${PAYMENT_COLUMNS} FROM payments p JOIN companies co ON co.id = p.company_id WHERE p.id = $1`,
    [id],
  );
  if (!rows[0]) throw notFound("Payment");
  return rows[0];
}

/** What a payment receipt shows. Reversed payments have no receipt. */
async function receiptData(tx: Tx, orgId: string, id: string, companyId: string | null) {
  const p = await loadPayment(tx, id);
  if (companyId && p.company_id !== companyId) throw notFound("Payment");
  if (p.status !== "completed") throw notFound("Payment");
  const { rows: allocations } = await tx.query<{
    invoice_number: string;
    issue_date: string;
    amount: string;
  }>(
    `SELECT i.number AS invoice_number, i.issue_date, a.amount::text FROM payment_allocations a
       JOIN invoices i ON i.id = a.invoice_id
      WHERE a.payment_id = $1 AND a.reversed_at IS NULL ORDER BY a.created_at`,
    [id],
  );
  const { rows: co } = await tx.query<{ name: string; legal_name: string | null; tax_id: string | null }>(
    "SELECT name, legal_name, tax_id FROM companies WHERE id = $1",
    [p.company_id],
  );
  const { rows: org } = await tx.query<{ display_name: string; legal_name: string | null; locale: string }>(
    "SELECT display_name, legal_name, locale FROM organizations WHERE id = $1",
    [orgId],
  );
  return {
    receipt: {
      number: p.number as string,
      payment_date: p.payment_date as string,
      amount: p.amount as string,
      currency: p.currency as string,
      method: p.method as string,
      reference: (p.reference as string | null) ?? null,
      gateway_provider: (p.gateway_provider as string | null) ?? null,
      amount_refunded: p.amount_refunded as string,
      unallocated: p.unallocated as string,
      allocations,
    },
    customer: co[0]!,
    organization: org[0]!,
    settings: await loadBillingSettings(tx, orgId),
  };
}

export type ReceiptData = Awaited<ReturnType<typeof receiptData>>;

function assertDate(value: string, today: string, field: string) {
  if (value > today)
    throw validation("The date is in the future", [
      { field, code: "in_future", message: "Use today's date or an earlier one" },
    ]);
}

/**
 * Validate and apply allocations of `available` money to open invoices of one customer. Locks the
 * invoices (by id order), checks each amount against the balance at that moment, writes the
 * allocation rows and resettles the invoices. Money is never converted: every invoice must be in
 * the source's currency. Returns the total allocated.
 */
export async function allocateToInvoices(
  tx: Tx,
  ctx: RequestContext,
  source:
    | { kind: "payment"; id: string; number: string; currency: string }
    | { kind: "credit_note"; id: string; number: string; currency: string },
  companyId: string,
  available: Decimal,
  allocations: AllocationInput[],
  on: string,
  now: Date,
): Promise<Decimal> {
  const seen = new Set<string>();
  const parsed = allocations.map((a, i) => {
    if (seen.has(a.invoice_id))
      throw validation("An invoice appears twice", [
        {
          field: `allocations.${i}.invoice_id`,
          code: "duplicate",
          message: "Combine the amounts into one line",
        },
      ]);
    seen.add(a.invoice_id);
    return {
      ...a,
      amount: new Decimal(moneyIn(a.amount, `allocations.${i}.amount`, source.currency)),
      index: i,
    };
  });
  const total = parsed.reduce((s, a) => s.plus(a.amount), new Decimal(0));
  if (total.greaterThan(available))
    throw validation("Allocations exceed the amount available", [
      {
        field: "allocations",
        code: "exceeds_available",
        message: `Only ${amountIn(available, source.currency)} is available to allocate`,
      },
    ]);
  await lockInvoices(
    tx,
    parsed.map((a) => a.invoice_id),
  );
  for (const a of parsed) {
    const { rows } = await tx.query(
      "SELECT id, number, company_id, status, currency, balance_due::text FROM invoices WHERE id = $1",
      [a.invoice_id],
    );
    const inv = rows[0];
    const field = `allocations.${a.index}`;
    if (!inv || inv.company_id !== companyId)
      throw validation("Invoice not found for this customer", [
        {
          field: `${field}.invoice_id`,
          code: "not_found",
          message: "Choose an open invoice of this customer",
        },
      ]);
    if (!["issued", "partially_paid"].includes(inv.status))
      throw validation(`Invoice ${inv.number ?? ""} is not open`, [
        {
          field: `${field}.invoice_id`,
          code: "not_open",
          message: `A ${inv.status} invoice cannot take payments`,
        },
      ]);
    if (inv.currency !== source.currency)
      throw validation(`Invoice ${inv.number} is in ${inv.currency}`, [
        {
          field: `${field}.invoice_id`,
          code: "currency_mismatch",
          message: `Only ${source.currency} invoices can take this ${source.kind === "payment" ? "payment" : "credit"}`,
        },
      ]);
    if (a.amount.greaterThan(inv.balance_due))
      throw validation(`More than the balance of ${inv.number}`, [
        {
          field: `${field}.amount`,
          code: "exceeds_balance",
          message: `The balance due on ${inv.number} is ${inv.currency} ${inv.balance_due}`,
        },
      ]);
    if (source.kind === "payment")
      await tx.query(
        `INSERT INTO payment_allocations (id, organization_id, payment_id, invoice_id, amount, allocated_on, created_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          newId(),
          ctx.orgId,
          source.id,
          a.invoice_id,
          amountIn(a.amount, source.currency),
          on,
          now,
          actorUserId(ctx),
        ],
      );
    else
      await tx.query(
        `INSERT INTO credit_applications (id, organization_id, credit_note_id, invoice_id, amount, applied_on, created_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          newId(),
          ctx.orgId,
          source.id,
          a.invoice_id,
          amountIn(a.amount, source.currency),
          on,
          now,
          actorUserId(ctx),
        ],
      );
    const settled = await settleInvoice(tx, a.invoice_id);
    await recordDocEvent(tx, ctx.orgId, {
      documentType: "invoice",
      documentId: a.invoice_id,
      event: source.kind === "payment" ? "payment_applied" : "credit_applied",
      actorType: ctx.actorType ?? "user",
      actorId: actorUserId(ctx),
      note: `${source.currency} ${amountIn(a.amount, source.currency)} from ${source.number}. Balance due ${settled.balance_due}`,
      at: now,
    });
    if (settled.status === "paid")
      await enqueueEvent(tx, ctx, {
        type: "invoice.paid",
        subjectType: "invoice",
        subjectId: a.invoice_id,
        data: { invoice_id: a.invoice_id, number: inv.number },
      });
  }
  return total;
}

/** Where a payment came from, when a gateway collected it. */
export interface GatewayPaymentSource {
  gatewayId: string;
  providerPaymentId: string;
}

/**
 * Record money received and allocate it, inside the caller's transaction. The caller checks
 * permissions: a user needs payment:record; a verified gateway webhook acts as the system.
 */
export async function recordPaymentTx(
  tx: Tx,
  ctx: RequestContext,
  now: Date,
  input: PaymentInput,
  gateway?: GatewayPaymentSource,
): Promise<string> {
  const { rows: co } = await tx.query<{ id: string; default_currency: string | null }>(
    "SELECT id, default_currency FROM companies WHERE id = $1",
    [input.company_id],
  );
  if (!co[0])
    throw validation("Customer not found", [
      { field: "company_id", code: "not_found", message: "Choose a customer" },
    ]);
  const today = await orgToday(tx, now);
  const paymentDate = input.payment_date ?? today;
  assertDate(paymentDate, today, "payment_date");
  const settings = await loadBillingSettings(tx, ctx.orgId);
  const currency = input.currency ?? co[0].default_currency ?? settings.default_currency;
  if (!isSupportedCurrency(currency))
    throw validation("Unsupported currency", [
      { field: "currency", code: "unsupported_currency", message: "Choose a supported currency" },
    ]);
  const amount = new Decimal(moneyIn(input.amount, "amount", currency));
  const number = await nextDocumentNumber(
    tx,
    ctx.orgId,
    "receipt",
    settings.receipt_prefix,
    paymentDate,
    settings.fy_start_month,
    numbering(settings),
  );
  const id = newId();
  await tx.query(
    `INSERT INTO payments (id, organization_id, number, company_id, payment_date, amount, method, reference, notes,
         unallocated, created_at, created_by, currency, gateway_id, provider_payment_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$6,$10,$11,$12,$13,$14)`,
    [
      id,
      ctx.orgId,
      number,
      input.company_id,
      paymentDate,
      amountIn(amount, currency),
      input.method,
      input.reference ?? null,
      input.notes ?? null,
      now,
      actorUserId(ctx),
      currency,
      gateway?.gatewayId ?? null,
      gateway?.providerPaymentId ?? null,
    ],
  );
  let allocated = new Decimal(0);
  if (input.allocations?.length)
    allocated = await allocateToInvoices(
      tx,
      ctx,
      { kind: "payment", id, number, currency },
      input.company_id,
      amount,
      input.allocations,
      paymentDate,
      now,
    );
  await tx.query("UPDATE payments SET amount_allocated = $2, unallocated = $3 WHERE id = $1", [
    id,
    amountIn(allocated, currency),
    amountIn(amount.minus(allocated), currency),
  ]);
  await recordDocEvent(tx, ctx.orgId, {
    documentType: "payment",
    documentId: id,
    event: "recorded",
    actorType: ctx.actorType ?? "user",
    actorId: actorUserId(ctx),
    note: `${currency} ${amountIn(amount, currency)} by ${input.method.replace("_", " ")}${allocated.isZero() ? "" : `, ${amountIn(allocated, currency)} allocated`}`,
    at: now,
  });
  await writeAudit(tx, ctx, {
    action: "payment.recorded",
    entityType: "payment",
    entityId: id,
    changes: {
      number,
      company_id: input.company_id,
      amount: amountIn(amount, currency),
      currency,
      method: input.method,
      allocations: input.allocations ?? [],
      ...(gateway ? { gateway_id: gateway.gatewayId, provider_payment_id: gateway.providerPaymentId } : {}),
    },
  });
  await enqueueEvent(tx, ctx, {
    type: "payment.recorded",
    subjectType: "payment",
    subjectId: id,
    data: {
      payment_id: id,
      number,
      company_id: input.company_id,
      amount: amountIn(amount, currency),
      currency,
    },
  });
  return id;
}

export class PaymentService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(ctx: RequestContext, query: PaymentListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:read");
      const params: unknown[] = [];
      const where = ["TRUE"];
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(
          `(p.number ILIKE $${params.length} OR p.reference ILIKE $${params.length} OR co.name ILIKE $${params.length})`,
        );
      }
      for (const col of ["company_id", "method", "status"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`p.${col} = $${params.length}`);
        }
      }
      if (query.unallocated) where.push("p.unallocated > 0");
      if (query.from) {
        params.push(query.from);
        where.push(`p.payment_date >= $${params.length}::date`);
      }
      if (query.to) {
        params.push(query.to);
        where.push(`p.payment_date <= $${params.length}::date`);
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "p", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${PAYMENT_COLUMNS} FROM payments p JOIN companies co ON co.id = p.company_id
          WHERE ${where.join(" AND ")} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, query.limit);
    });
  }

  private async detail(tx: Tx, id: string) {
    const p = await loadPayment(tx, id);
    const { rows: allocations } = await tx.query(
      `SELECT a.id, a.invoice_id, i.number AS invoice_number, i.issue_date, i.grand_total::text, a.amount::text,
              a.allocated_on, a.reversed_at, a.reversed_on
         FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id WHERE a.payment_id = $1 ORDER BY a.created_at`,
      [id],
    );
    const { rows: refunds } = await tx.query(
      `SELECT id, refund_date, amount::text, method, reference, reason, created_at FROM refunds
        WHERE payment_id = $1 ORDER BY created_at`,
      [id],
    );
    return { ...p, allocations, refunds, history: await docEvents(tx, id) };
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:read");
      return this.detail(tx, id);
    });
  }

  /** Data for a payment receipt PDF (staff). */
  async receiptData(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:read");
      return receiptData(tx, ctx.orgId, id, null);
    });
  }

  /** Customer portal: a receipt for one of the signed-in customer's payments. */
  portalReceiptData(tx: Tx, orgId: string, companyId: string, id: string) {
    return receiptData(tx, orgId, id, companyId);
  }

  /** Record money received, optionally allocating it to invoices in the same step (scenario 4). */
  async record(ctx: RequestContext, input: PaymentInput, idempotencyKey?: string) {
    return withTenant(this.db, ctx.orgId, (tx) =>
      withIdempotency(tx, ctx, idempotencyKey, { op: "payment.record", input }, async () => {
        (await loadGrants(tx, ctx.memberId)).require("payment:record");
        const id = await recordPaymentTx(tx, ctx, this.clock.now(), input);
        return this.detail(tx, id);
      }),
    );
  }

  /** Allocate the unallocated part of a payment to invoices. */
  async allocate(ctx: RequestContext, id: string, allocations: AllocationInput[]) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:record");
      const p = await loadPayment(tx, id, true);
      if (p.status !== "completed") throw invalidTransition("A reversed payment cannot be allocated");
      if (!allocations.length)
        throw validation("Choose at least one invoice", [
          { field: "allocations", code: "required", message: "Choose at least one invoice" },
        ]);
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      const on = today < p.payment_date ? p.payment_date : today;
      const allocated = await allocateToInvoices(
        tx,
        ctx,
        { kind: "payment", id, number: p.number, currency: p.currency },
        p.company_id,
        new Decimal(p.unallocated),
        allocations,
        on,
        now,
      );
      await tx.query(
        "UPDATE payments SET amount_allocated = amount_allocated + $2, unallocated = unallocated - $2 WHERE id = $1",
        [id, amountIn(allocated, p.currency)],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "payment",
        documentId: id,
        event: "allocated",
        actorType: "user",
        actorId: ctx.userId,
        note: `${p.currency} ${amountIn(allocated, p.currency)} allocated`,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "payment.allocated",
        entityType: "payment",
        entityId: id,
        changes: { allocations },
      });
      return this.detail(tx, id);
    });
  }

  /**
   * Reverse a payment entered by mistake or returned by the bank (e.g. a bounced cheque): every
   * allocation is reversed and the invoices are reopened. Refunded payments cannot be reversed.
   */
  async reverse(ctx: RequestContext, id: string, reason: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:reverse");
      const p = await loadPayment(tx, id, true);
      if (p.status === "reversed") throw invalidTransition("The payment is already reversed");
      if (new Decimal(p.amount_refunded).greaterThan(0))
        throw invalidTransition("Part of this payment was refunded, so it cannot be reversed");
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      const { rows: active } = await tx.query<{ invoice_id: string; amount: string }>(
        "SELECT invoice_id, amount::text FROM payment_allocations WHERE payment_id = $1 AND reversed_at IS NULL",
        [id],
      );
      await lockInvoices(
        tx,
        active.map((a) => a.invoice_id),
      );
      await tx.query(
        "UPDATE payment_allocations SET reversed_at = $2, reversed_on = $3 WHERE payment_id = $1 AND reversed_at IS NULL",
        [id, now, today],
      );
      await tx.query(
        `UPDATE payments SET status = 'reversed', amount_allocated = 0, unallocated = 0, reversed_at = $2, reversed_on = $3,
                reversal_reason = $4 WHERE id = $1`,
        [id, now, today, reason],
      );
      for (const a of active) {
        const settled = await settleInvoice(tx, a.invoice_id);
        await recordDocEvent(tx, ctx.orgId, {
          documentType: "invoice",
          documentId: a.invoice_id,
          event: "payment_reversed",
          actorType: "user",
          actorId: ctx.userId,
          note: `${a.amount} from ${p.number} reversed: ${reason}. Balance due ${settled.balance_due}`,
          at: now,
        });
      }
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "payment",
        documentId: id,
        event: "reversed",
        actorType: "user",
        actorId: ctx.userId,
        note: reason,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "payment.reversed",
        entityType: "payment",
        entityId: id,
        reason,
        changes: { number: p.number, amount: p.amount, allocations: active },
      });
      await enqueueEvent(tx, ctx, {
        type: "payment.reversed",
        subjectType: "payment",
        subjectId: id,
        data: { payment_id: id, number: p.number, amount: p.amount, reason },
      });
      return this.detail(tx, id);
    });
  }

  /** Pay back part or all of the unallocated amount. */
  async refund(ctx: RequestContext, id: string, input: RefundInput, idempotencyKey?: string) {
    return withTenant(this.db, ctx.orgId, (tx) =>
      withIdempotency(tx, ctx, idempotencyKey, { op: "payment.refund", id, input }, async () => {
        (await loadGrants(tx, ctx.memberId)).require("payment:reverse");
        const p = await loadPayment(tx, id, true);
        if (p.status !== "completed") throw invalidTransition("A reversed payment cannot be refunded");
        const amount = new Decimal(moneyIn(input.amount, "amount", p.currency));
        if (amount.greaterThan(p.unallocated))
          throw validation("More than the unallocated amount", [
            {
              field: "amount",
              code: "exceeds_available",
              message: `Only ${p.currency} ${p.unallocated} is unallocated`,
            },
          ]);
        const now = this.clock.now();
        const today = await orgToday(tx, now);
        const refundDate = input.refund_date ?? today;
        assertDate(refundDate, today, "refund_date");
        if (refundDate < p.payment_date)
          throw validation("A refund cannot be dated before the payment", [
            { field: "refund_date", code: "before_payment", message: `Use ${p.payment_date} or later` },
          ]);
        await tx.query(
          `INSERT INTO refunds (id, organization_id, company_id, payment_id, refund_date, amount, method, reference, reason,
             created_at, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            newId(),
            ctx.orgId,
            p.company_id,
            id,
            refundDate,
            amountIn(amount, p.currency),
            input.method,
            input.reference ?? null,
            input.reason,
            now,
            ctx.userId,
          ],
        );
        await tx.query(
          "UPDATE payments SET amount_refunded = amount_refunded + $2, unallocated = unallocated - $2 WHERE id = $1",
          [id, amountIn(amount, p.currency)],
        );
        await recordDocEvent(tx, ctx.orgId, {
          documentType: "payment",
          documentId: id,
          event: "refunded",
          actorType: "user",
          actorId: ctx.userId,
          note: `${p.currency} ${amountIn(amount, p.currency)} refunded: ${input.reason}`,
          at: now,
        });
        await writeAudit(tx, ctx, {
          action: "payment.refunded",
          entityType: "payment",
          entityId: id,
          reason: input.reason,
          changes: { amount: amountIn(amount, p.currency), currency: p.currency, method: input.method },
        });
        return this.detail(tx, id);
      }),
    );
  }
}
