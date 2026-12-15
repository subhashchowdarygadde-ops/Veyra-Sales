import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { loadGrants } from "../../organization/index.js";
import { loadSettings, type SalesSettings } from "./sales-common.js";

/** Per-organization sales settings: numbering prefixes, quotation validity, default terms, round-off. */
export class SalesSettingsService {
  constructor(private readonly db: Db) {}

  async get(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:read");
      const { fy_start_month: _f, ...settings } = await loadSettings(tx, ctx.orgId);
      return settings;
    });
  }

  async update(ctx: RequestContext, patch: Partial<SalesSettings>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { fy_start_month: _f, ...before } = await loadSettings(tx, ctx.orgId);
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const [k, v] of Object.entries(patch))
        if (v !== undefined && before[k as keyof SalesSettings] !== v)
          changes[k] = { from: before[k as keyof SalesSettings], to: v };
      const cols = Object.keys(changes);
      if (cols.length) {
        await tx.query(
          `UPDATE sales_settings SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE organization_id = $1`,
          [ctx.orgId, ...cols.map((c) => changes[c]!.to)],
        );
        await writeAudit(tx, ctx, {
          action: "sales_settings.updated",
          entityType: "organization",
          entityId: ctx.orgId,
          changes,
        });
      }
      const { fy_start_month: _g, ...after } = await loadSettings(tx, ctx.orgId);
      return after;
    });
  }
}
