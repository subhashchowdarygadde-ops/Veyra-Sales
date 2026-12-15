import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { loadGrants } from "../../organization/index.js";
import { assertNumberPattern } from "../../sales/index.js";
import { loadBillingSettings, type BillingSettings } from "./billing-common.js";

/** Read-only values that come from the organization or its country pack. */
type Derived = "fy_start_month" | "timezone" | "country" | "default_currency" | "number_max_length";
type Editable = Omit<BillingSettings, Derived>;

function strip(s: BillingSettings) {
  const {
    fy_start_month: _f,
    timezone: _t,
    country: _c,
    default_currency: _d,
    number_max_length: _m,
    ...rest
  } = s;
  return rest;
}

/**
 * Numbering, payment terms, invoice template (logo, colour, footer, payment instructions, amount
 * in words), late-payment terms and reminders.
 */
export class BillingSettingsService {
  constructor(private readonly db: Db) {}

  async get(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      if (!grants.has("invoice:read")) grants.require("billing_settings:manage");
      const s = await loadBillingSettings(tx, ctx.orgId);
      return { ...strip(s), number_max_length: s.number_max_length };
    });
  }

  async update(ctx: RequestContext, patch: Partial<Editable>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("billing_settings:manage");
      const current = await loadBillingSettings(tx, ctx.orgId);
      const before = strip(current);
      patch = { ...patch };
      if (patch.late_fee_type === "none") {
        patch.late_fee_value = null;
        patch.late_fee_period_days = null;
      }
      const lateType = patch.late_fee_type ?? before.late_fee_type;
      const lateValue = patch.late_fee_value !== undefined ? patch.late_fee_value : before.late_fee_value;
      const latePeriod =
        patch.late_fee_period_days !== undefined ? patch.late_fee_period_days : before.late_fee_period_days;
      if (lateType !== "none" && !lateValue)
        throw validation("Enter the late fee", [
          { field: "late_fee_value", code: "required", message: "Enter an amount or a percentage" },
        ]);
      if (lateType === "percent" && !latePeriod)
        throw validation("Enter the interest period", [
          {
            field: "late_fee_period_days",
            code: "required",
            message: "Enter the period in days, such as 30",
          },
        ]);
      assertNumberPattern(
        patch.number_pattern ?? before.number_pattern,
        {
          invoice_prefix: patch.invoice_prefix ?? before.invoice_prefix,
          credit_note_prefix: patch.credit_note_prefix ?? before.credit_note_prefix,
          receipt_prefix: patch.receipt_prefix ?? before.receipt_prefix,
        },
        current.number_max_length,
        current.fy_start_month,
      );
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
      const after = await loadBillingSettings(tx, ctx.orgId);
      return { ...strip(after), number_max_length: after.number_max_length };
    });
  }
}
