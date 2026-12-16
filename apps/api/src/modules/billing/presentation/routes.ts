import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import { toCsv } from "../../crm/index.js";
import { CurrencyCode, ItemCode, NumberPattern, TaxHeaderFields } from "../../sales/index.js";
import type { CreditNoteService } from "../application/credit-note-service.js";
import type { InvoiceService } from "../application/invoice-service.js";
import type { PaymentService } from "../application/payment-service.js";
import {
  renderCreditNotePdf,
  renderInvoicePdf,
  renderStatementPdf,
  type StatementData,
  renderReceiptPdf,
} from "../application/pdf.js";
import type { ReceivablesService } from "../application/receivables-service.js";
import type { ReminderService } from "../application/reminder-service.js";
import type { BillingSettingsService } from "../application/settings-service.js";
import { loadGrants } from "../../organization/index.js";
import { withTenant, type Db } from "../../../shared/db.js";

export interface BillingRouteDeps {
  db: Db;
  invoices: InvoiceService;
  payments: PaymentService;
  creditNotes: CreditNoteService;
  receivables: ReceivablesService;
  reminders: ReminderService;
  settings: BillingSettingsService;
  publicRateLimit: number;
}

const Id = z.string().uuid();
const IdParams = z.object({ id: Id });
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v === "" ? null : v));
const Dec = z
  .string()
  .trim()
  .regex(/^\d{1,14}(\.\d{1,4})?$/, "Enter a number such as 1250.00");
// Up to 3 decimals (KWD, BHD, OMR); the service checks the currency's own precision.
const Money = z
  .string()
  .trim()
  .regex(/^\d{1,14}(\.\d{1,3})?$/, "Enter an amount such as 1250.00");
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const Discount = z.object({ type: z.enum(["percent", "amount"]), value: Dec }).strict();
const Email = z.string().trim().toLowerCase().email().max(254);
const Token = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/) });
const Method = z.enum(["bank_transfer", "upi", "cash", "cheque", "card", "direct_debit", "online", "other"]);
const Limit = z.coerce.number().int().min(1).max(100).default(25);

const LineFields = z
  .object({
    product_id: Id.nullish(),
    name: text(200).optional(),
    description: optText(2000),
    item_code: ItemCode,
    unit: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2,8}$/)
      .optional(),
    quantity: Dec,
    unit_price: Dec.optional(),
    discount: Discount.nullish(),
    tax_category_id: Id.optional(),
  })
  .strict();

const InvoiceFields = {
  company_id: Id.optional(),
  contact_id: Id.nullish(),
  deal_id: Id.nullish(),
  owner_member_id: Id.optional(),
  issue_date: DateOnly.optional(),
  payment_terms_days: z.number().int().min(0).max(365).optional(),
  due_date: DateOnly.optional(),
  customer_po_number: optText(60),
  prices_include_tax: z.boolean().optional(),
  ...TaxHeaderFields,
  reverse_charge: z.boolean().optional(),
  document_discount: Discount.nullish(),
  terms: optText(10000),
  notes: optText(5000),
  items: z.array(LineFields).min(1).max(200).optional(),
};

const EmailBody = z
  .object({
    to: z.array(Email).min(1).max(20),
    cc: z.array(Email).max(20).optional(),
    subject: z.string().trim().max(200).optional(),
    message: optText(5000),
  })
  .strict();

const Allocations = z.array(z.object({ invoice_id: Id, amount: Money }).strict()).max(100);

const RefundBody = z
  .object({
    amount: Money,
    refund_date: DateOnly.optional(),
    method: Method,
    reference: optText(100),
    reason: text(1000),
  })
  .strict();

function sendPdf(reply: FastifyReply, pdf: Buffer, filename: string, download: boolean) {
  return reply
    .header("content-type", "application/pdf")
    .header("content-disposition", `${download ? "attachment" : "inline"}; filename="${filename}"`)
    .header("cache-control", "private, no-store")
    .send(pdf);
}

function sendCsv(reply: FastifyReply, csv: string, filename: string) {
  return reply
    .header("content-type", "text/csv; charset=utf-8")
    .header("content-disposition", `attachment; filename="${filename}"`)
    .header("cache-control", "no-store")
    .send(csv);
}

const fileName = (number: string | null, fallback: string) =>
  `${(number ?? fallback).replace(/\//g, "-")}.pdf`;
const idemKey = (req: FastifyRequest) => {
  const v = req.headers["idempotency-key"];
  return typeof v === "string" ? v : undefined;
};

export const billingRoutes: FastifyPluginAsync<BillingRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ["billing"];
  const page = <T>(
    req: Parameters<typeof ok>[0],
    p: { items: T[]; has_more: boolean; next_cursor: string | null },
  ) => ok(req, p.items, { has_more: p.has_more, next_cursor: p.next_cursor });

  // ---------------------------------------------------------------- invoices
  r.get(
    "/invoices",
    {
      schema: {
        tags,
        querystring: z.object({
          q: z.string().trim().max(100).optional(),
          status: z.enum(["draft", "issued", "partially_paid", "paid", "void", "overdue", "open"]).optional(),
          company_id: Id.optional(),
          owner_member_id: Id.optional(),
          sales_order_id: Id.optional(),
          quotation_id: Id.optional(),
          issued_from: DateOnly.optional(),
          issued_to: DateOnly.optional(),
          limit: Limit,
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.invoices.list(requireTenant(req), req.query)),
  );
  r.post("/invoices", { schema: { tags, body: z.object(InvoiceFields).strict() } }, async (req, reply) => {
    reply.code(201);
    return ok(req, await deps.invoices.create(requireTenant(req), req.body));
  });
  r.post(
    "/invoices/preview",
    {
      schema: {
        tags,
        body: z
          .object({ ...InvoiceFields, company_id: Id, items: z.array(LineFields).min(1).max(200) })
          .omit({ deal_id: true, owner_member_id: true })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.invoices.preview(requireTenant(req), req.body)),
  );
  r.get("/invoices/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.invoices.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/invoices/:id",
    { schema: { tags, params: IdParams, body: z.object(InvoiceFields).omit({ deal_id: true }).strict() } },
    async (req) => ok(req, await deps.invoices.update(requireTenant(req), req.params.id, req.body)),
  );
  r.delete("/invoices/:id", { schema: { tags, params: IdParams } }, async (req, reply) => {
    await deps.invoices.remove(requireTenant(req), req.params.id);
    return reply.code(204).send();
  });
  r.get("/invoices/:id/history", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.invoices.history(requireTenant(req), req.params.id)),
  );
  r.get(
    "/invoices/:id/pdf",
    { schema: { tags, params: IdParams, querystring: z.object({ download: z.enum(["1"]).optional() }) } },
    async (req, reply) => {
      const data = await deps.invoices.pdfData(requireTenant(req), req.params.id);
      return sendPdf(
        reply,
        await renderInvoicePdf(data),
        fileName(data.invoice.number, "draft-invoice"),
        Boolean(req.query.download),
      );
    },
  );
  r.post(
    "/invoices/:id/issue",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ issue_date: DateOnly.optional(), email: EmailBody.nullish() }).strict(),
      },
    },
    async (req) => ok(req, await deps.invoices.issue(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/invoices/:id/send", { schema: { tags, params: IdParams, body: EmailBody } }, async (req) =>
    ok(req, await deps.invoices.send(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/invoices/:id/share-link",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ revoke_existing: z.boolean().optional() }).strict(),
      },
    },
    async (req) => ok(req, await deps.invoices.shareLink(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/invoices/:id/void",
    { schema: { tags, params: IdParams, body: z.object({ reason: text(1000) }).strict() } },
    async (req) => ok(req, await deps.invoices.void(requireTenant(req), req.params.id, req.body.reason)),
  );
  r.post("/invoices/:id/duplicate", { schema: { tags, params: IdParams } }, async (req, reply) => {
    reply.code(201);
    return ok(req, await deps.invoices.duplicate(requireTenant(req), req.params.id));
  });
  r.post(
    "/invoices/:id/remind",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ to: z.array(Email).max(20).optional(), message: optText(5000) }).strict(),
      },
    },
    async (req) => ok(req, await deps.invoices.remind(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/sales-orders/:id/invoice",
    { schema: { tags, params: IdParams, body: z.object({ issue_date: DateOnly.optional() }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.invoices.fromSalesOrder(requireTenant(req), req.params.id, req.body));
    },
  );
  r.post(
    "/quotations/:id/invoice",
    { schema: { tags, params: IdParams, body: z.object({ issue_date: DateOnly.optional() }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.invoices.fromQuotation(requireTenant(req), req.params.id, req.body));
    },
  );

  // ---------------------------------------------------------------- credit notes
  r.get("/invoices/:id/creditable", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.creditNotes.creditable(requireTenant(req), req.params.id)),
  );
  r.post(
    "/invoices/:id/credit-notes",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            issue_date: DateOnly.optional(),
            reason: z.enum(["correction", "discount", "return", "cancellation", "refund", "other"]),
            reason_note: optText(1000),
            lines: z
              .array(
                z
                  .object({ invoice_item_id: Id, amount: Money.optional(), quantity: Dec.optional() })
                  .strict(),
              )
              .max(200)
              .optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.creditNotes.create(requireTenant(req), req.params.id, req.body));
    },
  );
  r.get(
    "/credit-notes",
    {
      schema: {
        tags,
        querystring: z.object({
          q: z.string().trim().max(100).optional(),
          status: z.enum(["draft", "issued", "void"]).optional(),
          company_id: Id.optional(),
          invoice_id: Id.optional(),
          limit: Limit,
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.creditNotes.list(requireTenant(req), req.query)),
  );
  r.get("/credit-notes/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.creditNotes.get(requireTenant(req), req.params.id)),
  );
  r.delete("/credit-notes/:id", { schema: { tags, params: IdParams } }, async (req, reply) => {
    await deps.creditNotes.remove(requireTenant(req), req.params.id);
    return reply.code(204).send();
  });
  r.get(
    "/credit-notes/:id/pdf",
    { schema: { tags, params: IdParams, querystring: z.object({ download: z.enum(["1"]).optional() }) } },
    async (req, reply) => {
      const data = await deps.creditNotes.pdfData(requireTenant(req), req.params.id);
      return sendPdf(
        reply,
        await renderCreditNotePdf(data),
        fileName(data.creditNote.number, "draft-credit-note"),
        Boolean(req.query.download),
      );
    },
  );
  r.post(
    "/credit-notes/:id/issue",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ apply_to_invoice: z.boolean().optional() }).strict(),
      },
    },
    async (req) => ok(req, await deps.creditNotes.issue(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/credit-notes/:id/apply",
    { schema: { tags, params: IdParams, body: z.object({ allocations: Allocations.min(1) }).strict() } },
    async (req) =>
      ok(req, await deps.creditNotes.apply(requireTenant(req), req.params.id, req.body.allocations)),
  );
  r.post("/credit-notes/:id/refunds", { schema: { tags, params: IdParams, body: RefundBody } }, async (req) =>
    ok(req, await deps.creditNotes.refund(requireTenant(req), req.params.id, req.body, idemKey(req))),
  );
  r.post(
    "/credit-notes/:id/void",
    { schema: { tags, params: IdParams, body: z.object({ reason: text(1000) }).strict() } },
    async (req) => ok(req, await deps.creditNotes.void(requireTenant(req), req.params.id, req.body.reason)),
  );

  // ---------------------------------------------------------------- payments
  r.get(
    "/payments",
    {
      schema: {
        tags,
        querystring: z.object({
          q: z.string().trim().max(100).optional(),
          company_id: Id.optional(),
          method: Method.optional(),
          status: z.enum(["completed", "reversed"]).optional(),
          unallocated: z
            .enum(["true", "false"])
            .transform((v) => v === "true")
            .optional(),
          from: DateOnly.optional(),
          to: DateOnly.optional(),
          limit: Limit,
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.payments.list(requireTenant(req), req.query)),
  );
  r.post(
    "/payments",
    {
      schema: {
        tags,
        body: z
          .object({
            company_id: Id,
            payment_date: DateOnly.optional(),
            amount: Money,
            currency: CurrencyCode.optional(),
            method: Method,
            reference: optText(100),
            notes: optText(2000),
            allocations: Allocations.optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.payments.record(requireTenant(req), req.body, idemKey(req)));
    },
  );
  r.get("/payments/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.payments.get(requireTenant(req), req.params.id)),
  );
  r.get(
    "/payments/:id/receipt.pdf",
    { schema: { tags, params: IdParams, querystring: z.object({ download: z.enum(["1"]).optional() }) } },
    async (req, reply) => {
      const data = await deps.payments.receiptData(requireTenant(req), req.params.id);
      return sendPdf(
        reply,
        await renderReceiptPdf(data),
        fileName(data.receipt.number, "receipt"),
        Boolean(req.query.download),
      );
    },
  );
  r.post(
    "/payments/:id/allocations",
    { schema: { tags, params: IdParams, body: z.object({ allocations: Allocations.min(1) }).strict() } },
    async (req) =>
      ok(req, await deps.payments.allocate(requireTenant(req), req.params.id, req.body.allocations)),
  );
  r.post(
    "/payments/:id/reverse",
    { schema: { tags, params: IdParams, body: z.object({ reason: text(1000) }).strict() } },
    async (req) => ok(req, await deps.payments.reverse(requireTenant(req), req.params.id, req.body.reason)),
  );
  r.post("/payments/:id/refunds", { schema: { tags, params: IdParams, body: RefundBody } }, async (req) =>
    ok(req, await deps.payments.refund(requireTenant(req), req.params.id, req.body, idemKey(req))),
  );

  // ---------------------------------------------------------------- receivables
  r.get(
    "/receivables/ageing",
    {
      schema: {
        tags,
        querystring: z.object({
          as_of: DateOnly.optional(),
          company_id: Id.optional(),
          currency: CurrencyCode.optional(),
          format: z.enum(["json", "csv"]).default("json"),
        }),
      },
    },
    async (req, reply) => {
      const data = await deps.receivables.ageing(requireTenant(req), req.query);
      if (req.query.format === "csv")
        return sendCsv(
          reply,
          toCsv(
            [
              "company_name",
              "currency",
              "open_invoices",
              "current",
              "1_30",
              "31_60",
              "61_90",
              "90_plus",
              "outstanding",
              "unapplied_credits",
              "net_balance",
            ],
            data.customers,
          ),
          `receivables-ageing-${data.as_of}.csv`,
        );
      return ok(req, data);
    },
  );
  r.get(
    "/companies/:id/statement",
    {
      schema: {
        tags,
        params: IdParams,
        querystring: z.object({
          from: DateOnly.optional(),
          to: DateOnly.optional(),
          currency: CurrencyCode.optional(),
          format: z.enum(["json", "csv", "pdf"]).default("json"),
        }),
      },
    },
    async (req, reply) => {
      const ctx = requireTenant(req);
      const data = await deps.receivables.statement(ctx, req.params.id, req.query);
      const base = `statement-${data.customer.name.replace(/[^A-Za-z0-9]+/g, "-")}-${data.currency}-${data.from}-${data.to}`;
      if (req.query.format === "csv")
        return sendCsv(
          reply,
          toCsv(
            ["date", "reference", "description", "debit", "credit", "balance"],
            [
              { date: data.from, description: "Opening balance", balance: data.opening_balance },
              ...data.entries,
              {
                date: data.to,
                description: "Closing balance",
                debit: data.total_debits,
                credit: data.total_credits,
                balance: data.closing_balance,
              },
            ],
          ),
          `${base}.csv`,
        );
      if (req.query.format === "pdf") {
        const settings = await deps.settings.get(ctx);
        return sendPdf(
          reply,
          await renderStatementPdf(data as unknown as StatementData, settings),
          `${base}.pdf`,
          true,
        );
      }
      return ok(req, data);
    },
  );
  r.get("/companies/:id/billing-summary", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.receivables.customerSummary(requireTenant(req), req.params.id)),
  );
  // Runs the scheduled reminders for the caller's organization now (the worker runs it daily).
  r.post("/receivables/reminders/run", { schema: { tags } }, async (req) => {
    const ctx = requireTenant(req);
    await withTenant(deps.db, ctx.orgId, async (tx) =>
      (await loadGrants(tx, ctx.memberId)).require("billing_settings:manage"),
    );
    return ok(req, await deps.reminders.runScheduled(ctx.orgId));
  });

  // ---------------------------------------------------------------- settings
  r.get("/settings/billing", { schema: { tags } }, async (req) =>
    ok(req, await deps.settings.get(requireTenant(req))),
  );
  const Prefix = z.string().regex(/^[A-Z0-9]{1,5}$/, "1 to 5 capital letters or digits");
  r.patch(
    "/settings/billing",
    {
      bodyLimit: 512 * 1024,
      schema: {
        tags,
        body: z
          .object({
            invoice_prefix: Prefix.optional(),
            credit_note_prefix: Prefix.optional(),
            receipt_prefix: Prefix.optional(),
            invoice_start_number: z.number().int().min(1).max(99999).optional(),
            number_reset: z.enum(["financial_year", "never"]).optional(),
            payment_terms_days: z.number().int().min(0).max(365).optional(),
            default_terms: optText(10000),
            default_notes: optText(5000),
            payment_instructions: optText(5000),
            footer_text: optText(300),
            accent_color: z
              .string()
              .regex(/^#[0-9A-Fa-f]{6}$/, "Use a colour such as #0F766E")
              .optional(),
            logo_data_url: z
              .string()
              .regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, "Upload a PNG or JPEG image")
              .max(300_000, "The logo must be under about 200 KB")
              .nullish(),
            round_off_to_whole: z.boolean().optional(),
            number_pattern: NumberPattern.optional(),
            show_amount_in_words: z.boolean().optional(),
            late_fee_type: z.enum(["none", "fixed", "percent"]).optional(),
            late_fee_value: z
              .string()
              .trim()
              .regex(/^\d{1,12}(\.\d{1,4})?$/, "Enter a number such as 500 or 1.5")
              .nullish(),
            late_fee_period_days: z.number().int().min(1).max(365).nullish(),
            reminders_enabled: z.boolean().optional(),
            reminder_offsets: z.array(z.number().int().min(-30).max(365)).max(10).optional(),
          })
          .strict(),
      },
    },
    async (req) => {
      const body = { ...req.body };
      if (body.reminder_offsets)
        body.reminder_offsets = [...new Set(body.reminder_offsets)].sort((a, b) => a - b);
      return ok(req, await deps.settings.update(requireTenant(req), body));
    },
  );

  // ---------------------------------------------------------------- customer link (no sign-in)
  const publicLimit = { rateLimit: { max: deps.publicRateLimit, timeWindow: "1 minute" } };
  r.get("/public/invoices/:token", { config: publicLimit, schema: { tags, params: Token } }, async (req) =>
    ok(req, await deps.invoices.publicView(req.params.token)),
  );
  r.get(
    "/public/invoices/:token/pdf",
    {
      config: publicLimit,
      schema: { tags, params: Token, querystring: z.object({ download: z.enum(["1"]).optional() }) },
    },
    async (req, reply) => {
      const data = await deps.invoices.publicPdfData(req.params.token);
      return sendPdf(
        reply,
        await renderInvoicePdf(data),
        fileName(data.invoice.number, "invoice"),
        Boolean(req.query.download),
      );
    },
  );
};
