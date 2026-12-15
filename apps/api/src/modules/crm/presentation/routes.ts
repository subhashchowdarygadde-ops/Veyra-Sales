import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import type { ActivityService } from "../application/activity-service.js";
import type { CompanyService } from "../application/company-service.js";
import type { ContactService } from "../application/contact-service.js";
import type { DealService } from "../application/deal-service.js";
import type { ExportService } from "../application/export-service.js";
import type { LeadService } from "../application/lead-service.js";
import type { PipelineService } from "../application/pipeline-service.js";
import type { TagService } from "../application/tag-service.js";

export interface CrmRouteDeps {
  companies: CompanyService;
  contacts: ContactService;
  leads: LeadService;
  pipelines: PipelineService;
  deals: DealService;
  activities: ActivityService;
  exports: ExportService;
  tags: TagService;
}

// ------------------------------------------------------------------ shared schemas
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
const Email = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .max(254)
  .nullish()
  .or(z.literal("").transform(() => null));
const Phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{6,20}$/, "Enter a valid phone number")
  .nullish()
  .or(z.literal("").transform(() => null));
const Url = z
  .string()
  .trim()
  .max(300)
  .regex(/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}(\/\S*)?$/i, "Enter a website such as example.com")
  .nullish()
  .or(z.literal("").transform(() => null));
/** Region from the country's list: Indian GST state code (29), US state (CA), emirate (DU). */
const RegionCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{1,3}$/, "Choose a region from the list")
  .nullish()
  .or(z.literal("").transform(() => null));
const TaxIdType = z.enum([
  "IN_GSTIN",
  "IN_PAN",
  "AE_TRN",
  "GB_VAT",
  "US_EIN",
  "US_SALES_TAX_PERMIT",
  "EU_VAT",
  "SA_VAT",
  "VAT",
  "OTHER",
]);
const Country = z.string().regex(/^[A-Z]{2}$/);
const Money = z.string().regex(/^\d{1,15}(\.\d{1,3})?$/, "Enter an amount such as 125000.00");
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const DateTime = z.string().datetime({ offset: true });
const Tags = z.array(text(40)).max(20);
const CompanySize = z.enum(["1-10", "11-50", "51-200", "201-500", "501-1000", "1000+"]);
const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const ListBase = {
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(300).optional(),
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(40).optional(),
  owner_member_id: Id.optional(),
  archived: bool.optional(),
};

const CompanyFields = {
  name: text(200),
  legal_name: optText(200),
  website: Url,
  industry: optText(100),
  company_size: CompanySize.nullish(),
  tax_status: z.enum(["registered", "unregistered", "consumer"]).optional(),
  tax_detail: z.enum(["composition", "sez"]).nullish(),
  tax_id_type: TaxIdType.nullish(),
  tax_id: z
    .string()
    .trim()
    .toUpperCase()
    .min(2)
    .max(40)
    .nullish()
    .or(z.literal("").transform(() => null)),
  other_tax_ids: z
    .array(z.object({ type: TaxIdType, value: z.string().trim().min(2).max(40) }).strict())
    .max(10)
    .optional(),
  tax_exempt: z.boolean().optional(),
  default_currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullish(),
  country: Country.optional(),
  region_code: RegionCode,
  account_type: z.enum(["prospect", "customer", "partner", "other"]).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  payment_terms_days: z.number().int().min(0).max(365).nullish(),
  credit_limit: Money.nullish(),
  description: optText(5000),
  price_list_id: Id.nullish(),
  owner_member_id: Id.optional(),
  tags: Tags.optional(),
};
const AddressFields = {
  kind: z.enum(["billing", "shipping", "other"]),
  line1: text(200),
  line2: optText(200),
  city: text(100),
  region_code: RegionCode,
  region_name: optText(100),
  postal_code: z.string().trim().max(20).nullish(),
  country: Country.optional(),
  is_default: z.boolean().optional(),
};
const ContactFields = {
  company_id: Id.nullish(),
  first_name: text(100),
  last_name: optText(100),
  email: Email,
  phone: Phone,
  job_title: optText(100),
  department: optText(100),
  linkedin_url: Url,
  is_primary: z.boolean().optional(),
  description: optText(5000),
  owner_member_id: Id.optional(),
  tags: Tags.optional(),
};
const LeadFields = {
  first_name: text(100),
  last_name: optText(100),
  company_name: optText(200),
  email: Email,
  phone: Phone,
  alternate_phone: Phone,
  job_title: optText(100),
  website: Url,
  source: optText(60),
  status: z.enum(["new", "contacted", "qualified", "unqualified", "lost"]).optional(),
  industry: optText(100),
  company_size: CompanySize.nullish(),
  country: Country.optional(),
  region_code: RegionCode,
  city: optText(100),
  description: optText(5000),
  score: z.number().int().min(0).max(100).optional(),
  lost_reason: optText(500),
  next_follow_up_at: DateTime.nullish(),
  owner_member_id: Id.optional(),
  tags: Tags.optional(),
};
const DealFields = {
  name: text(200),
  company_id: Id,
  primary_contact_id: Id.nullish(),
  pipeline_id: Id.optional(),
  stage_id: Id.optional(),
  value: Money.optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  expected_close_date: DateOnly.nullish(),
  source: optText(60),
  description: optText(5000),
  competitor: optText(200),
  owner_member_id: Id.optional(),
  tags: Tags.optional(),
};
const ActivityFields = {
  type: z.enum(["task", "call", "meeting", "follow_up", "note"]),
  title: text(200),
  description: optText(5000),
  due_at: DateTime.nullish(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  reminder_at: DateTime.nullish(),
  assigned_member_id: Id.optional(),
  lead_id: Id.nullish(),
  contact_id: Id.nullish(),
  company_id: Id.nullish(),
  deal_id: Id.nullish(),
};
const StageFields = {
  name: text(60),
  probability: z.number().int().min(0).max(100),
};

export const crmRoutes: FastifyPluginAsync<CrmRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const page = <T>(
    req: Parameters<typeof ok>[0],
    p: { items: T[]; has_more: boolean; next_cursor: string | null },
  ) => ok(req, p.items, { has_more: p.has_more, next_cursor: p.next_cursor });

  // ---------------------------------------------------------------- companies
  r.get(
    "/companies",
    {
      schema: {
        tags: ["crm"],
        querystring: z.object({
          ...ListBase,
          account_type: z.enum(["prospect", "customer", "partner", "other"]).optional(),
          status: z.enum(["active", "inactive"]).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.companies.list(requireTenant(req), req.query)),
  );
  r.post(
    "/companies",
    {
      schema: {
        tags: ["crm"],
        body: z.object({ ...CompanyFields, confirm_duplicate: z.boolean().optional() }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.companies.create(requireTenant(req), req.body));
    },
  );
  r.get("/companies/:id", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.companies.get(requireTenant(req), req.params.id)),
  );
  r.get("/companies/:id/overview", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.companies.overview(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/companies/:id",
    { schema: { tags: ["crm"], params: IdParams, body: z.object(CompanyFields).partial().strict() } },
    async (req) => ok(req, await deps.companies.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/companies/:id/archive", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.companies.setArchived(requireTenant(req), req.params.id, true)),
  );
  r.post("/companies/:id/restore", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.companies.setArchived(requireTenant(req), req.params.id, false)),
  );
  r.post(
    "/companies/:id/addresses",
    { schema: { tags: ["crm"], params: IdParams, body: z.object(AddressFields).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.companies.addAddress(requireTenant(req), req.params.id, req.body));
    },
  );
  r.patch(
    "/addresses/:id",
    { schema: { tags: ["crm"], params: IdParams, body: z.object(AddressFields).partial().strict() } },
    async (req) => ok(req, await deps.companies.updateAddress(requireTenant(req), req.params.id, req.body)),
  );
  r.delete("/addresses/:id", { schema: { tags: ["crm"], params: IdParams } }, async (req, reply) => {
    await deps.companies.deleteAddress(requireTenant(req), req.params.id);
    reply.code(204);
  });

  // ---------------------------------------------------------------- contacts
  r.get(
    "/contacts",
    { schema: { tags: ["crm"], querystring: z.object({ ...ListBase, company_id: Id.optional() }) } },
    async (req) => page(req, await deps.contacts.list(requireTenant(req), req.query)),
  );
  r.post(
    "/contacts",
    { schema: { tags: ["crm"], body: z.object(ContactFields).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.contacts.create(requireTenant(req), req.body));
    },
  );
  r.get("/contacts/:id", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.contacts.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/contacts/:id",
    { schema: { tags: ["crm"], params: IdParams, body: z.object(ContactFields).partial().strict() } },
    async (req) => ok(req, await deps.contacts.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/contacts/:id/archive", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.contacts.setArchived(requireTenant(req), req.params.id, true)),
  );
  r.post("/contacts/:id/restore", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.contacts.setArchived(requireTenant(req), req.params.id, false)),
  );

  // ---------------------------------------------------------------- leads
  r.get(
    "/leads",
    {
      schema: {
        tags: ["crm"],
        querystring: z.object({
          ...ListBase,
          status: z.enum(["new", "contacted", "qualified", "unqualified", "converted", "lost"]).optional(),
          source: z.string().trim().max(60).optional(),
          follow_up_due: bool.optional(),
        }),
      },
    },
    async (req) => page(req, await deps.leads.list(requireTenant(req), req.query)),
  );
  r.post(
    "/leads",
    {
      schema: {
        tags: ["crm"],
        body: z.object({ ...LeadFields, confirm_duplicate: z.boolean().optional() }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.leads.create(requireTenant(req), req.body));
    },
  );
  r.post(
    "/leads/import",
    {
      schema: {
        tags: ["crm"],
        body: z
          .object({
            csv: z.string().min(1).max(900_000),
            dry_run: z.boolean().default(true),
            source: optText(60),
          })
          .strict(),
      },
    },
    async (req) =>
      ok(
        req,
        await deps.leads.import(requireTenant(req), {
          csv: req.body.csv,
          dry_run: req.body.dry_run,
          source: req.body.source ?? undefined,
        }),
      ),
  );
  r.get("/leads/:id", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.leads.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/leads/:id",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z
          .object({ ...LeadFields, confirm_duplicate: z.boolean().optional() })
          .partial()
          .strict(),
      },
    },
    async (req) => ok(req, await deps.leads.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/leads/:id/archive", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.leads.setArchived(requireTenant(req), req.params.id, true)),
  );
  r.post("/leads/:id/restore", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.leads.setArchived(requireTenant(req), req.params.id, false)),
  );
  r.post(
    "/leads/:id/convert",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z
          .object({
            company: z.discriminatedUnion("mode", [
              z.object({ mode: z.literal("existing"), id: Id }).strict(),
              z
                .object({ mode: z.literal("new"), ...CompanyFields, name: text(200).optional() })
                .omit({ tags: true })
                .strict(),
            ]),
            contact: z.discriminatedUnion("mode", [
              z.object({ mode: z.literal("existing"), id: Id }).strict(),
              z.object({ mode: z.literal("new") }).strict(),
            ]),
            deal: z
              .object({
                name: text(200).optional(),
                pipeline_id: Id.optional(),
                stage_id: Id.optional(),
                value: Money.optional(),
                currency: z
                  .string()
                  .regex(/^[A-Z]{3}$/)
                  .optional(),
                expected_close_date: DateOnly.nullish(),
                owner_member_id: Id.optional(),
              })
              .strict()
              .optional(),
            confirm_duplicate: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.leads.convert(requireTenant(req), req.params.id, req.body)),
  );

  // ---------------------------------------------------------------- pipelines
  r.get("/pipelines", { schema: { tags: ["crm"] } }, async (req) =>
    ok(req, await deps.pipelines.list(requireTenant(req))),
  );
  r.post(
    "/pipelines",
    {
      schema: {
        tags: ["crm"],
        body: z
          .object({
            name: text(100),
            is_default: z.boolean().optional(),
            stages: z
              .array(z.object({ ...StageFields, kind: z.enum(["open", "won", "lost"]) }).strict())
              .min(3)
              .max(20),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.pipelines.create(requireTenant(req), req.body));
    },
  );
  r.patch(
    "/pipelines/:id",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z.object({ name: text(100).optional(), is_default: z.boolean().optional() }).strict(),
      },
    },
    async (req) => ok(req, await deps.pipelines.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/pipelines/:id/stages",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z.object({ ...StageFields, position: z.number().int().min(0).max(10_000).optional() }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.pipelines.addStage(requireTenant(req), req.params.id, req.body));
    },
  );
  r.patch(
    "/pipeline-stages/:id",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z
          .object({ ...StageFields, position: z.number().int().min(0).max(10_000) })
          .partial()
          .strict(),
      },
    },
    async (req) => ok(req, await deps.pipelines.updateStage(requireTenant(req), req.params.id, req.body)),
  );
  r.post("/pipeline-stages/:id/archive", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.pipelines.archiveStage(requireTenant(req), req.params.id)),
  );
  r.get(
    "/pipelines/:id/board",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        querystring: z.object({
          owner_member_id: Id.optional(),
          per_stage: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => ok(req, await deps.deals.board(requireTenant(req), req.params.id, req.query)),
  );

  // ---------------------------------------------------------------- deals
  r.get(
    "/deals",
    {
      schema: {
        tags: ["crm"],
        querystring: z.object({
          ...ListBase,
          pipeline_id: Id.optional(),
          stage_id: Id.optional(),
          status: z.enum(["open", "won", "lost"]).optional(),
          company_id: Id.optional(),
          close_from: DateOnly.optional(),
          close_to: DateOnly.optional(),
        }),
      },
    },
    async (req) => page(req, await deps.deals.list(requireTenant(req), req.query)),
  );
  r.post("/deals", { schema: { tags: ["crm"], body: z.object(DealFields).strict() } }, async (req, reply) => {
    reply.code(201);
    return ok(req, await deps.deals.create(requireTenant(req), req.body));
  });
  r.get("/deals/:id", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.deals.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/deals/:id",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z.object(DealFields).omit({ pipeline_id: true, stage_id: true }).partial().strict(),
      },
    },
    async (req) => ok(req, await deps.deals.update(requireTenant(req), req.params.id, req.body)),
  );
  r.post(
    "/deals/:id/move",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z.object({ stage_id: Id, lost_reason: optText(500) }).strict(),
      },
    },
    async (req) =>
      ok(
        req,
        await deps.deals.move(requireTenant(req), req.params.id, {
          stage_id: req.body.stage_id,
          lost_reason: req.body.lost_reason ?? undefined,
        }),
      ),
  );
  r.get("/deals/:id/history", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.deals.history(requireTenant(req), req.params.id)),
  );
  r.post("/deals/:id/archive", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.deals.setArchived(requireTenant(req), req.params.id, true)),
  );
  r.post("/deals/:id/restore", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.deals.setArchived(requireTenant(req), req.params.id, false)),
  );

  // ---------------------------------------------------------------- activities
  r.get(
    "/activities",
    {
      schema: {
        tags: ["crm"],
        querystring: z.object({
          view: z.enum(["my", "today", "upcoming", "overdue", "completed", "all"]).default("all"),
          type: ActivityFields.type.optional(),
          assigned_member_id: Id.optional(),
          lead_id: Id.optional(),
          contact_id: Id.optional(),
          company_id: Id.optional(),
          deal_id: Id.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
          cursor: z.string().max(300).optional(),
        }),
      },
    },
    async (req) => page(req, await deps.activities.list(requireTenant(req), req.query)),
  );
  r.get("/activities/summary", { schema: { tags: ["crm"] } }, async (req) =>
    ok(req, await deps.activities.summary(requireTenant(req))),
  );
  r.post(
    "/activities",
    { schema: { tags: ["crm"], body: z.object(ActivityFields).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await deps.activities.create(requireTenant(req), req.body));
    },
  );
  r.get("/activities/:id", { schema: { tags: ["crm"], params: IdParams } }, async (req) =>
    ok(req, await deps.activities.get(requireTenant(req), req.params.id)),
  );
  r.patch(
    "/activities/:id",
    {
      schema: {
        tags: ["crm"],
        params: IdParams,
        body: z
          .object({ ...ActivityFields, outcome: optText(2000) })
          .omit({ type: true })
          .partial()
          .strict(),
      },
    },
    async (req) => ok(req, await deps.activities.update(requireTenant(req), req.params.id, req.body)),
  );
  for (const [action, status] of [
    ["complete", "completed"],
    ["reopen", "open"],
    ["cancel", "cancelled"],
  ] as const) {
    r.post(
      `/activities/:id/${action}`,
      {
        schema: {
          tags: ["crm"],
          params: IdParams,
          body: z
            .object({ outcome: optText(2000) })
            .strict()
            .optional(),
        },
      },
      async (req) =>
        ok(
          req,
          await deps.activities.setStatus(
            requireTenant(req),
            req.params.id,
            status,
            req.body?.outcome ?? null,
          ),
        ),
    );
  }

  // ---------------------------------------------------------------- tags & exports
  r.get("/tags", { schema: { tags: ["crm"] } }, async (req) =>
    ok(req, await deps.tags.list(requireTenant(req))),
  );

  r.get(
    "/exports/:entity",
    {
      schema: {
        tags: ["crm"],
        params: z.object({ entity: z.enum(["leads", "companies", "contacts", "deals"]) }),
      },
    },
    async (req, reply) => {
      const result = await deps.exports.export(requireTenant(req), req.params.entity);
      reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="${result.filename}"`)
        .header("cache-control", "no-store")
        .header("x-row-count", String(result.rows));
      return result.csv;
    },
  );
};
