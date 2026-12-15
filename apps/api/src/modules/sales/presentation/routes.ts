import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { clientInfo, ok, requireTenant } from "../../../shared/http.js";
import type { DealItemService } from "../application/deal-item-service.js";
import { renderQuotationPdf, type PdfQuotation } from "../application/pdf.js";
import type { QuotationService } from "../application/quotation-service.js";
import type { SalesReportService } from "../application/report-service.js";
import type { SalesOrderService } from "../application/sales-order-service.js";
import type { SalesSettingsService } from "../application/settings-service.js";

export interface SalesRouteDeps {
  dealItems: DealItemService;
  quotations: QuotationService;
  salesOrders: SalesOrderService;
  settings: SalesSettingsService;
  reports: SalesReportService;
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
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const Discount = z.object({ type: z.enum(["percent", "amount"]), value: Dec }).strict();
const Email = z.string().trim().toLowerCase().email().max(254);
const Token = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/) });

const LineFields = z
  .object({
    product_id: Id.nullish(),
    name: text(200).optional(),
    description: optText(2000),
    hsn_sac: z
      .string()
      .trim()
      .regex(/^[0-9]{4,8}$/, "HSN/SAC codes are 4 to 8 digits")
      .nullish()
      .or(z.literal("").transform(() => null)),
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

const QuotationFields = {
  company_id: Id.optional(),
  contact_id: Id.nullish(),
  deal_id: Id.nullish(),
  owner_member_id: Id.optional(),
  issue_date: DateOnly.optional(),
  valid_until: DateOnly.optional(),
  prices_include_tax: z.boolean().optional(),
  supply_type: z
    .enum(["regular", "sez_with_payment", "sez_lut", "export_with_payment", "export_lut"])
    .optional(),
  place_of_supply: z
    .string()
    .regex(/^[0-9]{2}$/)
    .nullish(),
  document_discount: Discount.nullish(),
  terms: optText(10000),
  notes: optText(5000),
  items: z.array(LineFields).min(1).max(200).optional(),
};

function sendPdf(reply: FastifyReply, pdf: Buffer, filename: string, download: boolean) {
  return reply
    .header("content-type", "application/pdf")
    .header("content-disposition", `${download ? "attachment" : "inline"}; filename="${filename}"`)
    .header("cache-control", "private, no-store")
    .send(pdf);
}

const pdfName = (number: string, version: number) => `${number.replace(/\//g, "-")}-v${version}.pdf`;

export const salesRoutes: FastifyPluginAsync<SalesRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ["sales"];
  const page = <T>(
    req: Parameters<typeof ok>[0],
    p: { items: T[]; has_more: boolean; next_cursor: string | null },
  ) => ok(req, p.items, { has_more: p.has_more, next_cursor: p.next_cursor });

  // ---------------------------------------------------------------- deal products
  r.get("/deals/:id/items", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.dealItems.list(requireTenant(req), req.params.id)),
  );
  r.put(
    "/deals/:id/items",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            items: z
              .array(
                z
                  .object({
                    product_id: Id.nullish(),
                    name: text(200).optional(),
                    description: optText(2000),
                    quantity: Dec,
                    unit_price: Dec.optional(),
                    discount_percent: Dec.optional(),
                  })
                  .strict(),
              )
              .max(200),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.dealItems.replace(requireTenant(req), req.params.id, req.body.items)),
  );

  // ---------------------------------------------------------------- quotations
  r.get(
    "/quotations",
    {
      schema: {
        tags,
        querystring: z.object({
          q: z.string().trim().max(100).optional(),
          status: z.enum(["draft", "sent", "accepted", "rejected", "cancelled", "expired"]).optional(),
          company_id: Id.optional(),
          deal_id: Id.optional(),
          owner_member_id: Id.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.quotations.list(requireTenant(req), req.query)),
  );
  r.post(
    "/quotations",
    { schema: { tags, body: z.object(QuotationFields).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.quotations.create(requireTenant(req), req.body));
    },
  );
  r.post(
    "/quotations/preview",
    {
      schema: {
        tags,
        body: z
          .object({ ...QuotationFields, company_id: Id, items: z.array(LineFields).min(1).max(200) })
          .omit({ deal_id: true, owner_member_id: true })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.quotations.preview(requireTenant(req), req.body)),
  );
  r.get("/quotations/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.quotations.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/quotations/:id",
    { schema: { tags, params: IdParams, body: z.object(QuotationFields).omit({ deal_id: true }).strict() } },
    async (req) => ok(req, await deps.quotations.update(requireTenant(req), req.params.id, req.body)),
  );
  r.get(
    "/quotations/:id/versions/:version",
    { schema: { tags, params: z.object({ id: Id, version: z.coerce.number().int().min(1) }) } },
    async (req) =>
      ok(req, await deps.quotations.version(requireTenant(req), req.params.id, req.params.version)),
  );
  r.get("/quotations/:id/history", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.quotations.history(requireTenant(req), req.params.id)),
  );
  r.get(
    "/quotations/:id/pdf",
    {
      schema: {
        tags,
        params: IdParams,
        querystring: z.object({
          version: z.coerce.number().int().min(1).optional(),
          download: z.enum(["1"]).optional(),
        }),
      },
    },
    async (req, reply) => {
      const data = await deps.quotations.documentData(requireTenant(req), req.params.id, req.query.version);
      const pdf = await renderQuotationPdf(data as unknown as PdfQuotation);
      return sendPdf(
        reply,
        pdf,
        pdfName(data.quotation.number, data.version.version),
        Boolean(req.query.download),
      );
    },
  );
  r.post(
    "/quotations/:id/send",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            email: z
              .object({
                to: z.array(Email).min(1).max(20),
                cc: z.array(Email).max(20).optional(),
                subject: z.string().trim().max(200).optional(),
                message: optText(5000),
              })
              .strict()
              .nullish(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.quotations.send(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/quotations/:id/share-link", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.quotations.rotateShareLink(requireTenant(req), req.params.id)),
  );
  r.post("/quotations/:id/revise", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.quotations.revise(requireTenant(req), req.params.id)),
  );
  r.post(
    "/quotations/:id/accept",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({ accepted_by_name: z.string().trim().max(200).default(""), note: optText(1000) })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.quotations.accept(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/quotations/:id/reject",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ reason: text(1000), rejected_by_name: optText(200) }).strict(),
      },
    },
    async (req) => ok(req, await deps.quotations.reject(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/quotations/:id/cancel",
    { schema: { tags, params: IdParams, body: z.object({ reason: text(1000) }).strict() } },
    async (req) => ok(req, await deps.quotations.cancel(requireTenant(req), req.params.id, req.body.reason)),
  );
  r.post(
    "/quotations/:id/sales-order",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            order_date: DateOnly.optional(),
            expected_delivery_date: DateOnly.nullish(),
            customer_po_number: optText(60),
            notes: optText(5000),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.salesOrders.createFromQuotation(requireTenant(req), req.params.id, req.body));
    },
  );

  // ---------------------------------------------------------------- sales orders
  r.get(
    "/sales-orders",
    {
      schema: {
        tags,
        querystring: z.object({
          q: z.string().trim().max(100).optional(),
          status: z.enum(["confirmed", "in_progress", "fulfilled", "cancelled"]).optional(),
          company_id: Id.optional(),
          owner_member_id: Id.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.salesOrders.list(requireTenant(req), req.query)),
  );
  r.get("/sales-orders/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.salesOrders.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/sales-orders/:id",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            expected_delivery_date: DateOnly.nullish(),
            customer_po_number: optText(60),
            notes: optText(5000),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.salesOrders.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/sales-orders/:id/status",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({ status: z.enum(["in_progress", "fulfilled", "cancelled"]), reason: optText(1000) })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.salesOrders.setStatus(requireTenant(req), req.params.id, req.body)),
  );

  // ---------------------------------------------------------------- settings and reports
  r.get("/settings/sales", { schema: { tags } }, async (req) =>
    ok(req, await deps.settings.get(requireTenant(req))),
  );
  r.patch(
    "/settings/sales",
    {
      schema: {
        tags,
        body: z
          .object({
            quotation_prefix: z
              .string()
              .regex(/^[A-Z0-9]{1,5}$/, "1 to 5 capital letters or digits")
              .optional(),
            sales_order_prefix: z
              .string()
              .regex(/^[A-Z0-9]{1,5}$/, "1 to 5 capital letters or digits")
              .optional(),
            quotation_validity_days: z.number().int().min(1).max(365).optional(),
            default_terms: optText(10000),
            round_off_to_rupee: z.boolean().optional(),
            sales_orders_enabled: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.settings.update(requireTenant(req), req.body)),
  );
  r.get(
    "/reports/sales",
    { schema: { tags, querystring: z.object({ from: DateOnly.optional(), to: DateOnly.optional() }) } },
    async (req) => ok(req, await deps.reports.summary(requireTenant(req), req.query)),
  );

  // ---------------------------------------------------------------- customer link (no sign-in)
  const publicLimit = { rateLimit: { max: deps.publicRateLimit, timeWindow: "1 minute" } };
  r.get("/public/quotations/:token", { config: publicLimit, schema: { tags, params: Token } }, async (req) =>
    ok(req, await deps.quotations.publicView(req.params.token)),
  );
  r.get(
    "/public/quotations/:token/pdf",
    {
      config: publicLimit,
      schema: { tags, params: Token, querystring: z.object({ download: z.enum(["1"]).optional() }) },
    },
    async (req, reply) => {
      const data = await deps.quotations.publicPdfData(req.params.token);
      const pdf = await renderQuotationPdf(data as unknown as PdfQuotation);
      return sendPdf(
        reply,
        pdf,
        pdfName(data.quotation.number, data.version.version),
        Boolean(req.query.download),
      );
    },
  );
  const client = (req: Parameters<typeof clientInfo>[0]) => ({ requestId: req.id, ...clientInfo(req) });
  r.post(
    "/public/quotations/:token/accept",
    {
      config: publicLimit,
      schema: { tags, params: Token, body: z.object({ name: text(200), note: optText(1000) }).strict() },
    },
    async (req) =>
      ok(req, await deps.quotations.publicDecision(req.params.token, "accepted", req.body, client(req))),
  );
  r.post(
    "/public/quotations/:token/reject",
    {
      config: publicLimit,
      schema: { tags, params: Token, body: z.object({ name: text(200), reason: text(1000) }).strict() },
    },
    async (req) =>
      ok(req, await deps.quotations.publicDecision(req.params.token, "rejected", req.body, client(req))),
  );
};
