import { Decimal, financialYearOf } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import { actorUserId, type RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { orgToday } from "../../catalogue/index.js";
import {
  assertAssignableOwner,
  assertReadable,
  assertWritable,
  cursorFilter,
  decodeCursor,
  likePattern,
  loadDeal,
  ownerFilter,
  ownersFor,
  toPage,
} from "../../crm/index.js";
import { loadGrants, type Grants } from "../../organization/index.js";
import {
  addDays,
  buildDocument,
  docEvents,
  insertItems,
  itemsToDrafts,
  loadItems,
  loadQuotation,
  loadVersion,
  nextDocumentNumber,
  recordDocEvent,
  totalsColumns,
  type BuiltDocument,
  type Discount,
  type LineDraft,
  mergeTaxHeader,
  type TaxHeaderInput,
} from "../../sales/index.js";
import {
  INVOICE_COLUMNS,
  INVOICE_FROM,
  amountIn,
  numbering,
  billingEmailFor,
  createInvoiceShareLink,
  findInvoiceShare,
  invalidTransition,
  loadBillingSettings,
  loadInvoice,
  loadInvoiceWithItems,
  orgDisplayName,
  publicInvoiceUrl,
  queueEmail,
  type BillingSettings,
} from "./billing-common.js";

/**
 * Invoices (spec module I and §4.10).
 *
 *   draft ──issue──▶ issued ──payment / credit──▶ partially_paid ──▶ paid
 *     │                 │                              │
 *   delete            void (only while nothing is paid or credited; reason required)
 *
 * "Overdue" is derived, never stored: issued or partially paid, balance > 0 and due date before
 * today in the organization's timezone. A partially paid invoice past its due date is shown as
 * overdue and keeps its outstanding balance.
 *
 * The number is allocated only when the invoice is issued, from a per-financial-year series that
 * is locked for the rest of the transaction (concurrent issues queue; a rollback returns the number).
 * Issued invoices are immutable (DB trigger); corrections use credit notes or void + replacement.
 */
export interface InvoiceInput extends TaxHeaderInput {
  company_id?: string;
  contact_id?: string | null;
  deal_id?: string | null;
  owner_member_id?: string;
  issue_date?: string;
  payment_terms_days?: number;
  due_date?: string;
  customer_po_number?: string | null;
  prices_include_tax?: boolean;
  /** India GST: the recipient pays the tax. Under VAT, use tax_treatment "reverse_charge". */
  reverse_charge?: boolean;
  document_discount?: Discount | null;
  terms?: string | null;
  notes?: string | null;
  items?: LineDraft[];
}

export interface InvoiceListQuery {
  q?: string;
  status?: "draft" | "issued" | "partially_paid" | "paid" | "void" | "overdue" | "open";
  company_id?: string;
  owner_member_id?: string;
  sales_order_id?: string;
  quotation_id?: string;
  issued_from?: string;
  issued_to?: string;
  limit: number;
  cursor?: string;
}

export interface EmailInput {
  to: string[];
  cc?: string[];
  subject?: string;
  message?: string | null;
}

/** CGST Rule 46(e) [Verify]: unregistered recipient, value ≥ ₹50,000 needs name, address and state. */
const UNREGISTERED_ADDRESS_THRESHOLD = new Decimal(50_000);

/** An amount with its currency code for emails, e.g. "AED 1,050.00" is written "AED 1050.00". */
export function formatAmountWithCode(value: string, currency: string) {
  return `${currency} ${amountIn(value, currency)}`;
}

/** Header fields of a stored invoice, for rebuilding it. */
function storedHeader(inv: Record<string, unknown>): InvoiceInput & { company_id: string } {
  return {
    company_id: inv.company_id as string,
    contact_id: inv.contact_id as string | null,
    deal_id: inv.deal_id as string | null,
    customer_po_number: inv.customer_po_number as string | null,
    prices_include_tax: inv.prices_include_tax as boolean,
    reverse_charge: inv.reverse_charge as boolean,
    ...mergeTaxHeader(inv, {}, false),
    document_discount: inv.document_discount_type
      ? ({ type: inv.document_discount_type, value: inv.document_discount_value } as Discount)
      : null,
    terms: inv.terms as string | null,
    notes: inv.notes as string | null,
  };
}

export class InvoiceService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly webPublicUrl: string,
  ) {}

  // ------------------------------------------------------------------ reading
  async list(ctx: RequestContext, query: InvoiceListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
      const today = await orgToday(tx, this.clock.now());
      const params: unknown[] = [today];
      const where = [ownerFilter(owners, "i.owner_member_id", params)];
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(`(i.number ILIKE $${params.length} OR co.name ILIKE $${params.length})`);
      }
      if (query.status === "overdue")
        where.push("i.status IN ('issued','partially_paid') AND i.due_date < $1::date AND i.balance_due > 0");
      else if (query.status === "open") where.push("i.status IN ('issued','partially_paid')");
      else if (query.status) {
        params.push(query.status);
        where.push(`i.status = $${params.length}`);
      }
      for (const col of ["company_id", "owner_member_id", "sales_order_id", "quotation_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`i.${col} = $${params.length}`);
        }
      }
      if (query.issued_from) {
        params.push(query.issued_from);
        where.push(`i.issue_date >= $${params.length}::date`);
      }
      if (query.issued_to) {
        params.push(query.issued_to);
        where.push(`i.issue_date <= $${params.length}::date`);
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "i", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${INVOICE_COLUMNS} FROM ${INVOICE_FROM} WHERE ${where.join(" AND ")}
          ORDER BY i.created_at DESC, i.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, query.limit);
    });
  }

  private async readable(tx: Tx, ctx: RequestContext, id: string, lock = false) {
    const grants = await loadGrants(tx, ctx.memberId);
    const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
    const today = await orgToday(tx, this.clock.now());
    const inv = await loadInvoice(tx, id, today, lock);
    assertReadable(owners, inv.owner_member_id, "Invoice");
    return { grants, inv, today };
  }

  private async writable(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    permission: "invoice:write" | "invoice:issue" | "invoice:void",
  ) {
    const r = await this.readable(tx, ctx, id, true);
    await assertWritable(tx, r.grants, ctx.memberId, permission, r.inv.owner_member_id);
    return r;
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { today, grants } = await this.readable(tx, ctx, id);
      return this.detail(tx, id, today, grants);
    });
  }

  private async detail(tx: Tx, id: string, today: string, grants?: Grants) {
    const inv = await loadInvoiceWithItems(tx, id, today);
    const canSeePayments = !grants || grants.has("payment:read");
    const { rows: payments } = canSeePayments
      ? await tx.query(
          `SELECT a.id, a.payment_id, p.number AS payment_number, p.payment_date, p.method, p.reference, a.amount::text,
                  a.allocated_on, a.reversed_at, a.reversed_on
             FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
            WHERE a.invoice_id = $1 ORDER BY a.created_at`,
          [id],
        )
      : { rows: [] };
    const { rows: credits } = await tx.query(
      `SELECT c.id, c.credit_note_id, cn.number AS credit_note_number, c.amount::text, c.applied_on
         FROM credit_applications c JOIN credit_notes cn ON cn.id = c.credit_note_id
        WHERE c.invoice_id = $1 ORDER BY c.created_at`,
      [id],
    );
    const { rows: creditNotes } = await tx.query(
      `SELECT id, number, status, issue_date, reason, grand_total::text, remaining::text
         FROM credit_notes WHERE invoice_id = $1 ORDER BY created_at`,
      [id],
    );
    const { rows: reminders } = await tx.query(
      `SELECT r.id, r.kind, r.offset_days, r.sent_at, e.to_addresses, e.status AS email_status
         FROM invoice_reminders r LEFT JOIN email_messages e ON e.id = r.email_message_id
        WHERE r.invoice_id = $1 ORDER BY r.sent_at`,
      [id],
    );
    const { rows: replacements } = await tx.query(
      "SELECT id, number, status FROM invoices WHERE replaces_invoice_id = $1",
      [id],
    );
    return {
      ...inv,
      payments,
      credit_applications: credits,
      credit_notes: creditNotes,
      reminders,
      replaced_by: replacements,
      payments_visible: canSeePayments,
    };
  }

  async history(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.readable(tx, ctx, id);
      return docEvents(tx, id);
    });
  }

  /** Everything the PDF shows, from the stored snapshot. */
  async pdfData(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { today } = await this.readable(tx, ctx, id);
      return {
        invoice: await loadInvoiceWithItems(tx, id, today),
        settings: await loadBillingSettings(tx, ctx.orgId),
      };
    });
  }

  // ------------------------------------------------------------------ building
  private resolveDue(
    settings: BillingSettings,
    issueDate: string,
    input: { payment_terms_days?: number; due_date?: string },
    fallbackTerms?: number,
  ) {
    let terms = input.payment_terms_days ?? fallbackTerms ?? settings.payment_terms_days;
    if (input.due_date) {
      if (input.due_date < issueDate)
        throw validation("Due date is before the issue date", [
          {
            field: "due_date",
            code: "before_issue_date",
            message: "Choose a date on or after the issue date",
          },
        ]);
      terms = Math.round(
        (Date.parse(`${input.due_date}T00:00:00Z`) - Date.parse(`${issueDate}T00:00:00Z`)) / 86_400_000,
      );
      if (terms > 365)
        throw validation("Payment terms longer than a year", [
          {
            field: "due_date",
            code: "too_far",
            message: "Choose a due date within a year of the issue date",
          },
        ]);
    }
    return { terms, due: addDays(issueDate, terms) };
  }

  private build(
    tx: Tx,
    input: InvoiceInput & { company_id: string },
    issueDate: string,
    roundOff: boolean,
    items: LineDraft[],
  ) {
    return buildDocument(
      tx,
      {
        company_id: input.company_id,
        contact_id: input.contact_id,
        issue_date: issueDate,
        prices_include_tax: input.prices_include_tax ?? false,
        ...mergeTaxHeader({}, input, false),
        document_discount: input.document_discount,
        round_off: roundOff,
      },
      items,
      { taxDocument: true },
    );
  }

  private async assertCustomerVisible(tx: Tx, grants: Grants, ctx: RequestContext, companyId: string) {
    const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
    const { rows } = await tx.query("SELECT owner_member_id FROM companies WHERE id = $1", [companyId]);
    if (!rows[0] || !(owners === null || owners.includes(rows[0].owner_member_id)))
      throw validation("Customer not found", [
        { field: "company_id", code: "not_found", message: "Choose a customer" },
      ]);
  }

  /** Live totals for the builder; same builder and engine as saving. Nothing is stored. */
  async preview(ctx: RequestContext, input: InvoiceInput & { company_id: string; items: LineDraft[] }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:write");
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const issueDate = input.issue_date ?? (await orgToday(tx, this.clock.now()));
      const { terms, due } = this.resolveDue(settings, issueDate, input);
      const built = await this.build(tx, input, issueDate, settings.round_off_to_whole, input.items);
      return {
        issue_date: issueDate,
        due_date: due,
        payment_terms_days: terms,
        currency: built.currency,
        exchange_rate: built.exchange_rate,
        tax_regime: built.tax_regime,
        tax_treatment: built.tax_treatment,
        place_of_supply_region: built.place_of_supply_region,
        place_of_supply_country: built.place_of_supply_country,
        sales_tax_rate_id: built.sales_tax_rate_id,
        tax_notes: built.tax_notes,
        supplier_registered: built.supplier.registered,
        lines: built.lines.map((l, i) => ({ ...l, ...built.totals.lines[i]! })),
        totals: built.totals,
      };
    });
  }

  private async insertDraft(
    tx: Tx,
    ctx: RequestContext,
    input: InvoiceInput & { company_id: string },
    built: BuiltDocument,
    meta: {
      ownerId: string;
      issueDate: string;
      terms: number;
      due: string;
      roundOff: boolean;
      quotation_id?: string | null;
      quotation_version_id?: string | null;
      sales_order_id?: string | null;
      replaces_invoice_id?: string | null;
      source: string;
    },
  ) {
    const id = newId();
    const t = totalsColumns(built);
    try {
      await tx.query(
        `INSERT INTO invoices (id, organization_id, status, company_id, contact_id, deal_id, quotation_id, quotation_version_id,
           sales_order_id, replaces_invoice_id, owner_member_id, issue_date, due_date, payment_terms_days, customer_po_number,
           currency, exchange_rate, tax_regime, tax_treatment, place_of_supply_region, place_of_supply_country,
           sales_tax_rate_id, prices_include_tax, reverse_charge, supplier, customer,
           document_discount_type, document_discount_value, round_off_enabled, subtotal, discount_total, taxable_total,
           tax_totals, tax_total, round_off, grand_total, balance_due, terms, notes, created_by, updated_by)
         VALUES ($1,$2,'draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,
                 $26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$35,$36,$37,$38,$38)`,
        [
          id,
          ctx.orgId,
          input.company_id,
          input.contact_id ?? null,
          input.deal_id ?? null,
          meta.quotation_id ?? null,
          meta.quotation_version_id ?? null,
          meta.sales_order_id ?? null,
          meta.replaces_invoice_id ?? null,
          meta.ownerId,
          meta.issueDate,
          meta.due,
          meta.terms,
          input.customer_po_number ?? null,
          t.currency,
          t.exchange_rate,
          t.tax_regime,
          t.tax_treatment,
          t.place_of_supply_region,
          t.place_of_supply_country,
          t.sales_tax_rate_id,
          input.prices_include_tax ?? false,
          reverseCharge(input, built),
          t.supplier,
          t.customer,
          input.document_discount?.type ?? null,
          input.document_discount?.value ?? null,
          meta.roundOff,
          t.subtotal,
          t.discount_total,
          t.taxable_total,
          t.tax_totals,
          t.tax_total,
          t.round_off,
          t.grand_total,
          input.terms ?? null,
          input.notes ?? null,
          actorUserId(ctx),
        ],
      );
    } catch (err) {
      if (
        isUniqueViolation(err, "invoices_one_per_order") ||
        isUniqueViolation(err, "invoices_one_per_quotation")
      )
        throw conflict("An invoice already exists for this document. Void it first to raise a replacement.");
      throw err;
    }
    await insertItems(tx, ctx.orgId, { invoice_id: id }, built.lines, built.totals.lines);
    await recordDocEvent(tx, ctx.orgId, {
      documentType: "invoice",
      documentId: id,
      event: "created",
      actorType: ctx.actorType ?? "user",
      actorId: actorUserId(ctx),
      note: meta.source,
      at: this.clock.now(),
    });
    await writeAudit(tx, ctx, {
      action: "invoice.created",
      entityType: "invoice",
      entityId: id,
      changes: {
        company_id: input.company_id,
        source: meta.source,
        sales_order_id: meta.sales_order_id ?? null,
        quotation_id: meta.quotation_id ?? null,
        grand_total: built.totals.grandTotal,
      },
    });
    return id;
  }

  /** A one-off invoice entered directly. */
  async create(ctx: RequestContext, raw: InvoiceInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:write");
      const input = { ...raw };
      if (input.deal_id) {
        const deal = await loadDeal(tx, input.deal_id).catch(() => null);
        const dealOwners = await ownersFor(tx, grants, ctx.memberId, "deal:read").catch((): string[] => []);
        if (!deal || !(dealOwners === null || dealOwners.includes(deal.owner_member_id)))
          throw validation("Deal not found", [
            { field: "deal_id", code: "not_found", message: "Choose a deal" },
          ]);
        if (input.company_id && input.company_id !== deal.company_id)
          throw validation("The deal belongs to another customer", [
            { field: "deal_id", code: "company_mismatch", message: "Choose a deal of this customer" },
          ]);
        input.company_id = deal.company_id;
      }
      if (!input.company_id)
        throw validation("Choose a customer", [
          { field: "company_id", code: "required", message: "Choose a customer" },
        ]);
      await this.assertCustomerVisible(tx, grants, ctx, input.company_id);
      const ownerId = input.owner_member_id ?? ctx.memberId;
      await assertAssignableOwner(tx, grants, ctx.memberId, "invoice:write", ownerId);
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const issueDate = input.issue_date ?? (await orgToday(tx, this.clock.now()));
      const { terms, due } = this.resolveDue(settings, issueDate, input);
      const built = await this.build(
        tx,
        input as InvoiceInput & { company_id: string },
        issueDate,
        settings.round_off_to_whole,
        input.items ?? [],
      );
      const id = await this.insertDraft(
        tx,
        ctx,
        {
          ...(input as InvoiceInput & { company_id: string }),
          terms: input.terms !== undefined ? input.terms : settings.default_terms,
          notes: input.notes !== undefined ? input.notes : settings.default_notes,
        },
        built,
        { ownerId, issueDate, terms, due, roundOff: settings.round_off_to_whole, source: "Entered manually" },
      );
      return this.detail(tx, id, await orgToday(tx, this.clock.now()));
    });
  }

  /**
   * Scenario 3: sales order -> invoice. Lines, prices, discounts, place of supply and supply type
   * come from the order; tax rates are those in force on the invoice date (normally unchanged).
   */
  async fromSalesOrder(ctx: RequestContext, orderId: string, input: { issue_date?: string } = {}) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:write");
      const orderOwners = await ownersFor(tx, grants, ctx.memberId, "sales_order:read");
      await tx.query("SELECT 1 FROM sales_orders WHERE id = $1 FOR UPDATE", [orderId]);
      const { rows } = await tx.query(
        `SELECT so.*, so.document_discount_value::text AS ddv FROM sales_orders so WHERE so.id = $1`,
        [orderId],
      );
      const so = rows[0];
      if (!so || !(orderOwners === null || orderOwners.includes(so.owner_member_id)))
        throw notFound("Sales order");
      await assertWritable(tx, grants, ctx.memberId, "invoice:write", so.owner_member_id);
      if (so.status === "cancelled") throw invalidTransition("A cancelled sales order cannot be invoiced");
      const items = itemsToDrafts(await loadItems(tx, { sales_order_id: orderId }));
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const issueDate = input.issue_date ?? (await orgToday(tx, this.clock.now()));
      const { terms, due } = this.resolveDue(settings, issueDate, {});
      const header: InvoiceInput & { company_id: string } = {
        company_id: so.company_id,
        contact_id: so.contact_id,
        deal_id: so.deal_id,
        customer_po_number: so.customer_po_number,
        prices_include_tax: so.prices_include_tax,
        ...mergeTaxHeader(so, {}, false),
        document_discount: so.document_discount_type
          ? { type: so.document_discount_type, value: so.ddv }
          : null,
        terms: so.terms ?? settings.default_terms,
        notes: settings.default_notes,
      };
      const built = await this.build(tx, header, issueDate, so.round_off_enabled, items);
      const id = await this.insertDraft(tx, ctx, header, built, {
        ownerId: so.owner_member_id,
        issueDate,
        terms,
        due,
        roundOff: so.round_off_enabled,
        sales_order_id: so.id,
        quotation_id: so.quotation_id,
        quotation_version_id: so.quotation_version_id,
        source: `From sales order ${so.number}`,
      });
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "sales_order",
        documentId: so.id,
        event: "invoiced",
        actorType: ctx.actorType ?? "user",
        actorId: actorUserId(ctx),
        note: "Draft invoice created",
        at: this.clock.now(),
      });
      return this.detail(tx, id, await orgToday(tx, this.clock.now()));
    });
  }

  /** Accepted quotation -> invoice, for organizations that skip sales orders. */
  async fromQuotation(ctx: RequestContext, quotationId: string, input: { issue_date?: string } = {}) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:write");
      const quoteOwners = await ownersFor(tx, grants, ctx.memberId, "quotation:read");
      const today = await orgToday(tx, this.clock.now());
      const q = await loadQuotation(tx, quotationId, today, true);
      assertReadable(quoteOwners, q.owner_member_id, "Quotation");
      await assertWritable(tx, grants, ctx.memberId, "invoice:write", q.owner_member_id);
      if (q.status !== "accepted") throw invalidTransition("Only an accepted quotation can be invoiced");
      if (q.sales_order_id)
        throw invalidTransition("This quotation has a sales order. Invoice the sales order instead.");
      const v = await loadVersion(tx, quotationId);
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const issueDate = input.issue_date ?? today;
      const { terms, due } = this.resolveDue(settings, issueDate, {});
      const header: InvoiceInput & { company_id: string } = {
        company_id: q.company_id,
        contact_id: q.contact_id,
        deal_id: q.deal_id,
        prices_include_tax: v.prices_include_tax,
        ...mergeTaxHeader(v, {}, false),
        document_discount: v.document_discount_type
          ? { type: v.document_discount_type, value: v.document_discount_value }
          : null,
        terms: v.terms ?? settings.default_terms,
        notes: settings.default_notes,
      };
      const built = await this.build(tx, header, issueDate, v.round_off_enabled, itemsToDrafts(v.items));
      const id = await this.insertDraft(tx, ctx, header, built, {
        ownerId: q.owner_member_id,
        issueDate,
        terms,
        due,
        roundOff: v.round_off_enabled,
        quotation_id: q.id,
        quotation_version_id: v.id,
        source: `From quotation ${q.number} (version ${v.version})`,
      });
      return this.detail(tx, id, today);
    });
  }

  /** Edit a draft. Everything is recalculated; issued invoices cannot be edited (DB-enforced too). */
  async update(ctx: RequestContext, id: string, patch: InvoiceInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { inv, grants } = await this.writable(tx, ctx, id, "invoice:write");
      if (inv.status !== "draft")
        throw invalidTransition(
          "An issued invoice cannot be edited. Use a credit note, or void and replace it.",
        );
      if (patch.owner_member_id && patch.owner_member_id !== inv.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "invoice:write", patch.owner_member_id);
      if (patch.company_id && patch.company_id !== inv.company_id) {
        if (inv.sales_order_id || inv.quotation_id || inv.deal_id)
          throw validation("The customer is fixed by the linked document", [
            {
              field: "company_id",
              code: "company_mismatch",
              message: "Customer is fixed by the source document",
            },
          ]);
        await this.assertCustomerVisible(tx, grants, ctx, patch.company_id);
      }
      const today = await orgToday(tx, this.clock.now());
      const current = await loadInvoiceWithItems(tx, id, today);
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const customerChanged = !!patch.company_id && patch.company_id !== inv.company_id;
      const merged: InvoiceInput & { company_id: string } = {
        company_id: patch.company_id ?? inv.company_id,
        contact_id: patch.contact_id !== undefined ? patch.contact_id : inv.contact_id,
        customer_po_number:
          patch.customer_po_number !== undefined ? patch.customer_po_number : inv.customer_po_number,
        prices_include_tax: patch.prices_include_tax ?? inv.prices_include_tax,
        ...mergeTaxHeader(inv, patch, customerChanged),
        reverse_charge: patch.reverse_charge ?? inv.reverse_charge,
        document_discount:
          patch.document_discount !== undefined
            ? patch.document_discount
            : inv.document_discount_type
              ? { type: inv.document_discount_type, value: inv.document_discount_value }
              : null,
        terms: patch.terms !== undefined ? patch.terms : inv.terms,
        notes: patch.notes !== undefined ? patch.notes : inv.notes,
      };
      const issueDate = patch.issue_date ?? inv.issue_date;
      const { terms, due } = this.resolveDue(
        settings,
        issueDate,
        { payment_terms_days: patch.payment_terms_days, due_date: patch.due_date },
        inv.payment_terms_days,
      );
      const items = patch.items ?? itemsToDrafts(current.items);
      const built = await this.build(tx, merged, issueDate, inv.round_off_enabled, items);
      await this.rewriteDraft(tx, ctx, id, merged, built, { issueDate, terms, due });
      await tx.query("UPDATE invoices SET owner_member_id = $2 WHERE id = $1", [
        id,
        patch.owner_member_id ?? inv.owner_member_id,
      ]);
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "invoice",
        documentId: id,
        event: "updated",
        actorType: ctx.actorType ?? "user",
        actorId: actorUserId(ctx),
        at: this.clock.now(),
      });
      await writeAudit(tx, ctx, {
        action: "invoice.updated",
        entityType: "invoice",
        entityId: id,
        changes: {
          grand_total: { from: inv.grand_total, to: built.totals.grandTotal },
          fields: Object.keys(patch),
        },
      });
      return this.detail(tx, id, today);
    });
  }

  private async rewriteDraft(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    merged: InvoiceInput & { company_id: string },
    built: BuiltDocument,
    dates: { issueDate: string; terms: number; due: string },
  ) {
    const t = totalsColumns(built);
    await tx.query("DELETE FROM document_items WHERE invoice_id = $1", [id]);
    await tx.query(
      `UPDATE invoices SET company_id = $2, contact_id = $3, issue_date = $4, due_date = $5, payment_terms_days = $6,
         customer_po_number = $7, prices_include_tax = $8, currency = $9, exchange_rate = $10, tax_regime = $11,
         tax_treatment = $12, place_of_supply_region = $13, place_of_supply_country = $14, sales_tax_rate_id = $15,
         reverse_charge = $16, supplier = $17, customer = $18, document_discount_type = $19, document_discount_value = $20,
         subtotal = $21, discount_total = $22, taxable_total = $23, tax_totals = $24, tax_total = $25, round_off = $26,
         grand_total = $27, balance_due = $27, terms = $28, notes = $29, updated_by = $30
       WHERE id = $1 AND status = 'draft'`,
      [
        id,
        merged.company_id,
        merged.contact_id ?? null,
        dates.issueDate,
        dates.due,
        dates.terms,
        merged.customer_po_number ?? null,
        merged.prices_include_tax ?? false,
        t.currency,
        t.exchange_rate,
        t.tax_regime,
        t.tax_treatment,
        t.place_of_supply_region,
        t.place_of_supply_country,
        t.sales_tax_rate_id,
        reverseCharge(merged, built),
        t.supplier,
        t.customer,
        merged.document_discount?.type ?? null,
        merged.document_discount?.value ?? null,
        t.subtotal,
        t.discount_total,
        t.taxable_total,
        t.tax_totals,
        t.tax_total,
        t.round_off,
        t.grand_total,
        merged.terms ?? null,
        merged.notes ?? null,
        actorUserId(ctx),
      ],
    );
    await insertItems(tx, ctx.orgId, { invoice_id: id }, built.lines, built.totals.lines);
  }

  async remove(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { inv } = await this.writable(tx, ctx, id, "invoice:write");
      if (inv.status !== "draft")
        throw invalidTransition("Only a draft invoice can be deleted. Void it instead.");
      await tx.query("DELETE FROM invoices WHERE id = $1", [id]);
      await writeAudit(tx, ctx, {
        action: "invoice.draft_deleted",
        entityType: "invoice",
        entityId: id,
        changes: { company_id: inv.company_id, grand_total: inv.grand_total },
      });
    });
  }

  /**
   * Finalise the draft: allocate the next number in the series, freeze the content and optionally
   * email it. When an issue date is given and differs from the draft's, the draft is recalculated
   * for that date first (tax rates are those in force on the issue date).
   */
  async issue(
    ctx: RequestContext,
    id: string,
    input: { issue_date?: string; email?: EmailInput | null } = {},
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { inv } = await this.writable(tx, ctx, id, "invoice:issue");
      return this.issueInTx(tx, ctx, id, inv, input);
    });
  }

  /**
   * Recurring billing (modules/subscription): a draft from a header and lines, inside the caller's
   * transaction. The caller has already authorised the subscription; nothing here checks grants.
   */
  async createDraftInTx(
    tx: Tx,
    ctx: RequestContext,
    input: InvoiceInput & { company_id: string; owner_member_id: string; items: LineDraft[] },
    source: string,
  ): Promise<string> {
    const settings = await loadBillingSettings(tx, ctx.orgId);
    const issueDate = input.issue_date ?? (await orgToday(tx, this.clock.now()));
    const { terms, due } = this.resolveDue(settings, issueDate, input);
    const built = await this.build(tx, input, issueDate, settings.round_off_to_whole, input.items);
    return this.insertDraft(
      tx,
      ctx,
      {
        ...input,
        terms: input.terms !== undefined ? input.terms : settings.default_terms,
        notes: input.notes !== undefined ? input.notes : settings.default_notes,
      },
      built,
      {
        ownerId: input.owner_member_id,
        issueDate,
        terms,
        due,
        roundOff: settings.round_off_to_whole,
        source,
      },
    );
  }

  /**
   * Recurring billing: build (but do not store) an invoice for these lines, to validate them and
   * show the amount per period. Throws the same validation errors as creating the invoice would.
   */
  async previewInTx(
    tx: Tx,
    ctx: RequestContext,
    input: InvoiceInput & { company_id: string; items: LineDraft[] },
  ) {
    const settings = await loadBillingSettings(tx, ctx.orgId);
    const issueDate = input.issue_date ?? (await orgToday(tx, this.clock.now()));
    const built = await this.build(tx, input, issueDate, settings.round_off_to_whole, input.items);
    return { currency: built.currency, totals: built.totals };
  }

  /** Issue a draft inside the caller's transaction (after the caller's own permission check). */
  async issueDraftInTx(tx: Tx, ctx: RequestContext, id: string, input: { email?: EmailInput | null } = {}) {
    const today = await orgToday(tx, this.clock.now());
    const inv = await loadInvoice(tx, id, today, true);
    return this.issueInTx(tx, ctx, id, inv, input);
  }

  private async issueInTx(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    inv: Awaited<ReturnType<typeof loadInvoice>>,
    input: { issue_date?: string; email?: EmailInput | null },
  ) {
    if (inv.status !== "draft") throw invalidTransition(`A ${inv.status} invoice cannot be issued again`);
    const today = await orgToday(tx, this.clock.now());
    const settings = await loadBillingSettings(tx, ctx.orgId);
    const issueDate = input.issue_date ?? inv.issue_date;
    if (issueDate > today)
      throw validation("An invoice cannot be issued with a future date", [
        { field: "issue_date", code: "in_future", message: "Use today's date or an earlier one" },
      ]);
    if (issueDate !== inv.issue_date) {
      const current = await loadInvoiceWithItems(tx, id, today);
      const merged = storedHeader(inv);
      const built = await this.build(
        tx,
        merged,
        issueDate,
        inv.round_off_enabled,
        itemsToDrafts(current.items),
      );
      const { terms, due } = this.resolveDue(settings, issueDate, {}, inv.payment_terms_days);
      await this.rewriteDraft(tx, ctx, id, merged, built, { issueDate, terms, due });
    }
    const fresh = await loadInvoice(tx, id, today);
    const customer = fresh.customer as { tax_id: string | null; address: unknown; country: string };
    if (
      fresh.tax_regime === "in_gst" &&
      !customer.tax_id &&
      !customer.address &&
      new Decimal(fresh.grand_total).greaterThanOrEqualTo(UNREGISTERED_ADDRESS_THRESHOLD)
    )
      throw validation("Add the customer's billing address", [
        {
          field: "company_id",
          code: "address_required",
          message: "Invoices of ₹50,000 or more to unregistered customers must show their address and state",
        },
      ]);

    const fy = financialYearOf(issueDate, settings.fy_start_month);
    const number = await nextDocumentNumber(
      tx,
      ctx.orgId,
      "invoice",
      settings.invoice_prefix,
      issueDate,
      settings.fy_start_month,
      numbering(settings),
      { startAt: settings.invoice_start_number, continuous: settings.number_reset === "never" },
    );
    // Numbers follow dates: an invoice cannot be dated before the latest one already issued in
    // the same series. The series row lock taken above serialises this check.
    const { rows: latest } = await tx.query<{ d: string | null }>(
      `SELECT max(issue_date)::text AS d FROM invoices
          WHERE status <> 'draft' AND ($1::text IS NULL OR financial_year = $1) AND number LIKE $2`,
      [settings.number_reset === "never" ? null : fy, `${settings.invoice_prefix}%`],
    );
    if (latest[0]?.d && issueDate < latest[0].d)
      throw validation("The issue date is before the latest issued invoice", [
        {
          field: "issue_date",
          code: "before_latest_invoice",
          message: `Invoice numbers follow dates. Use ${latest[0].d} or later.`,
        },
      ]);
    const now = this.clock.now();
    try {
      await tx.query(
        `UPDATE invoices SET status = 'issued', number = $2, financial_year = $3, issued_at = $4, issued_by = $5,
                  updated_by = $5, late_fee = $6 WHERE id = $1`,
        [id, number, fy, now, actorUserId(ctx), lateFeeSnapshot(settings)],
      );
    } catch (err) {
      if (isUniqueViolation(err, "invoices_number_uniq"))
        throw conflict(
          `Invoice number ${number} is already used. Check the starting number in billing settings.`,
        );
      throw err;
    }
    await recordDocEvent(tx, ctx.orgId, {
      documentType: "invoice",
      documentId: id,
      event: "issued",
      actorType: ctx.actorType ?? "user",
      actorId: actorUserId(ctx),
      note: `Issued as ${number}`,
      at: now,
    });
    await writeAudit(tx, ctx, {
      action: "invoice.issued",
      entityType: "invoice",
      entityId: id,
      changes: { number, issue_date: issueDate, grand_total: fresh.grand_total },
    });
    await enqueueEvent(tx, ctx, {
      type: "invoice.issued",
      subjectType: "invoice",
      subjectId: id,
      data: {
        invoice_id: id,
        number,
        company_id: inv.company_id,
        grand_total: fresh.grand_total,
        currency: fresh.currency,
        due_date: fresh.due_date,
      },
    });
    let sent: { share_url: string; email_id: string | null } | null = null;
    if (input.email?.to.length) sent = await this.sendIn(tx, ctx, id, input.email);
    return { invoice: await this.detail(tx, id, today), ...(sent ?? {}) };
  }

  /** Email the invoice with its own customer link. */
  async send(ctx: RequestContext, id: string, email: EmailInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.writable(tx, ctx, id, "invoice:issue");
      const result = await this.sendIn(tx, ctx, id, email);
      return { ...result, invoice: await this.detail(tx, id, await orgToday(tx, this.clock.now())) };
    });
  }

  private async sendIn(tx: Tx, ctx: RequestContext, id: string, email: EmailInput) {
    const today = await orgToday(tx, this.clock.now());
    const inv = await loadInvoice(tx, id, today);
    if (inv.status === "draft") throw invalidTransition("Issue the invoice before sending it");
    if (inv.status === "void") throw invalidTransition("A void invoice cannot be sent");
    const now = this.clock.now();
    const link = await createInvoiceShareLink(tx, ctx.orgId, id, actorUserId(ctx), now);
    const url = publicInvoiceUrl(this.webPublicUrl, link.token);
    const org = await orgDisplayName(tx);
    const body = [
      `Dear ${inv.company_name},`,
      "",
      email.message?.trim() || `Please find invoice ${inv.number} from ${org}.`,
      "",
      `Invoice: ${inv.number}`,
      `Date: ${inv.issue_date}`,
      `Amount: ${formatAmountWithCode(inv.grand_total, inv.currency)}`,
      `Balance due: ${formatAmountWithCode(inv.balance_due, inv.currency)} by ${inv.due_date}`,
      "",
      `View and download the invoice: ${url}`,
      "",
      "Regards,",
      org,
    ].join("\n");
    const emailId = await queueEmail(tx, ctx.orgId, {
      to: email.to,
      cc: email.cc,
      subject: email.subject?.trim() || `Invoice ${inv.number} from ${org}`,
      body,
      relatedType: "invoice",
      relatedId: id,
      userId: actorUserId(ctx),
    });
    await recordDocEvent(tx, ctx.orgId, {
      documentType: "invoice",
      documentId: id,
      event: "sent",
      actorType: ctx.actorType ?? "user",
      actorId: actorUserId(ctx),
      note: `Email queued to ${email.to.join(", ")}`,
      at: now,
    });
    await writeAudit(tx, ctx, {
      action: "invoice.sent",
      entityType: "invoice",
      entityId: id,
      changes: { email_to: email.to, email_id: emailId },
    });
    return { share_url: url, email_id: emailId };
  }

  /** A new customer link; with revoke_existing, every earlier link stops working. */
  async shareLink(ctx: RequestContext, id: string, input: { revoke_existing?: boolean }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { inv } = await this.writable(tx, ctx, id, "invoice:issue");
      if (inv.status === "draft") throw invalidTransition("Issue the invoice first");
      const now = this.clock.now();
      if (input.revoke_existing)
        await tx.query(
          "UPDATE invoice_share_links SET revoked_at = $2 WHERE invoice_id = $1 AND revoked_at IS NULL",
          [id, now],
        );
      const link = await createInvoiceShareLink(tx, ctx.orgId, id, actorUserId(ctx), now);
      await writeAudit(tx, ctx, {
        action: input.revoke_existing ? "invoice.share_links_rotated" : "invoice.share_link_created",
        entityType: "invoice",
        entityId: id,
      });
      return { share_url: publicInvoiceUrl(this.webPublicUrl, link.token), expires_at: link.expires_at };
    });
  }

  /** Void: only while nothing is paid or credited (otherwise reverse the payment or issue a credit note). */
  async void(ctx: RequestContext, id: string, reason: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { inv } = await this.writable(tx, ctx, id, "invoice:void");
      if (inv.status === "draft") throw invalidTransition("Delete the draft instead of voiding it");
      if (inv.status === "void") throw invalidTransition("The invoice is already void");
      if (new Decimal(inv.amount_paid).greaterThan(0) || new Decimal(inv.credits_applied).greaterThan(0))
        throw invalidTransition(
          "This invoice has payments or credits. Reverse the payments, or issue a credit note instead of voiding.",
        );
      const { rows: notes } = await tx.query(
        "SELECT 1 FROM credit_notes WHERE invoice_id = $1 AND status = 'issued' LIMIT 1",
        [id],
      );
      if (notes[0])
        throw invalidTransition("Credit notes were issued against this invoice. It cannot be voided.");
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      await tx.query(
        `UPDATE invoices SET status = 'void', voided_at = $2, voided_on = $3, void_reason = $4, updated_by = $5 WHERE id = $1`,
        [id, now, today, reason, actorUserId(ctx)],
      );
      await tx.query(
        "UPDATE invoice_share_links SET revoked_at = $2 WHERE invoice_id = $1 AND revoked_at IS NULL",
        [id, now],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "invoice",
        documentId: id,
        event: "voided",
        actorType: ctx.actorType ?? "user",
        actorId: actorUserId(ctx),
        note: reason,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "invoice.voided",
        entityType: "invoice",
        entityId: id,
        reason,
        changes: { number: inv.number, grand_total: inv.grand_total },
      });
      await enqueueEvent(tx, ctx, {
        type: "invoice.voided",
        subjectType: "invoice",
        subjectId: id,
        data: { invoice_id: id, number: inv.number, reason },
      });
      return this.detail(tx, id, today);
    });
  }

  /** Copy into a new draft. Duplicating a void invoice makes the copy its replacement. */
  async duplicate(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:write");
      const { inv, today } = await this.readable(tx, ctx, id);
      const current = await loadInvoiceWithItems(tx, id, today);
      const settings = await loadBillingSettings(tx, ctx.orgId);
      const replaces = inv.status === "void";
      const header = storedHeader(inv);
      const built = await this.build(tx, header, today, inv.round_off_enabled, itemsToDrafts(current.items));
      const { terms, due } = this.resolveDue(settings, today, {}, inv.payment_terms_days);
      let ownerId = inv.owner_member_id;
      try {
        await assertAssignableOwner(tx, grants, ctx.memberId, "invoice:write", ownerId);
      } catch {
        ownerId = ctx.memberId;
      }
      const newIdValue = await this.insertDraft(tx, ctx, header, built, {
        ownerId,
        issueDate: today,
        terms,
        due,
        roundOff: inv.round_off_enabled,
        // A replacement keeps the link to the order or quotation the void invoice came from.
        sales_order_id: replaces ? inv.sales_order_id : null,
        quotation_id: replaces ? inv.quotation_id : null,
        quotation_version_id: replaces ? inv.quotation_version_id : null,
        replaces_invoice_id: replaces ? inv.id : null,
        source: replaces
          ? `Replacement for void invoice ${inv.number}`
          : `Copy of ${inv.number ?? "a draft"}`,
      });
      return this.detail(tx, newIdValue, today);
    });
  }

  /** Send a payment reminder now. */
  async remind(ctx: RequestContext, id: string, input: { to?: string[]; message?: string | null }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:issue");
      const { inv, today } = await this.readable(tx, ctx, id, true);
      await assertWritable(tx, grants, ctx.memberId, "invoice:issue", inv.owner_member_id);
      if (!["issued", "partially_paid"].includes(inv.status) || new Decimal(inv.balance_due).isZero())
        throw invalidTransition("Only an unpaid issued invoice can be reminded");
      const to = input.to?.length
        ? input.to
        : [await billingEmailFor(tx, inv)].filter((x): x is string => !!x);
      if (!to.length)
        throw validation("No email address for this customer", [
          { field: "to", code: "required", message: "Add a contact with an email address, or enter one" },
        ]);
      const result = await sendReminder(tx, {
        orgId: ctx.orgId,
        invoiceId: id,
        to,
        message: input.message ?? null,
        kind: "manual",
        offset: null,
        userId: actorUserId(ctx),
        now: this.clock.now(),
        today,
        webPublicUrl: this.webPublicUrl,
      });
      await writeAudit(tx, ctx, {
        action: "invoice.reminder_sent",
        entityType: "invoice",
        entityId: id,
        changes: { to, email_id: result.email_id },
      });
      return result;
    });
  }

  // ------------------------------------------------------------------ customer link (no sign-in)
  private resolveShare(token: string) {
    return findInvoiceShare(this.db, this.clock.now(), token);
  }

  /** The customer's view: the issued snapshot, payment status and payments received. */
  async publicView(token: string) {
    const { orgId, invoiceId } = await this.resolveShare(token);
    return withTenant(this.db, orgId, (tx) => this.customerView(tx, orgId, invoiceId, null));
  }

  /**
   * What a customer may see of an invoice (customer link and portal). With `companyId`, the
   * invoice must belong to that customer, otherwise it does not exist for the caller.
   */
  private async customerView(tx: Tx, orgId: string, invoiceId: string, companyId: string | null) {
    const today = await orgToday(tx, this.clock.now());
    const inv = await loadInvoiceWithItems(tx, invoiceId, today);
    if (inv.status === "draft" || inv.status === "void") throw notFound("Invoice");
    if (companyId && inv.company_id !== companyId) throw notFound("Invoice");
    const settings = await loadBillingSettings(tx, orgId);
    const { rows: payments } = await tx.query(
      `SELECT p.payment_date, p.method, a.amount::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
          WHERE a.invoice_id = $1 AND a.reversed_at IS NULL ORDER BY p.payment_date`,
      [invoiceId],
    );
    const { rows: credits } = await tx.query(
      `SELECT cn.number, c.applied_on, c.amount::text FROM credit_applications c JOIN credit_notes cn ON cn.id = c.credit_note_id
          WHERE c.invoice_id = $1 ORDER BY c.applied_on`,
      [invoiceId],
    );
    const { rows: org } = await tx.query("SELECT display_name FROM organizations WHERE id = $1", [orgId]);
    return {
      organization: org[0]!.display_name,
      number: inv.number,
      status: inv.effective_status,
      issue_date: inv.issue_date,
      due_date: inv.due_date,
      currency: inv.currency,
      prices_include_tax: inv.prices_include_tax,
      exchange_rate: inv.exchange_rate,
      tax_regime: inv.tax_regime,
      tax_treatment: inv.tax_treatment,
      place_of_supply_region: inv.place_of_supply_region,
      place_of_supply_country: inv.place_of_supply_country,
      reverse_charge: inv.reverse_charge,
      late_fee: inv.late_fee,
      supplier: inv.supplier,
      customer: inv.customer,
      items: inv.items.map(
        ({
          tax_category_id: _t,
          product_id: _p,
          id: _i,
          source_item_id: _s,
          ...it
        }: Record<string, unknown>) => it,
      ),
      subtotal: inv.subtotal,
      discount_total: inv.discount_total,
      taxable_total: inv.taxable_total,
      tax_totals: inv.tax_totals,
      tax_total: inv.tax_total,
      round_off: inv.round_off,
      grand_total: inv.grand_total,
      amount_paid: inv.amount_paid,
      credits_applied: inv.credits_applied,
      balance_due: inv.balance_due,
      terms: inv.terms,
      notes: inv.notes,
      payment_instructions: settings.payment_instructions,
      payments,
      credits,
    };
  }

  async publicPdfData(token: string) {
    const { orgId, invoiceId } = await this.resolveShare(token);
    return withTenant(this.db, orgId, (tx) => this.customerPdfData(tx, orgId, invoiceId, null));
  }

  private async customerPdfData(tx: Tx, orgId: string, invoiceId: string, companyId: string | null) {
    const today = await orgToday(tx, this.clock.now());
    const invoice = await loadInvoiceWithItems(tx, invoiceId, today);
    if (invoice.status === "draft" || invoice.status === "void") throw notFound("Invoice");
    if (companyId && invoice.company_id !== companyId) throw notFound("Invoice");
    return { invoice, settings: await loadBillingSettings(tx, orgId) };
  }

  // ------------------------------------------------------------------ customer portal
  // The portal module has already resolved the signed-in contact's organization and company; these
  // run in the caller's tenant transaction and only answer for that company's issued invoices.
  portalView(tx: Tx, orgId: string, companyId: string, invoiceId: string) {
    return this.customerView(tx, orgId, invoiceId, companyId);
  }

  portalPdfData(tx: Tx, orgId: string, companyId: string, invoiceId: string) {
    return this.customerPdfData(tx, orgId, invoiceId, companyId);
  }

  /** A fresh customer link for paying online from the portal (the pay page works on links). */
  async portalPayLink(tx: Tx, orgId: string, companyId: string, invoiceId: string) {
    const today = await orgToday(tx, this.clock.now());
    const inv = await loadInvoice(tx, invoiceId, today);
    if (inv.status === "draft" || inv.status === "void" || inv.company_id !== companyId)
      throw notFound("Invoice");
    if (!new Decimal(inv.balance_due).greaterThan(0))
      throw new AppError("invalid_state_transition", "This invoice has nothing left to pay");
    const link = await createInvoiceShareLink(tx, orgId, invoiceId, null, this.clock.now());
    return { url: publicInvoiceUrl(this.webPublicUrl, link.token), token: link.token };
  }
}

/** Queue a payment reminder with a fresh customer link and record it on the invoice. */
export async function sendReminder(
  tx: Tx,
  r: {
    orgId: string;
    invoiceId: string;
    to: string[];
    message: string | null;
    kind: "manual" | "scheduled";
    offset: number | null;
    userId: string | null;
    now: Date;
    today: string;
    webPublicUrl: string;
  },
) {
  const inv = await loadInvoice(tx, r.invoiceId, r.today);
  const org = await orgDisplayName(tx);
  const link = await createInvoiceShareLink(tx, r.orgId, r.invoiceId, r.userId, r.now);
  const url = publicInvoiceUrl(r.webPublicUrl, link.token);
  const days = Number(inv.days_overdue);
  const when = inv.is_overdue
    ? `was due on ${inv.due_date} (${days} day${days === 1 ? "" : "s"} overdue)`
    : `is due on ${inv.due_date}`;
  const body = [
    `Dear ${inv.company_name},`,
    "",
    r.message?.trim() || `This is a reminder that invoice ${inv.number} ${when}.`,
    "",
    `Invoice: ${inv.number} dated ${inv.issue_date}`,
    `Invoice amount: ${formatAmountWithCode(inv.grand_total, inv.currency)}`,
    `Balance due: ${formatAmountWithCode(inv.balance_due, inv.currency)}`,
    ...lateFeeLines(inv.late_fee, inv.currency),
    "",
    `View and download the invoice: ${url}`,
    "",
    "If you have already paid, please ignore this message or reply with the payment details.",
    "",
    "Regards,",
    org,
  ].join("\n");
  const emailId = await queueEmail(tx, r.orgId, {
    to: r.to,
    subject: `${inv.is_overdue ? "Overdue" : "Payment reminder"}: invoice ${inv.number} from ${org}`,
    body,
    relatedType: "invoice",
    relatedId: r.invoiceId,
    userId: r.userId,
  });
  try {
    await tx.query("SAVEPOINT reminder");
    await tx.query(
      `INSERT INTO invoice_reminders (id, organization_id, invoice_id, kind, offset_days, email_message_id, sent_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [newId(), r.orgId, r.invoiceId, r.kind, r.offset, emailId, r.now, r.userId],
    );
    await tx.query("RELEASE SAVEPOINT reminder");
  } catch (err) {
    await tx.query("ROLLBACK TO SAVEPOINT reminder");
    if (isUniqueViolation(err, "invoice_reminders_once"))
      throw new AppError("conflict", "This reminder was already sent");
    throw err;
  }
  await recordDocEvent(tx, r.orgId, {
    documentType: "invoice",
    documentId: r.invoiceId,
    event: "reminder_sent",
    actorType: r.kind === "manual" ? "user" : "system",
    actorId: r.userId,
    note: `${r.kind === "manual" ? "Reminder" : "Scheduled reminder"} queued to ${r.to.join(", ")}`,
    at: r.now,
  });
  return { email_id: emailId, share_url: url, to: r.to };
}

function reverseCharge(input: InvoiceInput, built: BuiltDocument): boolean {
  return (input.reverse_charge ?? false) || built.tax_treatment === "reverse_charge";
}

/** Late-payment terms in force when the invoice was issued (printed and quoted in reminders; never charged automatically). */
function lateFeeSnapshot(settings: BillingSettings): string | null {
  if (settings.late_fee_type === "none" || !settings.late_fee_value) return null;
  return JSON.stringify({
    type: settings.late_fee_type,
    value: settings.late_fee_value,
    period_days: settings.late_fee_period_days,
  });
}

export function lateFeeLines(
  fee: { type: "fixed" | "percent"; value: string; period_days: number | null } | null,
  currency: string,
): string[] {
  if (!fee) return [];
  return [
    fee.type === "fixed"
      ? `Late payment fee: ${formatAmountWithCode(fee.value, currency)}`
      : `Late payment interest: ${new Decimal(fee.value).toString()}% per ${fee.period_days} days`,
  ];
}
