import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessFor } from "../../../openapi/operations.js";
import { AppError } from "../../../shared/errors.js";
import { CSRF_HEADER, ok, requireTenant } from "../../../shared/http.js";
import { safeEqual } from "../../../shared/ids.js";
import {
  renderCreditNotePdf,
  renderInvoicePdf,
  renderReceiptPdf,
  renderStatementPdf,
} from "../../billing/index.js";
import { renderQuotationPdf, type PdfQuotation } from "../../sales/index.js";
import {
  PORTAL_SESSION_HOURS,
  type PortalAuthService,
  type PortalClient,
  type PortalPrincipal,
} from "../application/portal-auth-service.js";
import type { PortalService } from "../application/portal-service.js";

/** Portal session cookie: sent only to the portal API, never readable by scripts. */
export const PORTAL_COOKIE = "veyra_portal";
/** Double-submit CSRF value for the portal, read by the portal pages and echoed in X-CSRF-Token. */
export const PORTAL_CSRF_COOKIE = "veyra_portal_csrf";
const PORTAL_PATH = "/api/v1/portal";

declare module "fastify" {
  interface FastifyRequest {
    portal: PortalPrincipal | null;
  }
}

export interface PortalRouteDeps {
  auth: PortalAuthService;
  portal: PortalService;
  secureCookies: boolean;
  publicRateLimit: number;
}

const Id = z.string().uuid();
const IdParams = z.object({ id: Id });
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const Download = z.object({ download: z.enum(["1"]).optional() });
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v === "" ? null : v));
const tags = ["portal"];
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

function client(req: FastifyRequest): PortalClient {
  return { requestId: req.id, ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null };
}

function signedIn(req: FastifyRequest): PortalPrincipal {
  if (!req.portal) throw new AppError("unauthenticated", "Your portal session has ended. Sign in again.");
  return req.portal;
}

function sendPdf(reply: FastifyReply, pdf: Buffer, name: string | null, fallback: string, download: boolean) {
  return reply
    .header("content-type", "application/pdf")
    .header(
      "content-disposition",
      `${download ? "attachment" : "inline"}; filename="${(name ?? fallback).replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf"`,
    )
    .header("cache-control", "private, no-store")
    .send(pdf);
}

/** Customer portal API under /api/v1/portal. Staff sessions are not consulted here. */
export const portalRoutes: FastifyPluginAsync<PortalRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const publicLimit = { rateLimit: { max: deps.publicRateLimit, timeWindow: "1 minute" } };
  app.decorateRequest("portal", null);
  app.addHook("onRequest", async (req) => {
    const raw = req.cookies[PORTAL_COOKIE];
    const unsigned = raw ? req.unsignCookie(raw) : null;
    req.portal = await deps.auth.authenticate(unsigned?.valid ? (unsigned.value ?? undefined) : undefined);
    // Turn away anonymous calls to signed-in portal routes before the body is parsed or validated.
    const route = req.routeOptions.url;
    if (!req.portal && route && accessFor(req.method, route) === "portal") {
      throw new AppError("unauthenticated", "Your portal session has ended. Sign in again.");
    }
    if (req.portal && !SAFE.has(req.method)) {
      const header = req.headers[CSRF_HEADER];
      const cookieValue = req.cookies[PORTAL_CSRF_COOKIE];
      if (typeof header !== "string" || !cookieValue || !safeEqual(header, cookieValue))
        throw new AppError("csrf_failed", "Missing or invalid CSRF token");
    }
  });

  const clearCookies = (reply: FastifyReply) => {
    reply.clearCookie(PORTAL_COOKIE, { path: PORTAL_PATH });
    reply.clearCookie(PORTAL_CSRF_COOKIE, { path: "/" });
  };

  // ---- sign-in (no session yet)
  r.post(
    "/portal/sign-in/request",
    {
      config: publicLimit,
      schema: { tags, body: z.object({ email: z.string().trim().toLowerCase().email().max(254) }) },
    },
    async (req, reply) => {
      await deps.auth.requestLink(req.body.email);
      // Same answer whether or not the address has access.
      return reply.code(202).send(ok(req, { sent: true }));
    },
  );
  r.post(
    "/portal/sign-in",
    { config: publicLimit, schema: { tags, body: z.object({ token: z.string().min(20).max(200) }) } },
    async (req, reply) => {
      const s = await deps.auth.signIn(req.body.token, client(req));
      const maxAge = PORTAL_SESSION_HOURS * 3600;
      reply.setCookie(PORTAL_COOKIE, s.token, {
        path: PORTAL_PATH,
        httpOnly: true,
        sameSite: "lax",
        secure: deps.secureCookies,
        signed: true,
        maxAge,
      });
      reply.setCookie(PORTAL_CSRF_COOKIE, s.csrf, {
        path: "/",
        httpOnly: false,
        sameSite: "lax",
        secure: deps.secureCookies,
        maxAge,
      });
      return ok(req, { expires_at: s.expiresAt });
    },
  );
  r.post("/portal/sign-out", { schema: { tags } }, async (req, reply) => {
    if (req.portal) await deps.auth.signOut(req.portal, client(req));
    clearCookies(reply);
    return ok(req, { signed_out: true });
  });

  // ---- signed in
  r.get("/portal/me", { schema: { tags } }, async (req) => ok(req, await deps.portal.me(signedIn(req))));
  r.patch(
    "/portal/me",
    {
      schema: {
        tags,
        body: z
          .object({
            first_name: z.string().trim().min(1).max(100).optional(),
            last_name: optText(100),
            phone: optText(40),
            job_title: optText(120),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.portal.updateProfile(signedIn(req), req.body, client(req))),
  );
  r.get("/portal/overview", { schema: { tags } }, async (req) =>
    ok(req, await deps.portal.overview(signedIn(req))),
  );

  r.get(
    "/portal/invoices",
    { schema: { tags, querystring: z.object({ status: z.enum(["open", "paid", "all"]).default("all") }) } },
    async (req) => ok(req, await deps.portal.invoices(signedIn(req), req.query)),
  );
  r.get("/portal/invoices/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.portal.invoice(signedIn(req), req.params.id)),
  );
  r.get(
    "/portal/invoices/:id/pdf",
    { schema: { tags, params: IdParams, querystring: Download } },
    async (req, reply) => {
      const data = await deps.portal.invoicePdf(signedIn(req), req.params.id);
      return sendPdf(
        reply,
        await renderInvoicePdf(data),
        data.invoice.number as string,
        "invoice",
        Boolean(req.query.download),
      );
    },
  );
  r.post("/portal/invoices/:id/pay", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.portal.payLink(signedIn(req), req.params.id, client(req))),
  );

  r.get("/portal/quotations", { schema: { tags } }, async (req) =>
    ok(req, await deps.portal.quotations(signedIn(req))),
  );
  r.get("/portal/quotations/:id", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.portal.quotation(signedIn(req), req.params.id)),
  );
  r.get(
    "/portal/quotations/:id/pdf",
    { schema: { tags, params: IdParams, querystring: Download } },
    async (req, reply) => {
      const data = await deps.portal.quotationPdf(signedIn(req), req.params.id);
      return sendPdf(
        reply,
        await renderQuotationPdf(data as unknown as PdfQuotation),
        data.quotation.number as string,
        "quotation",
        Boolean(req.query.download),
      );
    },
  );
  r.post(
    "/portal/quotations/:id/accept",
    { schema: { tags, params: IdParams, body: z.object({ note: optText(1000) }).strict() } },
    async (req) =>
      ok(req, await deps.portal.decide(signedIn(req), req.params.id, "accepted", req.body, client(req))),
  );
  r.post(
    "/portal/quotations/:id/reject",
    {
      schema: {
        tags,
        params: IdParams,
        body: z.object({ reason: z.string().trim().min(1).max(1000), note: optText(1000) }).strict(),
      },
    },
    async (req) =>
      ok(req, await deps.portal.decide(signedIn(req), req.params.id, "rejected", req.body, client(req))),
  );

  r.get("/portal/payments", { schema: { tags } }, async (req) =>
    ok(req, await deps.portal.payments(signedIn(req))),
  );
  r.get(
    "/portal/payments/:id/receipt.pdf",
    { schema: { tags, params: IdParams, querystring: Download } },
    async (req, reply) => {
      const data = await deps.portal.receipt(signedIn(req), req.params.id);
      return sendPdf(
        reply,
        await renderReceiptPdf(data),
        data.receipt.number,
        "receipt",
        Boolean(req.query.download),
      );
    },
  );
  r.get("/portal/credit-notes", { schema: { tags } }, async (req) =>
    ok(req, await deps.portal.creditNotes(signedIn(req))),
  );
  r.get(
    "/portal/credit-notes/:id/pdf",
    { schema: { tags, params: IdParams, querystring: Download } },
    async (req, reply) => {
      const data = await deps.portal.creditNotePdf(signedIn(req), req.params.id);
      return sendPdf(
        reply,
        await renderCreditNotePdf(data),
        data.creditNote.number as string,
        "credit-note",
        Boolean(req.query.download),
      );
    },
  );

  r.get(
    "/portal/statement",
    {
      schema: {
        tags,
        querystring: z.object({
          from: DateOnly.optional(),
          to: DateOnly.optional(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
          format: z.enum(["json", "pdf"]).default("json"),
        }),
      },
    },
    async (req, reply) => {
      const { data, settings } = await deps.portal.statement(signedIn(req), req.query);
      if (req.query.format === "pdf")
        return sendPdf(
          reply,
          await renderStatementPdf(data as unknown as Parameters<typeof renderStatementPdf>[0], settings),
          `statement-${data.currency}-${data.from}-${data.to}`,
          "statement",
          true,
        );
      return ok(req, data);
    },
  );
};

/** Seller side: who has portal access to a customer, inviting and revoking. */
export const portalAccessRoutes: FastifyPluginAsync<{ auth: PortalAuthService }> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const staffTags = ["portal access"];
  r.get("/companies/:id/portal-access", { schema: { tags: staffTags, params: IdParams } }, async (req) =>
    ok(req, await deps.auth.list(requireTenant(req), req.params.id)),
  );
  r.post("/contacts/:id/portal-access", { schema: { tags: staffTags, params: IdParams } }, async (req) =>
    ok(req, await deps.auth.invite(requireTenant(req), req.params.id)),
  );
  r.post("/portal-access/:id/revoke", { schema: { tags: staffTags, params: IdParams } }, async (req) =>
    ok(req, await deps.auth.revoke(requireTenant(req), req.params.id)),
  );
};
