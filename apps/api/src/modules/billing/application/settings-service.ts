import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { loadGrants } from "../../organization/index.js";
import { loadBillingSettings, type BillingSettings } from "./billing-common.js";

type Editable = Omit<BillingSettings, "fy_start_month" | "timezone">;

/** Numbering, payment terms, invoice template (logo, colour, footer, payment instructions) and reminders. */
export class BillingSettingsService {
  constructor(private readonly db: Db) {}

  async get(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      if (!grants.has("invoice:read")) grants.require("billing_settings:manage");
      const { fy_start_month: _f, timezone: _t, ...s } = await loadBillingSettings(tx, ctx.orgId);
      return s;
    });
  }

  async update(ctx: RequestContext, patch: Partial<Editable>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("billing_settings:manage");
      const { fy_start_month: _f, timezone: _t, ...before } = await loadBillingSettings(tx, ctx.orgId);
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const [k, v] of Object.entries(patch)) {
        const old = before[k as keyof Editable];
        if (v !== undefined && JSON.stringify(old) !== JSON.stringify(v)) changes[k] = { from: old, to: v };
      }
      const cols = Object.keys(changes);
      if (cols.length) {
        await tx.query(
          `UPDATE billing_settings SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE organization_id = $1`,
          [ctx.orgId, ...cols.map((c) => changes[c]!.to)],
        );
        // Never put the logo image itself in the audit log.
        if (changes.logo_data_url)
          changes.logo_data_url = {
            from: Boolean(changes.logo_data_url.from),
            to: Boolean(changes.logo_data_url.to),
          };
        await writeAudit(tx, ctx, {
          action: "billing_settings.updated",
          entityType: "organization",
          entityId: ctx.orgId,
          changes,
        });
      }
      const { fy_start_month: _g, timezone: _u, ...after } = await loadBillingSettings(tx, ctx.orgId);
      return after;
    });
  }
}
