import type { Clock } from "../../../shared/clock.js";
import { withTenant, withoutTenant, type Db } from "../../../shared/db.js";
import { orgToday } from "../../catalogue/index.js";
import { billingEmailFor, loadBillingSettings } from "./billing-common.js";
import { sendReminder } from "./invoice-service.js";

/**
 * Scheduled payment reminders (scenario 5). Each organization sets offsets in days relative to the
 * due date (default −3, 1, 7, 15, 30). On each run, an open invoice gets at most one reminder: the
 * latest offset that has come due and has not been sent yet. Offsets that fell on or before the
 * issue date are skipped, and a unique index makes a reminder go out at most once per offset even
 * if two runs overlap. Customers without an email address are counted as skipped.
 */
export interface ReminderRunResult {
  organizations: number;
  sent: number;
  skipped_no_email: number;
  errors: { organization_id: string; message: string }[];
}

export class ReminderService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly webPublicUrl: string,
  ) {}

  async runScheduled(onlyOrgId?: string): Promise<ReminderRunResult> {
    const orgs = onlyOrgId
      ? [onlyOrgId]
      : await withoutTenant(this.db, async (tx) =>
          (
            await tx.query<{ organization_id: string }>("SELECT * FROM app_orgs_with_open_invoices()")
          ).rows.map((r) => r.organization_id),
        );
    const result: ReminderRunResult = { organizations: 0, sent: 0, skipped_no_email: 0, errors: [] };
    for (const orgId of orgs) {
      try {
        const r = await this.runForOrg(orgId);
        result.organizations++;
        result.sent += r.sent;
        result.skipped_no_email += r.skipped;
      } catch (err) {
        result.errors.push({
          organization_id: orgId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return result;
  }

  private runForOrg(orgId: string) {
    return withTenant(this.db, orgId, async (tx) => {
      const settings = await loadBillingSettings(tx, orgId);
      if (!settings.reminders_enabled || !settings.reminder_offsets.length) return { sent: 0, skipped: 0 };
      const now = this.clock.now();
      const today = await orgToday(tx, now);
      const { rows } = await tx.query<{
        id: string;
        off: number;
        contact_id: string | null;
        company_id: string;
      }>(
        `SELECT i.id, o.off, i.contact_id, i.company_id FROM invoices i
           CROSS JOIN LATERAL (SELECT max(x) AS off FROM unnest($2::int[]) x
                                WHERE i.due_date + x <= $1::date AND i.due_date + x > i.issue_date) o
          WHERE i.status IN ('issued','partially_paid') AND i.balance_due > 0 AND o.off IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM invoice_reminders r
                             WHERE r.invoice_id = i.id AND r.kind = 'scheduled' AND r.offset_days >= o.off)
            -- Subscription invoices follow their subscription's payment-request schedule instead.
            AND NOT EXISTS (SELECT 1 FROM subscription_invoices si JOIN subscriptions s ON s.id = si.subscription_id
                             WHERE si.invoice_id = i.id AND cardinality(s.dunning_retry_days) > 0)
          ORDER BY i.due_date
          FOR UPDATE OF i`,
        [today, settings.reminder_offsets],
      );
      let sent = 0;
      let skipped = 0;
      for (const r of rows) {
        const email = await billingEmailFor(tx, r);
        if (!email) {
          skipped++;
          continue;
        }
        await sendReminder(tx, {
          orgId,
          invoiceId: r.id,
          to: [email],
          message: null,
          kind: "scheduled",
          offset: r.off,
          userId: null,
          now,
          today,
          webPublicUrl: this.webPublicUrl,
        });
        sent++;
      }
      return { sent, skipped };
    });
  }
}
