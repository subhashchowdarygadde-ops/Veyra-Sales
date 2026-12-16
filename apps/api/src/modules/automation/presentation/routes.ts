import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok, requireTenant } from "../../../shared/http.js";
import type { AutomationService } from "../application/automation-service.js";
import type { NotificationService } from "../application/notification-service.js";

export interface AutomationRouteDeps {
  automation: AutomationService;
  notifications: NotificationService;
}

/** Notifications (own only) and automation rule settings (Phase 6c, ADR-0012). */
export const automationRoutes: FastifyPluginAsync<AutomationRouteDeps> = async (app, deps) => {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ["notifications"];
  const IdParams = z.object({ id: z.string().uuid() });

  r.get(
    "/notifications",
    {
      schema: {
        tags,
        querystring: z.object({
          unread: z.enum(["true", "false"]).optional(),
          cursor: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(30),
        }),
      },
    },
    async (req) => {
      const page = await deps.notifications.list(requireTenant(req), {
        unread: req.query.unread === "true",
        cursor: req.query.cursor,
        limit: req.query.limit,
      });
      return ok(req, page.items, { has_more: page.has_more, next_cursor: page.next_cursor });
    },
  );
  r.get("/notifications/unread-count", { schema: { tags } }, async (req) =>
    ok(req, await deps.notifications.unreadCount(requireTenant(req))),
  );
  r.post("/notifications/:id/read", { schema: { tags, params: IdParams } }, async (req) =>
    ok(req, await deps.notifications.markRead(requireTenant(req), req.params.id)),
  );
  r.post("/notifications/read-all", { schema: { tags } }, async (req) =>
    ok(req, await deps.notifications.markAllRead(requireTenant(req))),
  );

  r.get("/automation/rules", { schema: { tags: ["automation"] } }, async (req) =>
    ok(req, await deps.automation.rules(requireTenant(req))),
  );
  r.patch(
    "/automation/rules/:key",
    {
      schema: {
        tags: ["automation"],
        params: z.object({ key: z.string().regex(/^[a-z_]{1,40}$/) }),
        body: z
          .object({
            enabled: z.boolean().optional(),
            email: z.boolean().optional(),
            days: z.number().int().min(1).max(365).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await deps.automation.updateRule(requireTenant(req), req.params.key, req.body)),
  );
  r.post("/automation/run", { schema: { tags: ["automation"] } }, async (req) =>
    ok(req, await deps.automation.runNow(requireTenant(req))),
  );
};
