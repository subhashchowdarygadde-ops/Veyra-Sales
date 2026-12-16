import type { FastifyDynamicSwaggerOptions } from "@fastify/swagger";
import { jsonSchemaTransform } from "fastify-type-provider-zod";
import { CSRF_HEADER, SESSION_COOKIE } from "../shared/http.js";
import { OPERATION_SUMMARIES, accessFor, operationId, operationKey } from "./operations.js";

const PORTAL_SESSION_COOKIE = "veyra_portal"; // modules/portal/presentation/routes.ts

const errorEnvelope = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message", "request_id"],
      properties: {
        code: {
          type: "string",
          enum: [
            "validation_failed",
            "unauthenticated",
            "forbidden",
            "not_found",
            "conflict",
            "invalid_state_transition",
            "idempotency_mismatch",
            "rate_limited",
            "csrf_failed",
            "invalid_signature",
            "gateway_not_configured",
            "gateway_unavailable",
            "internal_error",
          ],
        },
        message: { type: "string" },
        details: {
          type: "array",
          items: {
            type: "object",
            required: ["code", "message"],
            properties: {
              field: { type: "string" },
              code: { type: "string" },
              message: { type: "string" },
              ref: {
                type: "object",
                properties: { type: { type: "string" }, id: { type: "string" }, label: { type: "string" } },
              },
            },
          },
        },
        request_id: { type: "string" },
      },
    },
  },
} as const;

const successEnvelope = {
  type: "object",
  required: ["data", "meta"],
  description:
    "Every JSON success response is { data, meta }. data is the resource or list; meta carries request_id and, for lists, next_cursor.",
  properties: {
    data: {},
    meta: {
      type: "object",
      required: ["request_id"],
      properties: { request_id: { type: "string" }, next_cursor: { type: "string", nullable: true } },
    },
  },
} as const;

const error = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});

/**
 * The OpenAPI 3 document options. Route schemas (Zod) give parameters and request bodies; this adds
 * a summary and stable operationId to every operation, the success and error envelopes, the
 * standard error responses, and how each operation is authenticated. Published at
 * GET /api/v1/openapi.json and committed as docs/api/openapi.json (checked by API-OAS-001).
 */
export const openApiOptions: FastifyDynamicSwaggerOptions = {
  openapi: {
    openapi: "3.0.3",
    info: {
      title: "VEYRA Sales API",
      version: "1.0.0",
      description:
        "VEYRA Sales: CRM, Sales and Billing Platform. Conventions (envelopes, errors, pagination, money as decimal strings, idempotency) are in docs/integration-contracts/api-standards.md; events in docs/integration-contracts/event-catalogue.md.",
    },
    servers: [{ url: "/" }],
    tags: [
      { name: "health", description: "Liveness and readiness" },
      { name: "auth", description: "Sign-up, sign-in and sessions" },
      {
        name: "organization",
        description: "Organization profile, tax registrations and session organization",
      },
      { name: "members", description: "Members and invitations" },
      { name: "roles", description: "Roles and permissions" },
      { name: "teams", description: "Teams" },
      { name: "audit", description: "Audit log" },
      { name: "crm", description: "Leads, companies, contacts, pipelines, deals and activities" },
      { name: "catalogue", description: "Products, categories, tax categories and price lists" },
      { name: "sales", description: "Quotations, sales orders and shared quotation links" },
      { name: "billing", description: "Invoices, credit notes, payments and receivables" },
      { name: "online", description: "Payment providers, online payments and webhooks" },
      { name: "recurring", description: "Subscription plans and subscriptions" },
      { name: "dashboard", description: "Dashboard" },
      { name: "reports", description: "Reports" },
      { name: "notifications", description: "In-app notifications" },
      { name: "automation", description: "Automation rules" },
      { name: "portal", description: "Customer portal" },
    ],
    components: {
      securitySchemes: {
        staffSession: {
          type: "apiKey",
          in: "cookie",
          name: SESSION_COOKIE,
          description: "Signed staff session cookie set by POST /api/v1/auth/login.",
        },
        csrfToken: {
          type: "apiKey",
          in: "header",
          name: CSRF_HEADER,
          description:
            "Double-submit CSRF token: the value of the readable CSRF cookie, required on every state-changing request.",
        },
        portalSession: {
          type: "apiKey",
          in: "cookie",
          name: PORTAL_SESSION_COOKIE,
          description: "Customer portal session cookie set by POST /api/v1/portal/sign-in.",
        },
      },
      schemas: {
        Error: errorEnvelope as unknown as Record<string, unknown>,
        Success: successEnvelope as unknown as Record<string, unknown>,
      },
    },
  },
  transform: jsonSchemaTransform,
  transformObject(documentObject) {
    const doc = (documentObject as { openapiObject: OpenApiDoc }).openapiObject;
    for (const [url, item] of Object.entries(doc.paths ?? {})) {
      for (const [method, op] of Object.entries(item)) decorate(method.toUpperCase(), url, op);
    }
    return doc;
  },
};

interface Operation {
  tags?: string[];
  summary?: string;
  operationId?: string;
  parameters?: unknown[];
  requestBody?: unknown;
  responses?: Record<string, unknown>;
  security?: unknown[];
}
type OpenApiDoc = { paths?: Record<string, Record<string, Operation>> } & Record<string, unknown>;

function decorate(method: string, url: string, op: Operation): void {
  const key = operationKey(method, url);
  const access = accessFor(method, url);
  const changes = !["GET", "HEAD", "OPTIONS"].includes(method);
  const responses: Record<string, unknown> = {
    "200": {
      description: "Success",
      content: { "application/json": { schema: { $ref: "#/components/schemas/Success" } } },
    },
  };
  if (op.requestBody || op.parameters?.length) responses["422"] = error("Validation failed");
  if (access !== "public") {
    responses["401"] = error("Not signed in");
    responses["403"] = error(changes ? "Not allowed, or the CSRF token is missing" : "Not allowed");
  }
  if (/\{[^}]+\}/.test(url)) responses["404"] = error("Not found, or not visible to the caller");
  if (changes) responses["409"] = error("Conflict or invalid state transition");
  responses["429"] = error("Rate limited");
  op.tags ??= url.startsWith("/health") ? ["health"] : op.tags;
  op.summary = OPERATION_SUMMARIES[key] ?? `UNDOCUMENTED ${key}`;
  op.operationId = operationId(method, url);
  op.security =
    access === "staff"
      ? [changes ? { staffSession: [], csrfToken: [] } : { staffSession: [] }]
      : access === "portal"
        ? [changes ? { portalSession: [], csrfToken: [] } : { portalSession: [] }]
        : [];
  op.responses = responses;
}
