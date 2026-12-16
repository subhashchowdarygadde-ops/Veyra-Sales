import { writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Tx, type Db } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { formatAmountWithCode, queueEmail } from "../../billing/index.js";
import { orgToday } from "../../catalogue/index.js";
import { loadGrants } from "../../organization/index.js";
import {
  EVENT_MAX_AGE_HOURS,
  EVENT_RULES,
  EXPIRED_QUOTE_LOOKBACK_DAYS,
  FOLLOW_UP_LOOKBACK_DAYS,
  RULES,
  RULE_KEYS,
  type RuleDefinition,
  type RuleKey,
} from "../domain/rules.js";

const CONSUMER = "notifications";
const EVENT_BATCH = 500;
const DAY_MS = 86_400_000;

export interface RuleSetting {
  key: RuleKey;
  enabled: boolean;
  email: boolean;
  days: number | null;
}

interface Notice {
  title: string;
  body: string;
  link: string | null;
  subjectType: string;
  subjectId: string;
  dedupe: string;
}

export interface RunResult {
  organizations: number;
  events: number;
  notifications: number;
  emails: number;
  errors: number;
}

/**
 * Workflow automation (Phase 6c, ADR-0012): the built-in rules' settings, and the engine that turns
 * outbox events and the state of records into notifications (and optional email copies).
 *
 * The engine is safe to run often and in several instances: outbox events are claimed with
 * `FOR UPDATE SKIP LOCKED` and recorded in `outbox_consumptions`, and every notification has a
 * dedupe key that is unique per recipient, so a situation notifies each person once.
 */
export class AutomationService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly webUrl: string,
  ) {}

  // ------------------------------------------------------------------ settings
  rules(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:read");
      const settings = await loadSettings(tx);
      return RULE_KEYS.map((key) => {
        const def: RuleDefinition = RULES[key];
        return {
          ...settings.get(key)!,
          title: def.title,
          description: def.description,
          kind: def.kind,
          recipients: def.recipients,
          days_label: def.days?.label ?? null,
        };
      });
    });
  }

  updateRule(ctx: RequestContext, key: string, input: { enabled?: boolean; email?: boolean; days?: number }) {
    if (!(key in RULES)) throw notFound("Automation rule");
    const k = key as RuleKey;
    if (input.days !== undefined && !(RULES[k] as RuleDefinition).days)
      throw validation("This rule has no days setting", [
        { field: "days", code: "not_applicable", message: "This rule has no days setting" },
      ]);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const before = (await loadSettings(tx)).get(k)!;
      const after = { ...before, ...input };
      await tx.query(
        `INSERT INTO automation_rules (organization_id, rule_key, enabled, email, days, updated_at, updated_by)
         VALUES (app_current_org(), $1, $2, $3, $4, $5, $6)
         ON CONFLICT (organization_id, rule_key) DO UPDATE
           SET enabled = EXCLUDED.enabled, email = EXCLUDED.email, days = EXCLUDED.days,
               updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
        [k, after.enabled, after.email, after.days, this.clock.now(), ctx.userId || null],
      );
      await writeAudit(tx, ctx, {
        action: "automation_rule.updated",
        entityType: "automation_rule",
        entityId: null,
        changes: { rule: k, from: before, to: after },
      });
      return after;
    });
  }

  // ------------------------------------------------------------------ engine
  /** Every organization: handle new outbox events, then check the scheduled rules. */
  async runDue(): Promise<RunResult> {
    const orgs = await withoutTenant(
      this.db,
      async (tx) =>
        (await tx.query<{ organization_id: string }>("SELECT organization_id FROM app_orgs_for_automation()"))
          .rows,
    );
    const total: RunResult = { organizations: 0, events: 0, notifications: 0, emails: 0, errors: 0 };
    for (const { organization_id } of orgs) {
      try {
        const r = await this.runForOrg(organization_id);
        total.organizations++;
        total.events += r.events;
        total.notifications += r.notifications;
        total.emails += r.emails;
        total.errors += r.errors;
      } catch {
        total.errors++;
      }
    }
    return total;
  }

  /** "Run now" for one organization (settings screen); needs org:manage. */
  async runNow(ctx: RequestContext) {
    await withTenant(this.db, ctx.orgId, async (tx) =>
      (await loadGrants(tx, ctx.memberId)).require("org:manage"),
    );
    return this.runForOrg(ctx.orgId);
  }

  async runForOrg(orgId: string) {
    const out = { events: 0, notifications: 0, emails: 0, errors: 0 };
    const add = (r: { notifications: number; emails: number }) => {
      out.notifications += r.notifications;
      out.emails += r.emails;
    };
    // Events: one transaction per batch, one savepoint per event; a failing event is recorded as
    // handled (and counted) so that it cannot block the ones after it.
    for (;;) {
      const batch = await withTenant(this.db, orgId, async (tx) => {
        const settings = await loadSettings(tx);
        const { rows } = await tx.query(
          `SELECT e.id, e.event_type, e.subject_id, e.actor_id, e.payload, e.occurred_at
             FROM outbox_events e
            WHERE e.event_type = ANY($1)
              AND NOT EXISTS (SELECT 1 FROM outbox_consumptions c WHERE c.consumer = $2 AND c.event_id = e.id)
            ORDER BY e.occurred_at, e.id LIMIT $3
            FOR UPDATE OF e SKIP LOCKED`,
          [Object.keys(EVENT_RULES), CONSUMER, EVENT_BATCH],
        );
        const now = this.clock.now();
        for (const e of rows) {
          await tx.query("SAVEPOINT ev");
          try {
            const rule = EVENT_RULES[e.event_type]!;
            const fresh =
              now.getTime() - new Date(e.occurred_at).getTime() <= EVENT_MAX_AGE_HOURS * 3_600_000;
            if (fresh && settings.get(rule)!.enabled)
              add(await this.onEvent(tx, rule, e, settings.get(rule)!));
            await tx.query("RELEASE SAVEPOINT ev");
          } catch {
            await tx.query("ROLLBACK TO SAVEPOINT ev");
            out.errors++;
          }
          await tx.query(
            "INSERT INTO outbox_consumptions (organization_id, consumer, event_id, processed_at) VALUES (app_current_org(), $1, $2, $3)",
            [CONSUMER, e.id, now],
          );
        }
        return rows.length;
      });
      out.events += batch;
      if (batch < EVENT_BATCH) break;
    }
    // Scheduled rules: each in its own transaction.
    const scheduled: [
      RuleKey,
      (tx: Tx, s: RuleSetting) => Promise<{ notifications: number; emails: number }>,
    ][] = [
      ["follow_up_due", (tx, s) => this.followUps(tx, s)],
      ["stale_deal", (tx, s) => this.staleDeals(tx, s)],
      ["quotation_expiring", (tx, s) => this.quotationsExpiring(tx, s)],
      ["invoice_overdue", (tx, s) => this.overdueInvoices(tx, s)],
      ["customer_inactive", (tx, s) => this.inactiveCustomers(tx, s)],
    ];
    for (const [key, fn] of scheduled) {
      try {
        add(
          await withTenant(this.db, orgId, async (tx) => {
            const s = (await loadSettings(tx)).get(key)!;
            return s.enabled ? fn(tx, s) : { notifications: 0, emails: 0 };
          }),
        );
      } catch {
        out.errors++;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ delivery
  /** Insert one notification per recipient (skipping duplicates and the actor); queue email copies. */
  private async notify(
    tx: Tx,
    rule: RuleKey,
    setting: RuleSetting,
    memberIds: (string | null | undefined)[],
    n: Notice,
    actorUserId: string | null = null,
  ) {
    const ids = [...new Set(memberIds.filter((m): m is string => !!m))];
    if (!ids.length) return { notifications: 0, emails: 0 };
    const { rows: people } = await tx.query<{ id: string; user_id: string; email: string }>(
      `SELECT m.id, m.user_id, u.email FROM organization_members m JOIN users u ON u.id = m.user_id
        WHERE m.id = ANY($1) AND m.status = 'active'`,
      [ids],
    );
    let notifications = 0;
    let emails = 0;
    const now = this.clock.now();
    for (const p of people) {
      if (actorUserId && p.user_id === actorUserId) continue; // nobody is told about their own action
      const email = setting.email && !!p.email;
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO notifications (id, organization_id, recipient_member_id, rule_key, title, body, link_path,
           subject_type, subject_id, dedupe_key, emailed, created_at)
         VALUES ($1, app_current_org(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (organization_id, recipient_member_id, dedupe_key) DO NOTHING RETURNING id`,
        [
          newId(),
          p.id,
          rule,
          n.title.slice(0, 200),
          n.body.slice(0, 2000),
          n.link,
          n.subjectType,
          n.subjectId,
          n.dedupe,
          email,
          now,
        ],
      );
      if (!rows[0]) continue;
      notifications++;
      if (email) {
        const { rows: org } = await tx.query<{ id: string }>("SELECT app_current_org() AS id");
        await queueEmail(tx, org[0]!.id, {
          to: [p.email],
          subject: n.title,
          body: [
            n.body,
            n.link ? `Open in VEYRA Sales: ${this.webUrl}${n.link}` : "",
            `You get this email because "${RULES[rule].title}" emails are on in your organization's automation settings.`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          relatedType: "notification",
          relatedId: rows[0].id,
          userId: null,
        });
        emails++;
      }
    }
    return { notifications, emails };
  }

  // ------------------------------------------------------------------ event rules
  private async onEvent(
    tx: Tx,
    rule: RuleKey,
    e: {
      id: string;
      event_type: string;
      subject_id: string;
      actor_id: string | null;
      payload: Record<string, unknown>;
    },
    s: RuleSetting,
  ) {
    const dedupe = `event:${e.id}`;
    const actor = e.actor_id;
    switch (e.event_type) {
      case "lead.created":
      case "lead.assigned": {
        const { rows } = await tx.query(
          `SELECT id, number, owner_member_id, trim(concat_ws(' ', first_name, last_name)) AS name, company_name
             FROM leads WHERE id = $1`,
          [e.subject_id],
        );
        const l = rows[0];
        if (!l) return none;
        return this.notify(
          tx,
          rule,
          s,
          [l.owner_member_id],
          {
            title: `Lead assigned to you: ${l.name || l.number}`,
            body: [l.number, l.company_name].filter(Boolean).join(" · "),
            link: `/leads/${l.id}`,
            subjectType: "lead",
            subjectId: l.id,
            dedupe,
          },
          actor,
        );
      }
      case "deal.assigned": {
        const d = await this.deal(tx, e.subject_id);
        if (!d) return none;
        return this.notify(
          tx,
          rule,
          s,
          [d.owner_member_id],
          {
            title: `Deal assigned to you: ${d.name}`,
            body: `${d.number} · ${d.company ?? "No company"} · ${formatAmountWithCode(d.value, d.currency)}`,
            link: `/deals/${d.id}`,
            subjectType: "deal",
            subjectId: d.id,
            dedupe,
          },
          actor,
        );
      }
      case "deal.won":
      case "deal.lost": {
        const d = await this.deal(tx, e.subject_id);
        if (!d) return none;
        const { rows: managers } = await tx.query<{ member_id: string }>(
          `SELECT DISTINCT mgr.member_id FROM team_members mine
             JOIN team_members mgr ON mgr.team_id = mine.team_id AND mgr.is_manager
            WHERE mine.member_id = $1`,
          [d.owner_member_id],
        );
        const won = e.event_type === "deal.won";
        return this.notify(
          tx,
          rule,
          s,
          [d.owner_member_id, ...managers.map((m) => m.member_id)],
          {
            title: `Deal ${won ? "won" : "lost"}: ${d.name}`,
            body: `${d.number} · ${d.company ?? "No company"} · ${formatAmountWithCode(d.value, d.currency)} · owner ${d.owner}${
              !won && e.payload.lost_reason ? ` · reason: ${String(e.payload.lost_reason)}` : ""
            }`,
            link: `/deals/${d.id}`,
            subjectType: "deal",
            subjectId: d.id,
            dedupe,
          },
          actor,
        );
      }
      case "quotation.accepted":
      case "quotation.rejected": {
        const { rows } = await tx.query(
          `SELECT q.id, q.number, q.owner_member_id, co.name AS company, v.currency, v.grand_total::text AS total
             FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
             JOIN companies co ON co.id = q.company_id WHERE q.id = $1`,
          [e.subject_id],
        );
        const q = rows[0];
        if (!q) return none;
        const accepted = e.event_type === "quotation.accepted";
        return this.notify(
          tx,
          rule,
          s,
          [q.owner_member_id],
          {
            title: `Quotation ${accepted ? "accepted" : "declined"}: ${q.number}`,
            body: `${q.company} · ${formatAmountWithCode(q.total, q.currency)}`,
            link: `/quotations/${q.id}`,
            subjectType: "quotation",
            subjectId: q.id,
            dedupe,
          },
          actor,
        );
      }
      case "payment.recorded":
      case "payment.online_succeeded": {
        const { rows } = await tx.query(
          `SELECT i.id, i.number, i.owner_member_id, i.balance_due::text AS balance, a.amount::text AS amount,
                  p.currency, p.number AS receipt, co.name AS company
             FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id
             JOIN payments p ON p.id = a.payment_id JOIN companies co ON co.id = p.company_id
            WHERE a.payment_id = $1 AND a.reversed_at IS NULL ORDER BY i.number`,
          [e.subject_id],
        );
        const r = { notifications: 0, emails: 0 };
        for (const a of rows) {
          const x = await this.notify(
            tx,
            rule,
            s,
            [a.owner_member_id],
            {
              title: `Payment received for ${a.number}`,
              body: `${a.company} paid ${formatAmountWithCode(a.amount, a.currency)}${
                e.event_type === "payment.online_succeeded" ? " online" : ""
              } (${a.receipt}). Balance now ${formatAmountWithCode(a.balance, a.currency)}.`,
              link: `/invoices/${a.id}`,
              subjectType: "invoice",
              subjectId: a.id,
              dedupe: `${dedupe}:${a.id}`,
            },
            actor,
          );
          r.notifications += x.notifications;
          r.emails += x.emails;
        }
        return r;
      }
    }
    return none;
  }

  private async deal(tx: Tx, id: string) {
    const { rows } = await tx.query(
      `SELECT d.id, d.number, d.name, d.owner_member_id, d.value::text AS value, d.currency, co.name AS company, u.name AS owner
         FROM deals d LEFT JOIN companies co ON co.id = d.company_id
         JOIN organization_members m ON m.id = d.owner_member_id JOIN users u ON u.id = m.user_id
        WHERE d.id = $1`,
      [id],
    );
    return rows[0] as
      | {
          id: string;
          number: string;
          name: string;
          owner_member_id: string;
          value: string;
          currency: string;
          company: string | null;
          owner: string;
        }
      | undefined;
  }

  // ------------------------------------------------------------------ scheduled rules
  private async many(tx: Tx, rule: RuleKey, s: RuleSetting, items: { to: string; n: Notice }[]) {
    const r = { notifications: 0, emails: 0 };
    for (const it of items) {
      const x = await this.notify(tx, rule, s, [it.to], it.n);
      r.notifications += x.notifications;
      r.emails += x.emails;
    }
    return r;
  }

  private async followUps(tx: Tx, s: RuleSetting) {
    const now = this.clock.now();
    const { rows } = await tx.query(
      `SELECT a.id, a.type, a.title, a.assigned_member_id, coalesce(a.reminder_at, a.due_at) AS at, a.due_at,
              to_char(a.due_at AT TIME ZONE o.timezone, 'DD Mon YYYY HH24:MI') AS due_local,
              a.lead_id, a.deal_id, a.company_id, a.contact_id
         FROM activities a JOIN organizations o ON o.id = a.organization_id
        WHERE a.status = 'open' AND a.type <> 'note' AND coalesce(a.reminder_at, a.due_at) <= $1
          AND coalesce(a.reminder_at, a.due_at) > $2
        ORDER BY 5 LIMIT 1000`,
      [now, new Date(now.getTime() - FOLLOW_UP_LOOKBACK_DAYS * DAY_MS)],
    );
    return this.many(
      tx,
      "follow_up_due",
      s,
      rows.map((a) => ({
        to: a.assigned_member_id,
        n: {
          title: `${a.due_at && new Date(a.due_at) < now ? "Overdue" : "Reminder"}: ${a.title}`,
          body: `${a.type === "follow_up" ? "Follow-up" : a.type.charAt(0).toUpperCase() + a.type.slice(1)} ${
            a.due_local ? `due ${a.due_local}` : "with no due time"
          }.`,
          link: a.deal_id
            ? `/deals/${a.deal_id}`
            : a.lead_id
              ? `/leads/${a.lead_id}`
              : a.company_id
                ? `/companies/${a.company_id}`
                : `/contacts/${a.contact_id}`,
          subjectType: "activity",
          subjectId: a.id,
          dedupe: `follow_up:${a.id}:${new Date(a.at).toISOString()}`,
        },
      })),
    );
  }

  private async staleDeals(tx: Tx, s: RuleSetting) {
    const days = s.days!;
    const since = new Date(this.clock.now().getTime() - days * DAY_MS);
    const { rows } = await tx.query(
      `SELECT d.id, d.number, d.name, d.owner_member_id, d.value::text AS value, d.currency,
              greatest(d.stage_entered_at, (SELECT max(greatest(a.created_at, coalesce(a.completed_at, a.created_at)))
                                              FROM activities a WHERE a.deal_id = d.id)) AS last_touch
         FROM deals d
        WHERE d.status = 'open' AND d.archived_at IS NULL AND d.stage_entered_at < $1
          AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.deal_id = d.id AND (a.created_at >= $1 OR a.completed_at >= $1))
        LIMIT 1000`,
      [since],
    );
    return this.many(
      tx,
      "stale_deal",
      s,
      rows.map((d) => ({
        to: d.owner_member_id,
        n: {
          title: `Deal going quiet: ${d.name}`,
          body: `${d.number} · ${formatAmountWithCode(d.value, d.currency)} · no activity or stage change for ${days} days. Plan the next step.`,
          link: `/deals/${d.id}`,
          subjectType: "deal",
          subjectId: d.id,
          // A new spell of silence (after new activity) notifies again; the same spell does not.
          dedupe: `stale_deal:${d.id}:${new Date(d.last_touch).toISOString()}`,
        },
      })),
    );
  }

  private async quotationsExpiring(tx: Tx, s: RuleSetting) {
    const today = await orgToday(tx, this.clock.now());
    const { rows } = await tx.query(
      `SELECT q.id, q.number, q.owner_member_id, co.name AS company, v.currency, v.grand_total::text AS total,
              v.valid_until::text AS valid_until, v.valid_until < $1::date AS expired
         FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
         JOIN companies co ON co.id = q.company_id
        WHERE q.status = 'sent'
          AND v.valid_until BETWEEN $1::date - $3::int AND $1::date + $2::int
        LIMIT 1000`,
      [today, s.days, EXPIRED_QUOTE_LOOKBACK_DAYS],
    );
    return this.many(
      tx,
      "quotation_expiring",
      s,
      rows.map((q) => ({
        to: q.owner_member_id,
        n: {
          title: q.expired
            ? `Quotation expired without an answer: ${q.number}`
            : `Quotation expires soon: ${q.number}`,
          body: `${q.company} · ${formatAmountWithCode(q.total, q.currency)} · valid until ${q.valid_until}. ${
            q.expired ? "Send a revised quotation or close it." : "Follow up before it lapses."
          }`,
          link: `/quotations/${q.id}`,
          subjectType: "quotation",
          subjectId: q.id,
          dedupe: `quotation_${q.expired ? "expired" : "expiring"}:${q.id}:${q.valid_until}`,
        },
      })),
    );
  }

  private async overdueInvoices(tx: Tx, s: RuleSetting) {
    const today = await orgToday(tx, this.clock.now());
    const { rows } = await tx.query(
      `SELECT i.id, i.number, i.owner_member_id, co.name AS company, i.currency, i.balance_due::text AS balance,
              i.due_date::text AS due_date
         FROM invoices i JOIN companies co ON co.id = i.company_id
        WHERE i.status IN ('issued','partially_paid') AND i.balance_due > 0 AND i.due_date < $1::date
        LIMIT 1000`,
      [today],
    );
    return this.many(
      tx,
      "invoice_overdue",
      s,
      rows.map((i) => ({
        to: i.owner_member_id,
        n: {
          title: `Invoice overdue: ${i.number}`,
          body: `${i.company} owes ${formatAmountWithCode(i.balance, i.currency)}, due ${i.due_date}.`,
          link: `/invoices/${i.id}`,
          subjectType: "invoice",
          subjectId: i.id,
          dedupe: `invoice_overdue:${i.id}:${i.due_date}`,
        },
      })),
    );
  }

  private async inactiveCustomers(tx: Tx, s: RuleSetting) {
    const days = s.days!;
    const now = this.clock.now();
    const today = await orgToday(tx, now);
    const { rows } = await tx.query(
      `SELECT * FROM (
         SELECT c.id, c.name, c.owner_member_id,
                greatest(c.created_at,
                         (SELECT max(greatest(a.created_at, coalesce(a.completed_at, a.created_at))) FROM activities a
                           WHERE a.company_id = c.id OR a.deal_id IN (SELECT d.id FROM deals d WHERE d.company_id = c.id)),
                         (SELECT max(i.issue_date)::timestamptz FROM invoices i WHERE i.company_id = c.id AND i.status NOT IN ('draft','void')),
                         (SELECT max(p.payment_date)::timestamptz FROM payments p WHERE p.company_id = c.id AND p.status = 'completed')
                ) AS last_touch
           FROM companies c WHERE c.account_type = 'customer' AND c.archived_at IS NULL) x
        WHERE x.last_touch < $1 LIMIT 1000`,
      [new Date(now.getTime() - days * DAY_MS)],
    );
    return this.many(
      tx,
      "customer_inactive",
      s,
      rows.map((c) => ({
        to: c.owner_member_id,
        n: {
          title: `Customer gone quiet: ${c.name}`,
          body: `No activity, invoice or payment for more than ${days} days (as of ${today}). A check-in call may help.`,
          link: `/companies/${c.id}`,
          subjectType: "company",
          subjectId: c.id,
          dedupe: `customer_inactive:${c.id}:${new Date(c.last_touch).toISOString().slice(0, 10)}`,
        },
      })),
    );
  }
}

const none = { notifications: 0, emails: 0 };

async function loadSettings(tx: Tx): Promise<Map<RuleKey, RuleSetting>> {
  const { rows } = await tx.query<{
    rule_key: string;
    enabled: boolean;
    email: boolean;
    days: number | null;
  }>("SELECT rule_key, enabled, email, days FROM automation_rules");
  const stored = new Map(rows.map((r) => [r.rule_key, r]));
  return new Map(
    RULE_KEYS.map((key) => {
      const def: RuleDefinition = RULES[key];
      const row = stored.get(key);
      const defDays = def.days?.default ?? null;
      return [
        key,
        {
          key,
          enabled: row?.enabled ?? def.enabledByDefault,
          email: row?.email ?? false,
          days: defDays === null ? null : (row?.days ?? defDays),
        },
      ];
    }),
  );
}
