import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { withTenant, type Db } from "../../shared/db.js";
import { validation } from "../../shared/errors.js";
import { ok, requireTenant } from "../../shared/http.js";
import { loadGrants } from "../organization/index.js";

/**
 * Audit module: read side of the append-only audit log. Writes happen through shared/audit.ts
 * inside each module's transactions.
 */
const Query = z.object({
  entity_type: z.string().max(60).optional(),
  entity_id: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});

function decodeCursor(cursor: string | undefined): { t: string; id: string } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof parsed.t !== "string" || typeof parsed.id !== "string") throw new Error();
    return parsed;
  } catch {
    throw validation("Invalid cursor", [
      { field: "cursor", code: "invalid_cursor", message: "Cursor is not valid" },
    ]);
  }
}

export const auditRoutes: FastifyPluginAsync<{ db: Db }> = async (app, { db }) => {
  app
    .withTypeProvider<ZodTypeProvider>()
    .get("/audit-logs", { schema: { tags: ["audit"], querystring: Query } }, async (req) => {
      const ctx = requireTenant(req);
      const { entity_type, entity_id, limit, cursor } = req.query;
      const after = decodeCursor(cursor);
      const rows = await withTenant(db, ctx.orgId, async (tx) => {
        (await loadGrants(tx, ctx.memberId)).require("audit:read");
        const { rows } = await tx.query(
          `SELECT id, occurred_at, actor_type, actor_id, action, entity_type, entity_id, changes, reason, request_id
           FROM audit_logs
          WHERE ($1::text IS NULL OR entity_type = $1)
            AND ($2::uuid IS NULL OR entity_id = $2)
            AND ($3::timestamptz IS NULL OR (occurred_at, id) < ($3, $4::uuid))
          ORDER BY occurred_at DESC, id DESC
          LIMIT $5`,
          [entity_type ?? null, entity_id ?? null, after?.t ?? null, after?.id ?? null, limit + 1],
        );
        return rows;
      });
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        hasMore && last
          ? Buffer.from(JSON.stringify({ t: last.occurred_at.toISOString(), id: last.id })).toString(
              "base64url",
            )
          : null;
      return ok(req, page, { has_more: hasMore, next_cursor: nextCursor });
    });
};
