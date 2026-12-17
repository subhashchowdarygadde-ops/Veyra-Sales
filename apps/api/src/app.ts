import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyInstance } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { AppConfig } from "./config/env.js";
import { auditRoutes } from "./modules/audit/index.js";
import {
  PriceListService,
  ProductService,
  TaxService,
  catalogueRoutes,
  seedSalesDefaults,
} from "./modules/catalogue/index.js";
import {
  ActivityService,
  CompanyService,
  ContactService,
  DealService,
  ExportService,
  LeadService,
  PipelineService,
  TagService,
  crmRoutes,
  seedDefaultPipeline,
} from "./modules/crm/index.js";
import {
  IdentityService,
  LocalAuthProvider,
  identityRoutes,
  PasswordService,
  type AuthProvider,
} from "./modules/identity/index.js";
import {
  TaxRegistrationService,
  MemberService,
  OrganizationService,
  RoleService,
  TeamService,
  organizationRoutes,
} from "./modules/organization/index.js";
import {
  DealItemService,
  QuotationService,
  SalesOrderService,
  SalesReportService,
  SalesSettingsService,
  salesRoutes,
} from "./modules/sales/index.js";
import {
  BillingSettingsService,
  CreditNoteService,
  InvoiceService,
  PaymentService,
  ReceivablesService,
  ReminderService,
  billingRoutes,
  seedBillingDefaults,
} from "./modules/billing/index.js";
import {
  GatewayService,
  OnlinePaymentService,
  RazorpayAdapter,
  StripeAdapter,
  gatewayRoutes,
  webhookRoutes,
  type Adapters,
} from "./modules/gateway/index.js";
import { AutomationService, NotificationService, automationRoutes } from "./modules/automation/index.js";
import { DashboardService, ReportService, reportRoutes } from "./modules/reports/index.js";
import { SubscriptionService, subscriptionRoutes } from "./modules/subscription/index.js";
import {
  PortalAuthService,
  PortalService,
  portalAccessRoutes,
  portalRoutes,
} from "./modules/portal/index.js";
import { openApiOptions } from "./openapi/document.js";
import { accessFor } from "./openapi/operations.js";
import { systemClock, type Clock } from "./shared/clock.js";
import { SecretBox } from "./shared/secrets.js";
import type { Db } from "./shared/db.js";
import { AppError } from "./shared/errors.js";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "./shared/http.js";
import { newId, safeEqual } from "./shared/ids.js";

export interface AppDeps {
  config: AppConfig;
  db: Db;
  clock?: Clock;
  /** Swap in a different identity provider (e.g. VEYRA Hub OIDC) without touching modules. */
  authProvider?: AuthProvider;
  /** Payment gateway adapters; defaults to the real ones built from config. */
  gatewayAdapters?: Adapters;
}

export function defaultGatewayAdapters(config: AppConfig): Adapters {
  return {
    stripe: new StripeAdapter(config.STRIPE_API_BASE, config.GATEWAY_TIMEOUT_MS),
    razorpay: new RazorpayAdapter(config.RAZORPAY_API_BASE, config.GATEWAY_TIMEOUT_MS),
  };
}

/** Recurring billing, as used by the routes and the background job. */
export function subscriptionsFor(config: AppConfig, db: Db, clock: Clock) {
  return new SubscriptionService(
    db,
    clock,
    new InvoiceService(db, clock, config.WEB_PUBLIC_URL),
    config.WEB_PUBLIC_URL,
  );
}

export function onlinePaymentsFor(config: AppConfig, db: Db, clock: Clock, adapters?: Adapters) {
  const box = config.GATEWAY_SECRETS_KEY ? new SecretBox(config.GATEWAY_SECRETS_KEY) : null;
  const a = adapters ?? defaultGatewayAdapters(config);
  return {
    gateways: new GatewayService(db, clock, box, a, config.API_PUBLIC_URL),
    online: new OnlinePaymentService(db, clock, box, a, config.WEB_PUBLIC_URL),
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function buildApp({
  config,
  db,
  clock = systemClock,
  authProvider,
  gatewayAdapters,
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.LOG_LEVEL === "silent"
        ? false
        : { level: config.LOG_LEVEL, redact: ["req.headers.cookie", "req.headers.authorization"] },
    genReqId: (req) =>
      typeof req.headers["x-request-id"] === "string" && /^[\w-]{8,64}$/.test(req.headers["x-request-id"])
        ? req.headers["x-request-id"]
        : `req_${newId()}`,
    trustProxy: config.NODE_ENV === "production",
    bodyLimit: 1_048_576,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, { contentSecurityPolicy: false }); // API serves JSON; the web app sets its own CSP.
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, { max: config.RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" });
  await app.register(swagger, openApiOptions);
  if (config.NODE_ENV !== "production") await app.register(swaggerUi, { routePrefix: "/api/docs" });

  const passwords = new PasswordService(db, clock, {
    resetTtlMinutes: config.PASSWORD_RESET_TTL_MINUTES,
    lockoutMinutes: config.LOGIN_LOCKOUT_MINUTES,
    webPublicUrl: config.WEB_PUBLIC_URL,
  });
  const auth =
    authProvider ??
    new LocalAuthProvider(
      db,
      clock,
      config.SESSION_TTL_HOURS,
      {
        idleMinutes: config.SESSION_IDLE_MINUTES,
        lockoutThreshold: config.LOGIN_LOCKOUT_THRESHOLD,
        lockoutMinutes: config.LOGIN_LOCKOUT_MINUTES,
      },
      (user) => passwords.notifyLocked(user),
    );
  const identity = new IdentityService(db, clock, config.SESSION_TTL_HOURS);
  const cookies = { secure: config.NODE_ENV === "production", ttlHours: config.SESSION_TTL_HOURS };

  // ---- authentication + CSRF for every request
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async (req) => {
    // The customer portal has its own sessions and CSRF check (modules/portal); staff cookies are
    // never consulted there, so a staff session cannot act through portal routes or the reverse.
    if (req.url.startsWith("/api/v1/portal/")) return;
    const raw = req.cookies[SESSION_COOKIE];
    const unsigned = raw ? req.unsignCookie(raw) : null;
    const token = unsigned?.valid ? (unsigned.value ?? undefined) : undefined;
    req.principal = await auth.authenticate(token);
    // Turn away anonymous calls to staff routes before the body is parsed or validated.
    const route = req.routeOptions.url;
    if (!req.principal && route && accessFor(req.method, route) === "staff") {
      throw new AppError("unauthenticated", "Sign in to continue");
    }
    // Double-submit CSRF check for cookie-authenticated, state-changing requests.
    if (req.principal && !SAFE_METHODS.has(req.method)) {
      const header = req.headers[CSRF_HEADER];
      const cookieValue = req.cookies[CSRF_COOKIE];
      if (typeof header !== "string" || !cookieValue || !safeEqual(header, cookieValue)) {
        throw new AppError("csrf_failed", "Missing or invalid CSRF token");
      }
    }
  });

  // ---- one error format everywhere (docs/integration-contracts/api-standards.md)
  app.setErrorHandler((err, req, reply) => {
    const requestId = req.id;
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(422).send({
        error: {
          code: "validation_failed",
          message: "The request is invalid",
          details: err.validation.map((v) => {
            const issue = (v.params as { issue?: { path?: PropertyKey[]; code?: string } } | undefined)
              ?.issue;
            return {
              field:
                issue?.path?.map(String).join(".") ||
                (v.instancePath || "").replace(/^\//, "").replace(/\//g, ".") ||
                undefined,
              code: issue?.code ?? v.keyword,
              message: v.message ?? "Invalid value",
            };
          }),
          request_id: requestId,
        },
      });
    }
    if (err instanceof AppError) {
      return reply.code(err.status).send({
        error: { code: err.code, message: err.message, details: err.details, request_id: requestId },
      });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) {
      return reply.code(429).send({
        error: { code: "rate_limited", message: "Too many requests", details: [], request_id: requestId },
      });
    }
    if (status && status >= 400 && status < 500) {
      const message = err instanceof Error ? err.message : "Bad request";
      return reply.code(status).send({
        error: {
          code: status === 404 ? "not_found" : "validation_failed",
          message,
          details: [],
          request_id: requestId,
        },
      });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({
      error: {
        code: "internal_error",
        message: "Something went wrong",
        details: [],
        request_id: requestId,
      },
    });
  });
  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send({ error: { code: "not_found", message: "Route not found", details: [], request_id: req.id } }),
  );

  // ---- health
  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async (_req, reply) => {
    try {
      await db.query("SELECT 1");
      return { status: "ok" };
    } catch {
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  // ---- modules under /api/v1
  await app.register(
    async (v1) => {
      await v1.register(identityRoutes, {
        auth,
        identity,
        passwords,
        cookies,
        authRateLimit: config.AUTH_RATE_LIMIT_PER_MINUTE,
      });
      await v1.register(organizationRoutes, {
        db,
        identity,
        cookies,
        webPublicUrl: config.WEB_PUBLIC_URL,
        authRateLimit: config.AUTH_RATE_LIMIT_PER_MINUTE,
        organizations: new OrganizationService(db, [
          seedDefaultPipeline,
          seedSalesDefaults,
          seedBillingDefaults,
        ]),
        members: new MemberService(db, clock, identity, {
          ttlHours: config.INVITATION_TTL_HOURS,
          webPublicUrl: config.WEB_PUBLIC_URL,
          // Emails are not delivered in development (EMAIL_TRANSPORT=none): show the link instead.
          exposeLinks: config.EMAIL_TRANSPORT === "none" && config.NODE_ENV !== "production",
        }),
        roles: new RoleService(db),
        teams: new TeamService(db),
        taxRegistrations: new TaxRegistrationService(db),
      });
      await v1.register(auditRoutes, { db });
      await v1.register(crmRoutes, {
        companies: new CompanyService(db),
        contacts: new ContactService(db),
        leads: new LeadService(db, clock),
        pipelines: new PipelineService(db),
        deals: new DealService(db, clock),
        activities: new ActivityService(db, clock),
        exports: new ExportService(db),
        tags: new TagService(db),
      });
      await v1.register(catalogueRoutes, {
        products: new ProductService(db),
        priceLists: new PriceListService(db),
        taxes: new TaxService(db, clock),
      });
      await v1.register(salesRoutes, {
        dealItems: new DealItemService(db),
        quotations: new QuotationService(db, clock, config.WEB_PUBLIC_URL),
        salesOrders: new SalesOrderService(db, clock),
        settings: new SalesSettingsService(db),
        reports: new SalesReportService(db, clock),
        publicRateLimit: config.AUTH_RATE_LIMIT_PER_MINUTE,
      });
      await v1.register(billingRoutes, {
        db,
        invoices: new InvoiceService(db, clock, config.WEB_PUBLIC_URL),
        payments: new PaymentService(db, clock),
        creditNotes: new CreditNoteService(db, clock),
        receivables: new ReceivablesService(db, clock),
        reminders: new ReminderService(db, clock, config.WEB_PUBLIC_URL),
        settings: new BillingSettingsService(db),
        publicRateLimit: config.AUTH_RATE_LIMIT_PER_MINUTE,
      });
      const online = onlinePaymentsFor(config, db, clock, gatewayAdapters);
      await v1.register(gatewayRoutes, { ...online, publicRateLimit: config.AUTH_RATE_LIMIT_PER_MINUTE });
      await v1.register(webhookRoutes, { online: online.online, rateLimit: config.RATE_LIMIT_PER_MINUTE });
      await v1.register(subscriptionRoutes, { subscriptions: subscriptionsFor(config, db, clock) });
      await v1.register(reportRoutes, {
        reports: new ReportService(db, clock, new ReceivablesService(db, clock)),
        dashboard: new DashboardService(db, clock),
      });
      await v1.register(automationRoutes, {
        automation: new AutomationService(db, clock, config.WEB_PUBLIC_URL),
        notifications: new NotificationService(db, clock),
      });
      const portalAuth = new PortalAuthService(db, clock, config.WEB_PUBLIC_URL);
      await v1.register(portalAccessRoutes, { auth: portalAuth });
      await v1.register(portalRoutes, {
        auth: portalAuth,
        portal: new PortalService(db, clock, {
          invoices: new InvoiceService(db, clock, config.WEB_PUBLIC_URL),
          quotations: new QuotationService(db, clock, config.WEB_PUBLIC_URL),
          payments: new PaymentService(db, clock),
          creditNotes: new CreditNoteService(db, clock),
          receivables: new ReceivablesService(db, clock),
        }),
        secureCookies: config.NODE_ENV === "production",
        publicRateLimit: config.AUTH_RATE_LIMIT_PER_MINUTE,
      });
      v1.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
    },
    { prefix: "/api/v1" },
  );

  return app;
}
