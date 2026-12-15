import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { loadGrants } from "../../organization/index.js";
import { MoneyError, renderDocumentNumber } from "@veyra-sales/money";
import { validation } from "../../../shared/errors.js";
import { loadSettings, type SalesSettings } from "./sales-common.js";

/** Reject a pattern or prefix that would give numbers longer than the country allows. */
export function assertNumberPattern(
  pattern: string,
  prefixes: Record<string, string>,
  maxLength: number,
  fyStartMonth: number,
) {
  for (const [field, prefix] of Object.entries(prefixes)) {
    try {
      // The longest number in the first year: a 5-digit sequence, or as many digits as fit.
      renderDocumentNumber({
        pattern,
        prefix,
        date: "2026-12-31",
        fyStartMonth,
        sequence: 1,
        padding: 1,
        maxLength,
      });
    } catch (err) {
      if (err instanceof MoneyError)
        throw validation(err.message, [
          { field: field === "pattern" ? "number_pattern" : field, code: err.code, message: err.message },
        ]);
      throw err;
    }
  }
}

/** Per-organization sales settings: numbering prefixes and pattern, quotation validity, default terms, round-off. */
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
      const { fy_start_month: fyStartMonth, ...before } = await loadSettings(tx, ctx.orgId);
      assertNumberPattern(
        patch.number_pattern ?? before.number_pattern,
        {
          quotation_prefix: patch.quotation_prefix ?? before.quotation_prefix,
          sales_order_prefix: patch.sales_order_prefix ?? before.sales_order_prefix,
        },
        before.number_max_length,
        fyStartMonth,
      );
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
