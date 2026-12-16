import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import { CurrencyCode } from "../../sales/index.js";
import type { SubscriptionService } from "../application/subscription-service.js";

export interface SubscriptionRouteDeps {
  subscriptions: SubscriptionService;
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
const Email = z.string().trim().toLowerCase().email().max(254);
const Unit = z.enum(["day", "week", "month", "year"]);
const Count = z.number().int().min(1).max(36);
const Item = z
  .object({
    product_id: Id.nullish(),
    name: text(200),
    description: optText(2000),
    unit: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2,8}$/)
      .optional(),
    quantity: Dec.refine((v) => Number(v) > 0, "Quantity must be more than 0"),
    unit_price: Dec,
    discount: z
      .object({ type: z.enum(["percent", "amount"]), value: Dec })
      .strict()
      .nullish(),
    tax_category_id: Id,
  })
  .strict();
const Items = z.array(Item).min(1).max(50);
const RetryDays = z
  .array(z.number().int().min(0).max(90))
  .max(10)
  .refine((d) => new Set(d).size === d.length, "Each day once");
const tags = ["recurring billing"];

/** Recurring billing: plans, subscriptions and recurring invoice schedules. */
export const subscriptionRoutes: FastifyPluginAsync<SubscriptionRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const svc = deps.subscriptions;

  // ---------------------------------------------------------------- plans
  r.get(
    "/subscription-plans",
    { schema: { tags, querystring: z.object({ status: z.enum(["active", "archived"]).optional() }) } },
    async (req) => ok(req, await svc.listPlans(requireTenant(req), req.query)),
  );
  r.post(
    "/subscription-plans",
    {
      schema: {
        tags,
        body: z
          .object({
            name: text(120),
            description: optText(2000),
            currency: CurrencyCode,
            interval_unit: Unit,
            interval_count: Count,
            trial_days: z.number().int().min(0).max(365).optional(),
            items: Items,
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await svc.createPlan(requireTenant(req), req.body));
    },
  );
  r.patch(
    "/subscription-plans/:id",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            name: text(120).optional(),
            description: optText(2000),
            currency: CurrencyCode.optional(),
            interval_unit: Unit.optional(),
            interval_count: Count.optional(),
            trial_days: z.number().int().min(0).max(365).optional(),
            items: Items.optional(),
            status: z.enum(["active", "archived"]).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await svc.updatePlan(requireTenant(req), req.params.id, req.body)),
  );

  // ---------------------------------------------------------------- subscriptions and schedules
  r.get(
    "/subscriptions",
    {
      schema: {
        tags,
        querystring: z.object({
          kind: z.enum(["schedule", "subscription"]).optional(),
          status: z
            .enum(["live", "trialing", "active", "past_due", "paused", "cancelled", "expired", "completed"])
            .optional(),
          company_id: Id.optional(),
          q: z.string().trim().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
          cursor: z.string().max(200).optional(),
        }),
      },
    },
    async (req) => {
      const p = await svc.list(requireTenant(req), req.query);
      return ok(req, p.items, { has_more: p.has_more, next_cursor: p.next_cursor });
    },
  );
  r.post(
    "/subscriptions",
    {
      schema: {
        tags,
        body: z
          .object({
            kind: z.enum(["schedule", "subscription"]),
            name: text(160).optional(),
            company_id: Id,
            contact_id: Id.nullish(),
            owner_member_id: Id.optional(),
            plan_id: Id.nullish(),
            currency: CurrencyCode.optional(),
            prices_include_tax: z.boolean().optional(),
            items: Items.optional(),
            interval_unit: Unit.optional(),
            interval_count: Count.optional(),
            start_date: DateOnly.optional(),
            end_date: DateOnly.nullish(),
            max_occurrences: z.number().int().min(1).max(1000).nullish(),
            trial_days: z.number().int().min(0).max(365).optional(),
            term_periods: z.number().int().min(1).max(120).nullish(),
            auto_renew: z.boolean().optional(),
            auto_issue: z.boolean().optional(),
            auto_email: z.boolean().optional(),
            email_to: z.array(Email).max(10).nullish(),
            payment_terms_days: z.number().int().min(0).max(365).nullish(),
            dunning_retry_days: RetryDays.optional(),
            dunning_final_action: z.enum(["none", "pause", "cancel"]).optional(),
            notes: optText(2000),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await svc.create(requireTenant(req), req.body));
    },
  );
  r.get("/subscriptions/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await svc.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/subscriptions/:id",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            name: text(160).optional(),
            contact_id: Id.nullish(),
            owner_member_id: Id.optional(),
            end_date: DateOnly.nullish(),
            max_occurrences: z.number().int().min(1).max(1000).nullish(),
            auto_renew: z.boolean().optional(),
            auto_issue: z.boolean().optional(),
            auto_email: z.boolean().optional(),
            email_to: z.array(Email).max(10).nullish(),
            payment_terms_days: z.number().int().min(0).max(365).nullish(),
            dunning_retry_days: RetryDays.optional(),
            dunning_final_action: z.enum(["none", "pause", "cancel"]).optional(),
            notes: optText(2000),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await svc.update(requireTenant(req), req.params.id, req.body)),
  );
  r.put(
    "/subscriptions/:id/items",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ items: Items, proration: z.enum(["now", "next_period"]).optional() }).strict(),
      },
    },
    async (req) => ok(req, await svc.changeItems(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/subscriptions/:id/pause",
    { schema: { tags, params: IdParams, body: z.object({ resume_on: DateOnly.nullish() }).strict() } },
    async (req) => ok(req, await svc.pause(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/subscriptions/:id/resume", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await svc.resume(requireTenant(req), req.params.id)),
  );
  r.post(
    "/subscriptions/:id/cancel",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ at_period_end: z.boolean().optional(), reason: optText(500) }).strict(),
      },
    },
    async (req) => ok(req, await svc.cancel(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/subscriptions/:id/undo-cancel", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await svc.undoCancel(requireTenant(req), req.params.id)),
  );
  r.post("/subscriptions/:id/bill-now", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await svc.billNow(requireTenant(req), req.params.id)),
  );
};
