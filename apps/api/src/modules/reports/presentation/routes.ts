import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import { toCsv } from "../../crm/index.js";
import { CurrencyCode } from "../../sales/index.js";
import type { DashboardService } from "../application/dashboard-service.js";
import { reportCsv, type ReportService } from "../application/report-service.js";

export interface ReportRouteDeps {
  reports: ReportService;
  dashboard: DashboardService;
}

const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const Id = z.string().uuid();

const ReportQuery = z.object({
  from: DateOnly.optional(),
  to: DateOnly.optional(),
  owner_member_id: Id.optional(),
  company_id: Id.optional(),
  currency: CurrencyCode.optional(),
  status: z.string().trim().min(1).max(40).optional(),
  group_by: z.enum(["owner", "source", "lost_reason"]).optional(),
  pipeline_id: Id.optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

/** Reports (Phase 6a, spec Module N): a catalogue and one generic endpoint per report key. */
export const reportRoutes: FastifyPluginAsync<ReportRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ["reports"];

  r.get(
    "/dashboard",
    {
      schema: {
        tags: ["dashboard"],
        querystring: z.object({
          from: DateOnly.optional(),
          to: DateOnly.optional(),
          owner_member_id: Id.optional(),
          team_id: Id.optional(),
          pipeline_id: Id.optional(),
        }),
      },
    },
    async (req) => ok(req, await deps.dashboard.get(requireTenant(req), req.query)),
  );

  r.get("/reports", { schema: { tags } }, async (req) =>
    ok(req, await deps.reports.catalogue(requireTenant(req))),
  );

  r.get(
    "/reports/:key",
    {
      schema: {
        tags,
        params: z.object({ key: z.string().regex(/^[a-z_]{1,40}$/) }),
        querystring: ReportQuery,
      },
    },
    async (req, reply) => {
      const { format, ...query } = req.query;
      const ctx = requireTenant(req);
      if (format === "csv") {
        const { result, filename } = await deps.reports.exportCsv(ctx, req.params.key, query);
        const { header, rows } = reportCsv(result);
        return reply
          .header("content-type", "text/csv; charset=utf-8")
          .header("content-disposition", `attachment; filename="${filename}"`)
          .header("cache-control", "no-store")
          .send(toCsv(header, rows));
      }
      return ok(req, await deps.reports.run(ctx, req.params.key, query));
    },
  );
};
