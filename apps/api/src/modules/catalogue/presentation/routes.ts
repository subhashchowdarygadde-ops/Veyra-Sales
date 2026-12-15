import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { isSupportedCurrency } from "@veyra-sales/money";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import type { PriceListService } from "../application/price-list-service.js";
import type { ProductService } from "../application/product-service.js";
import type { TaxService } from "../application/tax-service.js";

export interface CatalogueRouteDeps {
  products: ProductService;
  priceLists: PriceListService;
  taxes: TaxService;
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
/** Decimal as a string (never a JSON number, so no float ever touches a price). */
const Dec = z
  .string()
  .trim()
  .regex(/^\d{1,14}(\.\d{1,4})?$/, "Enter a number such as 1250.00");
const Rate = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,4})?$/, "Enter a rate such as 18");
const Components = z
  .array(z.object({ code: z.string().trim().min(2).max(16), rate: Rate }).strict())
  .min(1)
  .max(5);
const Currency = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .refine(isSupportedCurrency, "This currency is not supported");
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

const ProductFields = {
  type: z.enum(["goods", "service"]),
  name: text(200),
  sku: optText(40),
  description: optText(5000),
  category_id: Id.nullish(),
  unit: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,8}$/, "Use a unit code such as NOS or HRS")
    .optional(),
  /** Product classification code (India HSN/SAC, customs commodity code). Checked per country in the service. */
  item_code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.-]{1,20}$/, "Use letters, digits, dots or hyphens (up to 20)")
    .nullish()
    .or(z.literal("").transform(() => null)),
  selling_price: Dec,
  cost_price: Dec.nullish().or(z.literal("").transform(() => null)),
  tax_category_id: Id,
  discount_allowed: z.boolean().optional(),
  is_active: z.boolean().optional(),
};

export const catalogueRoutes: FastifyPluginAsync<CatalogueRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ["catalogue"];

  // ---------------------------------------------------------------- products
  r.get(
    "/products",
    {
      schema: {
        tags,
        querystring: z.object({
          q: z.string().trim().max(100).optional(),
          type: z.enum(["goods", "service"]).optional(),
          category_id: Id.optional(),
          active: bool.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => {
      const p = await deps.products.list(requireTenant(req), req.query);
      return ok(req, p.items, { has_more: p.has_more, next_cursor: p.next_cursor });
    },
  );
  r.post("/products", { schema: { tags, body: z.object(ProductFields).strict() } }, async (req, reply) => {
    reply.code(201);
    return ok(req, await deps.products.create(requireTenant(req), req.body));
  });
  r.get("/products/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.products.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/products/:id",
    { schema: { tags, params: IdParams, body: z.object(ProductFields).partial().strict() } },
    async (req) => ok(req, await deps.products.update(requireTenant(req), req.params.id, req.body)),
  );
  r.get(
    "/products/:id/price",
    {
      schema: {
        tags,
        params: IdParams,
        querystring: z.object({ company_id: Id.optional(), currency: Currency.optional() }),
      },
    },
    async (req) =>
      ok(
        req,
        await deps.priceLists.quote(
          requireTenant(req),
          req.query.company_id ?? null,
          req.params.id,
          req.query.currency,
        ),
      ),
  );
  r.get("/product-categories", { schema: { tags } }, async (req) =>
    ok(req, await deps.products.categories(requireTenant(req))),
  );
  r.post(
    "/product-categories",
    { schema: { tags, body: z.object({ name: text(80) }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.products.createCategory(requireTenant(req), req.body.name));
    },
  );

  // ---------------------------------------------------------------- tax categories
  r.get(
    "/tax-categories",
    { schema: { tags, querystring: z.object({ date: DateOnly.optional() }) } },
    async (req) => ok(req, await deps.taxes.list(requireTenant(req), req.query.date)),
  );
  r.post(
    "/tax-categories",
    {
      schema: {
        tags,
        body: z
          .object({
            name: text(80),
            kind: z.enum(["taxable", "zero_rated", "exempt", "out_of_scope"]),
            description: optText(500),
            components: Components.optional(),
            effective_from: DateOnly.optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.taxes.create(requireTenant(req), req.body));
    },
  );
  r.post(
    "/tax-categories/:id/rates",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ components: Components, effective_from: DateOnly }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.taxes.addRate(requireTenant(req), req.params.id, req.body));
    },
  );
  r.post("/tax-categories/:id/archive", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.taxes.setArchived(requireTenant(req), req.params.id, true)),
  );
  r.post("/tax-categories/:id/restore", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.taxes.setArchived(requireTenant(req), req.params.id, false)),
  );

  // ---------------------------------------------------------------- US sales tax jurisdictions
  r.get("/sales-tax-rates", { schema: { tags } }, async (req) =>
    ok(req, await deps.taxes.listSalesTaxRates(requireTenant(req))),
  );
  r.post(
    "/sales-tax-rates",
    {
      schema: {
        tags,
        body: z
          .object({
            name: text(80),
            region_code: optText(10),
            components: Components,
            is_default: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.taxes.createSalesTaxRate(requireTenant(req), req.body));
    },
  );
  r.post("/sales-tax-rates/:id/make-default", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.taxes.setDefaultSalesTaxRate(requireTenant(req), req.params.id)),
  );

  // ---------------------------------------------------------------- price lists
  r.get("/price-lists", { schema: { tags } }, async (req) =>
    ok(req, await deps.priceLists.list(requireTenant(req))),
  );
  r.post(
    "/price-lists",
    {
      schema: {
        tags,
        body: z
          .object({
            name: text(80),
            description: optText(500),
            currency: Currency.optional(),
            prices_include_tax: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.priceLists.create(requireTenant(req), req.body));
    },
  );
  r.get("/price-lists/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.priceLists.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/price-lists/:id",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({ name: text(80).optional(), description: optText(500), archived: z.boolean().optional() })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.priceLists.update(requireTenant(req), req.params.id, req.body)),
  );
  r.put(
    "/price-lists/:id/items",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({ items: z.array(z.object({ product_id: Id, unit_price: Dec }).strict()).max(2000) })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.priceLists.setItems(requireTenant(req), req.params.id, req.body.items)),
  );
};
