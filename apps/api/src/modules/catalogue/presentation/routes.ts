import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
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
  hsn_sac: z
    .string()
    .trim()
    .regex(/^[0-9]{4,8}$/, "HSN/SAC codes are 4 to 8 digits")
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
    { schema: { tags, params: IdParams, querystring: z.object({ company_id: Id.optional() }) } },
    async (req) =>
      ok(req, await deps.priceLists.quote(requireTenant(req), req.query.company_id ?? null, req.params.id)),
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
            kind: z.enum(["taxable", "exempt", "nil_rated", "non_gst"]),
            description: optText(500),
            gst_rate: Rate.optional(),
            cess_rate: Rate.optional(),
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
        body: z.object({ gst_rate: Rate, cess_rate: Rate.optional(), effective_from: DateOnly }).strict(),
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
          .object({ name: text(80), description: optText(500), currency: z.literal("INR").optional() })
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
