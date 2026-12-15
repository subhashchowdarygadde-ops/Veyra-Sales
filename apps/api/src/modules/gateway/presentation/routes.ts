import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import type { GatewayService } from "../application/gateway-service.js";
import type { OnlinePaymentService } from "../application/online-payment-service.js";

export interface GatewayRouteDeps {
  gateways: GatewayService;
  online: OnlinePaymentService;
  publicRateLimit: number;
}

const Id = z.string().uuid();
const IdParams = z.object({ id: Id });
const Provider = z.enum(["stripe", "razorpay"]);
const Secret = z.string().trim().min(8).max(300);
const Token = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/) });
const tags = ["online payments"];

/** Signed-in routes: gateway settings, checkout links, online payment list and gateway refunds. */
export const gatewayRoutes: FastifyPluginAsync<GatewayRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/payment-gateways", { schema: { tags } }, async (req) =>
    ok(req, await deps.gateways.list(requireTenant(req))),
  );
  r.post(
    "/payment-gateways",
    {
      schema: {
        tags,
        body: z
          .object({
            provider: Provider,
            secret_key: Secret,
            public_key: z.string().trim().max(200).nullish(),
            webhook_secret: Secret.nullish(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.gateways.connect(requireTenant(req), req.body));
    },
  );
  r.patch(
    "/payment-gateways/:id",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            webhook_secret: Secret.nullish(),
            public_key: z.string().trim().max(200).nullish(),
            status: z.enum(["active", "disabled"]).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.gateways.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/payment-gateways/:id/test", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.gateways.test(requireTenant(req), req.params.id)),
  );

  r.get(
    "/online-payments",
    {
      schema: {
        tags,
        querystring: z.object({
          status: z.enum(["open", "processing", "succeeded", "failed", "expired", "cancelled"]).optional(),
          needs_review: z
            .enum(["true", "false"])
            .optional()
            .transform((v) => v === "true"),
          invoice_id: Id.optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => ok(req, await deps.online.list(requireTenant(req), req.query)),
  );
  r.post("/online-payments/:id/refresh", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.online.refresh(requireTenant(req), req.params.id)),
  );
  r.post(
    "/online-payments/:id/resolve-review",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ note: z.string().trim().min(3).max(500) }).strict(),
      },
    },
    async (req) => ok(req, await deps.online.resolveReview(requireTenant(req), req.params.id, req.body.note)),
  );
  r.post("/invoices/:id/checkout-link", { schema: { tags, params: IdParams } }, async (req, reply) => {
    reply.code(201);
    return ok(req, await deps.online.startForUser(requireTenant(req), req.params.id));
  });
  r.post(
    "/payments/:id/gateway-refund",
    {
      schema: {
        tags,
        params: IdParams,
        body: z
          .object({
            amount: z
              .string()
              .trim()
              .regex(/^\d{1,14}(\.\d{1,3})?$/, "Enter an amount such as 250.00"),
            reason: z.string().trim().min(3).max(500),
          })
          .strict(),
      },
    },
    async (req) => {
      const key = req.headers["idempotency-key"];
      return ok(
        req,
        await deps.online.refund(
          requireTenant(req),
          req.params.id,
          req.body,
          typeof key === "string" ? key : "",
        ),
      );
    },
  );

  // ---------------------------------------------------------------- customer invoice link (no sign-in)
  const publicLimit = { rateLimit: { max: deps.publicRateLimit, timeWindow: "1 minute" } };
  r.get(
    "/public/invoices/:token/pay",
    { config: publicLimit, schema: { tags, params: Token } },
    async (req) => ok(req, await deps.online.publicOptions(req.params.token)),
  );
  r.post(
    "/public/invoices/:token/pay",
    { config: publicLimit, schema: { tags, params: Token } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.online.startPublic(req.params.token));
    },
  );
  r.get(
    "/public/invoices/:token/pay/:attempt",
    { config: publicLimit, schema: { tags, params: Token.extend({ attempt: Id }) } },
    async (req) => ok(req, await deps.online.publicStatus(req.params.token, req.params.attempt)),
  );
};

/**
 * Gateway webhooks. The body is kept as the exact raw string, because the signature covers those
 * bytes. Answers 200 for stored and duplicate events, 400 for a bad signature, 404 for an unknown
 * endpoint. Registered in its own scope so the raw-body parser applies to these routes only.
 */
export const webhookRoutes: FastifyPluginAsync<{ online: OnlinePaymentService; rateLimit: number }> = async (
  app,
  deps,
) => {
  app.addContentTypeParser(
    ["application/json", "application/x-www-form-urlencoded"],
    { parseAs: "string" },
    (_req, body, done) => done(null, body),
  );
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.post(
    "/webhooks/:provider/:token",
    {
      config: { rateLimit: { max: deps.rateLimit, timeWindow: "1 minute" } },
      bodyLimit: 512 * 1024,
      schema: {
        tags: ["online payments"],
        params: z.object({ provider: Provider, token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/) }),
      },
    },
    async (req) => {
      const raw = typeof req.body === "string" ? req.body : "";
      return ok(
        req,
        await deps.online.receiveWebhook(req.params.provider, req.params.token, raw, req.headers, req.id),
      );
    },
  );
};
