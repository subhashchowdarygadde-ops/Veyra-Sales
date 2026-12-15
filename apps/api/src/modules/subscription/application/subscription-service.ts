import { Decimal, getCurrency } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import { actorUserId, systemContext, type RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { orgToday } from "../../catalogue/index.js";
import {
  billingEmailFor,
  createInvoiceShareLink,
  formatAmountWithCode,
  loadInvoice,
  orgDisplayName,
  publicInvoiceUrl,
  queueEmail,
  type InvoiceService,
} from "../../billing/index.js";
import {
  assertAssignableOwner,
  assertReadable,
  assertWritable,
  cursorFilter,
  decodeCursor,
  likePattern,
  ownerFilter,
  ownersFor,
  toPage,
} from "../../crm/index.js";
import { loadGrants, type Grants } from "../../organization/index.js";
import {
  addDays,
  addIntervals,
  describeFrequency,
  formatPeriod,
  lineNet,
  periodOf,
  prorationLines,
  remainingShare,
  type Frequency,
  type IntervalUnit,
  type RecurringItem,
} from "../domain/schedule.js";

/**
 * Recurring billing (spec Module J, ADR-0008).
 *
 * A **schedule** repeats an invoice: same lines every N days/weeks/months/years from a start date,
 * until an end date or a number of invoices.
 *
 *   active ⇄ paused        active → completed (end date or count reached)        any live → cancelled
 *
 * A **subscription** is a contract: a customer on a plan (or its own lines), optionally with a
 * trial and a term that renews or expires, prorated increases, cancellation now or at period end,
 * and failed-payment handling.
 *
 *   trialing → active ⇄ past_due        active/past_due ⇄ paused
 *   active → expired (term ended, no renewal)        any live → cancelled (now, or at period end)
 *
 * Both bill in advance: the invoice for a period is raised on the period's first day by the
 * background job (or "bill now"), as an ordinary invoice through the invoice service, issued
 * automatically unless the organization reviews drafts first. A period is invoiced at most once
 * (unique index on subscription_invoices), and each subscription is processed under a row lock.
 */
export interface PlanInput {
  name?: string;
  description?: string | null;
  currency?: string;
  interval_unit?: IntervalUnit;
  interval_count?: number;
  trial_days?: number;
  items?: RecurringItem[];
  status?: "active" | "archived";
}

export interface SubscriptionInput {
  kind: "schedule" | "subscription";
  name?: string;
  company_id: string;
  contact_id?: string | null;
  owner_member_id?: string;
  plan_id?: string | null;
  currency?: string;
  prices_include_tax?: boolean;
  items?: RecurringItem[];
  interval_unit?: IntervalUnit;
  interval_count?: number;
  start_date?: string;
  end_date?: string | null;
  max_occurrences?: number | null;
  trial_days?: number;
  term_periods?: number | null;
  auto_renew?: boolean;
  auto_issue?: boolean;
  auto_email?: boolean;
  email_to?: string[] | null;
  payment_terms_days?: number | null;
  dunning_retry_days?: number[];
  dunning_final_action?: "none" | "pause" | "cancel";
  notes?: string | null;
}

export type SubscriptionPatch = Partial<
  Pick<
    SubscriptionInput,
    | "name"
    | "contact_id"
    | "owner_member_id"
    | "end_date"
    | "max_occurrences"
    | "auto_renew"
    | "auto_issue"
    | "auto_email"
    | "email_to"
    | "payment_terms_days"
    | "dunning_retry_days"
    | "dunning_final_action"
    | "notes"
  >
>;

export interface SubscriptionListQuery {
  kind?: "schedule" | "subscription";
  status?: string;
  company_id?: string;
  q?: string;
  limit: number;
  cursor?: string;
}

interface PlanRow {
  id: string;
  name: string;
  description: string | null;
  currency: string;
  interval_unit: IntervalUnit;
  interval_count: number;
  trial_days: number;
  items: RecurringItem[];
  status: "active" | "archived";
  live_subscriptions?: number;
  created_at: Date;
  updated_at: Date;
}
type PlanView = PlanRow & { frequency_label: string; amount_before_tax: string };

interface Row {
  id: string;
  name: string;
  company_name: string;
  plan_id: string | null;
  plan_name: string | null;
  prices_include_tax: boolean;
  start_date: string;
  end_date: string | null;
  max_occurrences: number | null;
  occurrences: number;
  trial_end: string | null;
  term_periods: number | null;
  term_end: string | null;
  auto_renew: boolean;
  renewals: number;
  auto_issue: boolean;
  auto_email: boolean;
  email_to: string[] | null;
  payment_terms_days: number | null;
  dunning_retry_days: number[];
  dunning_final_action: "none" | "pause" | "cancel";
  past_due_since: string | null;
  paused_at: Date | null;
  resume_on: string | null;
  cancel_at_period_end: boolean;
  cancel_reason: string | null;
  ended_at: Date | null;
  last_error: string | null;
  last_error_at: Date | null;
  notes: string | null;
  updated_at: Date;
  kind: "schedule" | "subscription";
  status: string;
  items: RecurringItem[];
  pending_items: RecurringItem[] | null;
  interval_unit: IntervalUnit;
  interval_count: number;
  billing_anchor: string;
  period_index: number;
  next_billing_date: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  owner_member_id: string;
  company_id: string;
  contact_id: string | null;
  currency: string;
  created_at: Date;
}

/** Days after the final payment request before the final action (pause or cancel) is taken. */
export const DUNNING_GRACE_DAYS = 7;
/** Most billing periods caught up for one subscription in one run (after downtime). */
const MAX_PERIODS_PER_RUN = 24;
const LIVE = ["trialing", "active", "past_due"];
const ENDED = ["cancelled", "expired", "completed"];

const DATE_COLUMNS = [
  "start_date",
  "end_date",
  "trial_end",
  "billing_anchor",
  "next_billing_date",
  "current_period_start",
  "current_period_end",
  "term_end",
  "past_due_since",
  "resume_on",
];
const SELECT = `s.*, ${DATE_COLUMNS.map((c) => `s.${c}::text AS ${c}`).join(", ")},
  c.name AS company_name, p.name AS plan_name`;
const FROM = `subscriptions s JOIN companies c ON c.id = s.company_id LEFT JOIN subscription_plans p ON p.id = s.plan_id`;

const freq = (r: { interval_unit: IntervalUnit; interval_count: number }): Frequency => ({
  unit: r.interval_unit,
  count: r.interval_count,
});

function invalidState(message: string) {
  return new AppError("invalid_state_transition", message);
}

export class SubscriptionService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly invoices: InvoiceService,
    private readonly webPublicUrl: string,
  ) {}

  // ------------------------------------------------------------------ plans

  async listPlans(ctx: RequestContext, query: { status?: "active" | "archived" }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      if (!grants.has("product:read")) grants.require("invoice:read");
      const { rows } = await tx.query(
        `SELECT p.*, (SELECT count(*)::int FROM subscriptions s WHERE s.plan_id = p.id AND s.status IN ('trialing','active','past_due','paused')) AS live_subscriptions
           FROM subscription_plans p WHERE ($1::text IS NULL OR p.status = $1) ORDER BY lower(p.name)`,
        [query.status ?? null],
      );
      return rows.map((p) => this.planView(p));
    });
  }

  private planView(p: PlanRow): PlanView {
    return {
      ...p,
      frequency_label: describeFrequency(freq(p)),
      amount_before_tax: this.amountBeforeTax(p.items, p.currency),
    };
  }

  /** Sum of the lines before tax, per period (the invoice adds tax by the customer's treatment). */
  private amountBeforeTax(items: RecurringItem[], currency: string) {
    return items
      .reduce((a, i) => a.plus(lineNet(i, currency)), new Decimal(0))
      .toFixed(getCurrency(currency).minorUnits);
  }

  async createPlan(
    ctx: RequestContext,
    input: Required<Pick<PlanInput, "name" | "currency" | "interval_unit" | "interval_count" | "items">> &
      PlanInput,
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:write");
      await this.assertItems(tx, input.items);
      const id = newId();
      try {
        await tx.query(
          `INSERT INTO subscription_plans (id, organization_id, name, description, currency, interval_unit, interval_count,
             trial_days, items, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
          [
            id,
            ctx.orgId,
            input.name.trim(),
            input.description ?? null,
            input.currency,
            input.interval_unit,
            input.interval_count,
            input.trial_days ?? 0,
            JSON.stringify(input.items),
            actorUserId(ctx),
          ],
        );
      } catch (err) {
        if (isUniqueViolation(err, "subscription_plans_name_uniq")) throw this.planNameTaken();
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "subscription_plan.created",
        entityType: "subscription_plan",
        entityId: id,
        changes: {
          name: input.name,
          currency: input.currency,
          interval: `${input.interval_count} ${input.interval_unit}`,
        },
      });
      return this.loadPlan(tx, id);
    });
  }

  private planNameTaken() {
    return validation("A plan with this name already exists", [
      { field: "name", code: "duplicate", message: "Choose another name" },
    ]);
  }

  async updatePlan(ctx: RequestContext, id: string, patch: PlanInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("product:write");
      const plan = await this.loadPlan(tx, id, true);
      // Currency and frequency define the contract: a different one is a new plan.
      for (const k of ["currency", "interval_unit", "interval_count"] as const)
        if (patch[k] !== undefined && patch[k] !== plan[k])
          throw validation("Create a new plan to change its currency or frequency", [
            { field: k, code: "immutable", message: "Create a new plan instead" },
          ]);
      if (patch.items) await this.assertItems(tx, patch.items);
      const sets: string[] = [];
      const params: unknown[] = [id];
      const changes: Record<string, unknown> = {};
      const set = (col: string, value: unknown, json = false) => {
        params.push(json ? JSON.stringify(value) : value);
        sets.push(`${col} = $${params.length}`);
        changes[col] = value;
      };
      if (patch.name !== undefined) set("name", patch.name.trim());
      if (patch.description !== undefined) set("description", patch.description);
      if (patch.trial_days !== undefined) set("trial_days", patch.trial_days);
      if (patch.items !== undefined) set("items", patch.items, true);
      if (patch.status !== undefined) set("status", patch.status);
      if (!sets.length) return this.planView(plan);
      params.push(actorUserId(ctx));
      sets.push(`updated_by = $${params.length}`);
      try {
        await tx.query(`UPDATE subscription_plans SET ${sets.join(", ")} WHERE id = $1`, params);
      } catch (err) {
        if (isUniqueViolation(err, "subscription_plans_name_uniq")) throw this.planNameTaken();
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: patch.status === "archived" ? "subscription_plan.archived" : "subscription_plan.updated",
        entityType: "subscription_plan",
        entityId: id,
        changes,
      });
      return this.loadPlan(tx, id);
    });
  }

  private async loadPlan(tx: Tx, id: string, lock = false) {
    const { rows } = await tx.query(
      `SELECT * FROM subscription_plans WHERE id = $1${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
    if (!rows[0]) throw notFound("Plan");
    return this.planView(rows[0]);
  }

  /** Tax categories must exist and be in use; products, when given, must exist. */
  private async assertItems(tx: Tx, items: RecurringItem[]) {
    const cats = [...new Set(items.map((i) => i.tax_category_id))];
    const { rows } = await tx.query<{ id: string }>(
      "SELECT id FROM tax_categories WHERE id = ANY($1::uuid[]) AND archived_at IS NULL",
      [cats],
    );
    const ok = new Set(rows.map((r) => r.id));
    const bad = items.findIndex((i) => !ok.has(i.tax_category_id));
    if (bad >= 0)
      throw validation("Choose a tax category for every line", [
        { field: `items.${bad}.tax_category_id`, code: "not_found", message: "Choose a tax category" },
      ]);
    const products = [...new Set(items.map((i) => i.product_id).filter((p): p is string => !!p))];
    if (products.length) {
      const { rows: found } = await tx.query<{ id: string }>(
        "SELECT id FROM products WHERE id = ANY($1::uuid[])",
        [products],
      );
      const have = new Set(found.map((r) => r.id));
      const missing = items.findIndex((i) => i.product_id && !have.has(i.product_id));
      if (missing >= 0)
        throw validation("Product not found", [
          { field: `items.${missing}.product_id`, code: "not_found", message: "Choose a product" },
        ]);
    }
  }

  // ------------------------------------------------------------------ reading

  private async readable(tx: Tx, ctx: RequestContext, id: string, lock = false) {
    const grants = await loadGrants(tx, ctx.memberId);
    const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
    const sub = await this.load(tx, id, lock);
    assertReadable(owners, sub.owner_member_id, "Subscription");
    return { grants, sub };
  }

  private async writable(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    permission: "invoice:write" | "invoice:issue" = "invoice:write",
  ) {
    const r = await this.readable(tx, ctx, id, true);
    await assertWritable(tx, r.grants, ctx.memberId, permission, r.sub.owner_member_id);
    return r;
  }

  private async load(tx: Tx, id: string, lock = false): Promise<Row> {
    const { rows } = await tx.query<Row>(
      `SELECT ${SELECT} FROM ${FROM} WHERE s.id = $1${lock ? " FOR UPDATE OF s" : ""}`,
      [id],
    );
    if (!rows[0]) throw notFound("Subscription");
    return rows[0];
  }

  private view(s: Row) {
    return {
      id: s.id,
      kind: s.kind,
      status: s.status,
      name: s.name,
      company_id: s.company_id,
      company_name: s.company_name,
      contact_id: s.contact_id,
      owner_member_id: s.owner_member_id,
      plan_id: s.plan_id,
      plan_name: s.plan_name,
      currency: s.currency,
      prices_include_tax: s.prices_include_tax,
      items: s.items,
      pending_items: s.pending_items,
      interval_unit: s.interval_unit,
      interval_count: s.interval_count,
      frequency_label: describeFrequency(freq(s)),
      amount_before_tax: this.amountBeforeTax(s.items, s.currency),
      start_date: s.start_date,
      end_date: s.end_date,
      max_occurrences: s.max_occurrences,
      occurrences: s.occurrences,
      trial_end: s.trial_end,
      current_period_start: s.current_period_start,
      current_period_end: s.current_period_end,
      next_billing_date: s.next_billing_date,
      term_periods: s.term_periods,
      term_end: s.term_end,
      auto_renew: s.auto_renew,
      renewals: s.renewals,
      auto_issue: s.auto_issue,
      auto_email: s.auto_email,
      email_to: s.email_to,
      payment_terms_days: s.payment_terms_days,
      dunning_retry_days: s.dunning_retry_days,
      dunning_final_action: s.dunning_final_action,
      past_due_since: s.past_due_since,
      paused_at: s.paused_at,
      resume_on: s.resume_on,
      cancel_at_period_end: s.cancel_at_period_end,
      cancel_reason: s.cancel_reason,
      ended_at: s.ended_at,
      last_error: s.last_error,
      last_error_at: s.last_error_at,
      notes: s.notes,
      created_at: s.created_at,
      updated_at: s.updated_at,
    };
  }

  async list(ctx: RequestContext, query: SubscriptionListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "invoice:read");
      const params: unknown[] = [];
      const where = [
        ownerFilter(owners, "s.owner_member_id", params),
        cursorFilter(decodeCursor(query.cursor), "s", params),
      ];
      if (query.kind) {
        params.push(query.kind);
        where.push(`s.kind = $${params.length}`);
      }
      if (query.status === "live") where.push(`s.status IN ('trialing','active','past_due','paused')`);
      else if (query.status) {
        params.push(query.status);
        where.push(`s.status = $${params.length}`);
      }
      if (query.company_id) {
        params.push(query.company_id);
        where.push(`s.company_id = $${params.length}`);
      }
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(`(s.name ILIKE $${params.length} OR c.name ILIKE $${params.length})`);
      }
      params.push(query.limit + 1);
      const { rows } = await tx.query<Row>(
        `SELECT ${SELECT} FROM ${FROM} WHERE ${where.join(" AND ")} ORDER BY s.created_at DESC, s.id DESC LIMIT $${params.length}`,
        params,
      );
      const page = toPage(rows, query.limit);
      return { ...page, items: (page.items as Row[]).map((s) => this.view(s)) };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub } = await this.readable(tx, ctx, id);
      return this.detail(tx, sub);
    });
  }

  private async detail(tx: Tx, sub: Row) {
    const today = await orgToday(tx, this.clock.now());
    const { rows: invoices } = await tx.query(
      `SELECT si.kind, si.period_start::text AS period_start, si.period_end::text AS period_end, i.id AS invoice_id,
              i.number, i.status, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.grand_total,
              i.balance_due, i.currency,
              (i.status IN ('issued','partially_paid') AND i.balance_due > 0 AND i.due_date < $2::date) AS is_overdue
         FROM subscription_invoices si JOIN invoices i ON i.id = si.invoice_id
        WHERE si.subscription_id = $1 ORDER BY si.period_start DESC, si.created_at DESC`,
      [sub.id, today],
    );
    const { rows: events } = await tx.query(
      `SELECT e.id, e.event, e.note, e.data, e.actor_type, coalesce(u.name, 'VEYRA Sales') AS actor_name, e.occurred_at
         FROM subscription_events e LEFT JOIN users u ON u.id = e.actor_id
        WHERE e.subscription_id = $1 ORDER BY e.occurred_at DESC, e.id DESC LIMIT 200`,
      [sub.id],
    );
    const { rows: requests } = await tx.query(
      `SELECT d.invoice_id, d.attempt, d.sent_at, d.email_id FROM subscription_dunning d WHERE d.subscription_id = $1
        ORDER BY d.sent_at DESC`,
      [sub.id],
    );
    return {
      ...this.view(sub),
      upcoming: this.upcoming(sub),
      invoices,
      payment_requests: requests,
      events,
    };
  }

  /** The next billing dates (at most 3), as the job will see them. */
  private upcoming(sub: Row) {
    if (!LIVE.includes(sub.status) && sub.status !== "paused") return [];
    const out: { period_start: string; period_end: string; label: string }[] = [];
    for (let n = sub.period_index; out.length < 3; n++) {
      const p = periodOf(sub.billing_anchor, freq(sub), n);
      if (sub.kind === "schedule") {
        if (sub.end_date && p.start > sub.end_date) break;
        if (sub.max_occurrences && sub.occurrences + out.length >= sub.max_occurrences) break;
      }
      if (sub.cancel_at_period_end) break;
      if (sub.term_end && !sub.auto_renew && p.start >= sub.term_end) break;
      out.push({ period_start: p.start, period_end: p.end, label: formatPeriod(p.start, p.end) });
    }
    return out;
  }

  // ------------------------------------------------------------------ creating and changing

  async create(ctx: RequestContext, input: SubscriptionInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("invoice:write");
      if (input.auto_issue !== false) grants.require("invoice:issue");
      await this.assertCustomerVisible(tx, grants, ctx, input.company_id);
      const ownerId = input.owner_member_id ?? ctx.memberId;
      await assertAssignableOwner(tx, grants, ctx.memberId, "invoice:write", ownerId);
      if (input.contact_id) await this.assertContact(tx, input.company_id, input.contact_id);

      const today = await orgToday(tx, this.clock.now());
      let plan: PlanView | null = null;
      if (input.plan_id) {
        if (input.kind !== "subscription")
          throw validation("Plans are for subscriptions", [
            { field: "plan_id", code: "not_allowed", message: "A schedule has its own lines" },
          ]);
        plan = await this.loadPlan(tx, input.plan_id);
        if (plan.status !== "active")
          throw validation("This plan is archived", [
            { field: "plan_id", code: "archived", message: "Choose an active plan" },
          ]);
      }
      const items = input.items ?? (plan?.items as RecurringItem[] | undefined);
      const currency = input.currency ?? plan?.currency;
      const unit = input.interval_unit ?? plan?.interval_unit;
      const count = input.interval_count ?? plan?.interval_count;
      const missing = [
        !items?.length && "items",
        !currency && "currency",
        !unit && "interval_unit",
        !count && "interval_count",
      ].filter(Boolean) as string[];
      if (missing.length)
        throw validation(
          "Choose a plan, or give the lines, currency and frequency",
          missing.map((f) => ({ field: f, code: "required", message: "Required" })),
        );
      if (plan && currency !== plan.currency)
        throw validation("The currency must be the plan's", [
          { field: "currency", code: "plan_currency", message: `Use ${plan.currency}` },
        ]);
      await this.assertItems(tx, items!);

      const startDate = input.start_date ?? today;
      if (startDate < today)
        throw validation("The start date cannot be in the past", [
          {
            field: "start_date",
            code: "in_past",
            message: "Start today or later; record earlier periods as invoices",
          },
        ]);
      if (input.kind === "schedule" && (input.trial_days || input.term_periods))
        throw validation("Trials and terms are for subscriptions", [
          {
            field: input.trial_days ? "trial_days" : "term_periods",
            code: "not_allowed",
            message: "A schedule has no trial or term",
          },
        ]);
      if (input.kind === "subscription" && input.max_occurrences)
        throw validation("Use a term for subscriptions", [
          { field: "max_occurrences", code: "not_allowed", message: "Set a term instead" },
        ]);
      if (input.end_date && input.end_date < startDate)
        throw validation("The end date is before the start date", [
          { field: "end_date", code: "before_start", message: "Choose a later date" },
        ]);
      const trialDays = input.kind === "subscription" ? (input.trial_days ?? plan?.trial_days ?? 0) : 0;
      const trialEnd = trialDays > 0 ? addDays(startDate, trialDays) : null;
      const anchor = trialEnd ?? startDate;
      const f: Frequency = { unit: unit!, count: count! };
      const termEnd = input.term_periods ? addIntervals(anchor, f, input.term_periods) : null;
      if (input.auto_email && input.auto_issue === false)
        throw validation("Emailing needs automatic issuing", [
          {
            field: "auto_email",
            code: "needs_auto_issue",
            message: "Turn on automatic issuing to email invoices",
          },
        ]);

      // The lines must make a valid invoice for this customer today (tax categories, currency, exchange rate).
      const header = { company_id: input.company_id, contact_id: input.contact_id ?? null, currency };
      const preview = await this.invoices.previewInTx(tx, ctx, {
        ...header,
        prices_include_tax: input.prices_include_tax ?? false,
        items: items!,
      });

      const id = newId();
      const name = input.name?.trim() || plan?.name || `${describeFrequency(f)} billing`;
      await tx.query(
        `INSERT INTO subscriptions (id, organization_id, kind, status, name, company_id, contact_id, owner_member_id, plan_id,
           currency, prices_include_tax, items, interval_unit, interval_count, start_date, end_date, max_occurrences,
           trial_end, billing_anchor, next_billing_date, term_periods, auto_renew, term_end, auto_issue, auto_email,
           email_to, payment_terms_days, dunning_retry_days, dunning_final_action, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$30)`,
        [
          id,
          ctx.orgId,
          input.kind,
          trialEnd ? "trialing" : "active",
          name,
          input.company_id,
          input.contact_id ?? null,
          ownerId,
          plan?.id ?? null,
          preview.currency,
          input.prices_include_tax ?? false,
          JSON.stringify(items),
          unit,
          count,
          startDate,
          input.end_date ?? null,
          input.max_occurrences ?? null,
          trialEnd,
          anchor,
          input.term_periods ?? null,
          input.auto_renew ?? true,
          termEnd,
          input.auto_issue ?? true,
          input.auto_email ?? false,
          input.email_to?.length ? input.email_to : null,
          input.payment_terms_days ?? null,
          input.kind === "subscription" ? (input.dunning_retry_days ?? [1, 3, 7]) : [],
          input.kind === "subscription" ? (input.dunning_final_action ?? "none") : "none",
          input.notes ?? null,
          actorUserId(ctx),
        ],
      );
      await this.event(
        tx,
        ctx,
        id,
        "created",
        `${input.kind === "schedule" ? "Schedule" : "Subscription"} created: ${describeFrequency(f)}, first invoice on ${anchor}`,
        {
          amount_per_period: preview.totals.grandTotal,
        },
      );
      if (trialEnd) await this.event(tx, ctx, id, "trial_started", `Trial until ${addDays(trialEnd, -1)}`);
      await writeAudit(tx, ctx, {
        action: "subscription.created",
        entityType: "subscription",
        entityId: id,
        changes: {
          kind: input.kind,
          company_id: input.company_id,
          plan_id: plan?.id ?? null,
          start_date: startDate,
          trial_end: trialEnd,
        },
      });
      await enqueueEvent(tx, ctx, {
        type: "subscription.created",
        subjectType: "subscription",
        subjectId: id,
        data: {
          subscription_id: id,
          kind: input.kind,
          company_id: input.company_id,
          currency: preview.currency,
        },
      });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  private async assertCustomerVisible(tx: Tx, grants: Grants, ctx: RequestContext, companyId: string) {
    const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
    const { rows } = await tx.query("SELECT owner_member_id FROM companies WHERE id = $1", [companyId]);
    if (!rows[0] || !(owners === null || owners.includes(rows[0].owner_member_id)))
      throw validation("Customer not found", [
        { field: "company_id", code: "not_found", message: "Choose a customer" },
      ]);
  }

  private async assertContact(tx: Tx, companyId: string, contactId: string) {
    const { rows } = await tx.query("SELECT 1 FROM contacts WHERE id = $1 AND company_id = $2", [
      contactId,
      companyId,
    ]);
    if (!rows[0])
      throw validation("Choose a contact of this customer", [
        { field: "contact_id", code: "not_found", message: "Choose a contact of this customer" },
      ]);
  }

  async update(ctx: RequestContext, id: string, patch: SubscriptionPatch) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub, grants } = await this.writable(tx, ctx, id);
      if (ENDED.includes(sub.status)) throw invalidState(`This ${sub.kind} has ended`);
      if (patch.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "invoice:write", patch.owner_member_id);
      if (patch.contact_id) await this.assertContact(tx, sub.company_id, patch.contact_id);
      if ((patch.auto_issue ?? sub.auto_issue) && !sub.auto_issue) grants.require("invoice:issue");
      if (
        sub.kind === "schedule" &&
        (patch.dunning_retry_days || patch.dunning_final_action || patch.auto_renew !== undefined)
      )
        throw validation("Failed-payment handling and renewal are for subscriptions", [
          { field: "dunning_retry_days", code: "not_allowed", message: "Not available for schedules" },
        ]);
      if (sub.kind === "subscription" && patch.max_occurrences)
        throw validation("Use a term for subscriptions", [
          { field: "max_occurrences", code: "not_allowed", message: "Set a term instead" },
        ]);
      if (patch.end_date && patch.end_date < sub.start_date)
        throw validation("The end date is before the start date", [
          { field: "end_date", code: "before_start", message: "Choose a later date" },
        ]);
      const autoEmail = patch.auto_email ?? sub.auto_email;
      const autoIssue = patch.auto_issue ?? sub.auto_issue;
      if (autoEmail && !autoIssue)
        throw validation("Emailing needs automatic issuing", [
          {
            field: "auto_email",
            code: "needs_auto_issue",
            message: "Turn on automatic issuing to email invoices",
          },
        ]);
      const sets: string[] = [];
      const params: unknown[] = [id];
      const changes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        const value = k === "email_to" && Array.isArray(v) && v.length === 0 ? null : v;
        params.push(value);
        sets.push(`${k} = $${params.length}`);
        changes[k] = { from: sub[k as keyof Row], to: value };
      }
      if (!sets.length) return this.detail(tx, sub);
      params.push(actorUserId(ctx));
      sets.push(`updated_by = $${params.length}`);
      await tx.query(`UPDATE subscriptions SET ${sets.join(", ")} WHERE id = $1`, params);
      await this.event(tx, ctx, id, "updated", `Changed: ${Object.keys(changes).join(", ")}`);
      await writeAudit(tx, ctx, {
        action: "subscription.updated",
        entityType: "subscription",
        entityId: id,
        changes,
      });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  /**
   * Replace the lines. `proration: "now"` (subscriptions in a billed period): increases are invoiced
   * now for the rest of the current period and the new lines bill from the next period; decreases
   * are never refunded. `proration: "next_period"`: the new lines start with the next period.
   * Schedules always change from the next invoice.
   */
  async changeItems(
    ctx: RequestContext,
    id: string,
    input: { items: RecurringItem[]; proration?: "now" | "next_period" },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub, grants } = await this.writable(tx, ctx, id);
      if (ENDED.includes(sub.status)) throw invalidState(`This ${sub.kind} has ended`);
      await this.assertItems(tx, input.items);
      await this.invoices.previewInTx(tx, ctx, {
        company_id: sub.company_id,
        contact_id: sub.contact_id,
        currency: sub.currency,
        prices_include_tax: sub.prices_include_tax,
        items: input.items,
      });
      const today = await orgToday(tx, this.clock.now());
      const mode = sub.kind === "schedule" ? "next_period" : (input.proration ?? "now");
      const inPeriod =
        sub.current_period_start !== null &&
        sub.current_period_end !== null &&
        today < sub.current_period_end &&
        ["active", "past_due"].includes(sub.status);
      let prorationInvoice: string | null = null;
      if (mode === "now" && inPeriod) {
        grants.require("invoice:issue");
        const period = { start: sub.current_period_start!, end: sub.current_period_end! };
        const share = remainingShare(period, today);
        const lines = prorationLines(
          sub.items,
          input.items,
          sub.currency,
          share,
          formatPeriod(today, period.end),
        );
        if (lines.length) {
          prorationInvoice = await this.raiseInvoice(
            tx,
            ctx,
            sub,
            lines,
            { kind: "proration", start: today, end: period.end },
            `Proration for ${sub.name}`,
          );
          await this.event(
            tx,
            ctx,
            id,
            "proration_invoiced",
            `Increase invoiced for ${share.remaining} of ${share.total} days`,
            {
              invoice_id: prorationInvoice,
            },
          );
        }
        await tx.query(
          "UPDATE subscriptions SET items = $2, pending_items = NULL, updated_by = $3 WHERE id = $1",
          [id, JSON.stringify(input.items), actorUserId(ctx)],
        );
      } else if (sub.kind === "subscription" && sub.current_period_start !== null) {
        await tx.query("UPDATE subscriptions SET pending_items = $2, updated_by = $3 WHERE id = $1", [
          id,
          JSON.stringify(input.items),
          actorUserId(ctx),
        ]);
      } else {
        // Nothing billed yet (or a schedule): the next invoice uses the new lines.
        await tx.query(
          "UPDATE subscriptions SET items = $2, pending_items = NULL, updated_by = $3 WHERE id = $1",
          [id, JSON.stringify(input.items), actorUserId(ctx)],
        );
      }
      const effective = mode === "now" && inPeriod ? "now" : "from the next period";
      await this.event(tx, ctx, id, "items_changed", `Lines changed, effective ${effective}`, {
        before: sub.items,
        after: input.items,
      });
      await writeAudit(tx, ctx, {
        action: "subscription.items_changed",
        entityType: "subscription",
        entityId: id,
        changes: { effective, proration_invoice_id: prorationInvoice },
      });
      return { ...(await this.detail(tx, await this.load(tx, id))), proration_invoice_id: prorationInvoice };
    });
  }

  async pause(ctx: RequestContext, id: string, input: { resume_on?: string | null }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub } = await this.writable(tx, ctx, id);
      if (!["active", "past_due"].includes(sub.status))
        throw invalidState(
          sub.status === "trialing"
            ? "A trial cannot be paused; cancel it instead"
            : `A ${sub.status} ${sub.kind} cannot be paused`,
        );
      const today = await orgToday(tx, this.clock.now());
      if (input.resume_on && input.resume_on <= today)
        throw validation("Choose a resume date after today", [
          { field: "resume_on", code: "not_future", message: "Choose a later date" },
        ]);
      await tx.query(
        `UPDATE subscriptions SET status = 'paused', paused_at = $2, resume_on = $3, past_due_since = NULL, updated_by = $4 WHERE id = $1`,
        [id, this.clock.now(), input.resume_on ?? null, actorUserId(ctx)],
      );
      await this.event(tx, ctx, id, "paused", input.resume_on ? `Paused until ${input.resume_on}` : "Paused");
      await writeAudit(tx, ctx, {
        action: "subscription.paused",
        entityType: "subscription",
        entityId: id,
        changes: { resume_on: input.resume_on ?? null },
      });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  async resume(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub } = await this.writable(tx, ctx, id);
      if (sub.status !== "paused") throw invalidState(`Only a paused ${sub.kind} can be resumed`);
      await this.resumeTx(tx, ctx, sub, await orgToday(tx, this.clock.now()));
      await writeAudit(tx, ctx, {
        action: "subscription.resumed",
        entityType: "subscription",
        entityId: id,
        changes: {},
      });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  /**
   * Billing picks up where it stopped. If the period paid before the pause has not ended, nothing
   * changes; otherwise a new billing calendar starts today (periods while paused are not billed).
   */
  private async resumeTx(tx: Tx, ctx: RequestContext, sub: Row, today: string) {
    const restart = sub.next_billing_date! <= today;
    await tx.query(
      `UPDATE subscriptions SET status = 'active', paused_at = NULL, resume_on = NULL, updated_by = $2,
              billing_anchor = CASE WHEN $3 THEN $4::date ELSE billing_anchor END,
              period_index = CASE WHEN $3 THEN 0 ELSE period_index END,
              next_billing_date = CASE WHEN $3 THEN $4::date ELSE next_billing_date END
        WHERE id = $1`,
      [sub.id, actorUserId(ctx), restart, today],
    );
    await this.event(
      tx,
      ctx,
      sub.id,
      "resumed",
      restart ? `Resumed; billing restarts on ${today}` : `Resumed; next invoice on ${sub.next_billing_date}`,
    );
  }

  async cancel(ctx: RequestContext, id: string, input: { at_period_end?: boolean; reason?: string | null }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub } = await this.writable(tx, ctx, id);
      if (ENDED.includes(sub.status)) throw invalidState(`This ${sub.kind} has already ended`);
      const atEnd =
        !!input.at_period_end &&
        sub.kind === "subscription" &&
        sub.status !== "trialing" &&
        sub.current_period_end !== null;
      if (atEnd) {
        await tx.query(
          "UPDATE subscriptions SET cancel_at_period_end = true, cancel_reason = $2, updated_by = $3 WHERE id = $1",
          [id, input.reason ?? null, actorUserId(ctx)],
        );
        await this.event(
          tx,
          ctx,
          id,
          "cancel_scheduled",
          `Cancels at the end of the period, on ${sub.current_period_end}`,
        );
      } else {
        await this.endTx(tx, ctx, sub, "cancelled", input.reason ?? null);
      }
      await writeAudit(tx, ctx, {
        action: atEnd ? "subscription.cancel_scheduled" : "subscription.cancelled",
        entityType: "subscription",
        entityId: id,
        changes: { reason: input.reason ?? null, at_period_end: atEnd },
      });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  async undoCancel(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { sub } = await this.writable(tx, ctx, id);
      if (!sub.cancel_at_period_end || ENDED.includes(sub.status))
        throw invalidState("No cancellation is scheduled");
      await tx.query(
        "UPDATE subscriptions SET cancel_at_period_end = false, cancel_reason = NULL, updated_by = $2 WHERE id = $1",
        [id, actorUserId(ctx)],
      );
      await this.event(tx, ctx, id, "cancel_unscheduled", "Scheduled cancellation withdrawn");
      await writeAudit(tx, ctx, {
        action: "subscription.cancel_unscheduled",
        entityType: "subscription",
        entityId: id,
        changes: {},
      });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  private async endTx(
    tx: Tx,
    ctx: RequestContext,
    sub: Row,
    status: "cancelled" | "expired" | "completed",
    note: string | null,
  ) {
    await tx.query(
      `UPDATE subscriptions SET status = $2, ended_at = $3, next_billing_date = NULL, paused_at = NULL, resume_on = NULL,
              past_due_since = NULL, cancel_reason = coalesce($4, cancel_reason), updated_by = $5 WHERE id = $1`,
      [sub.id, status, this.clock.now(), status === "cancelled" ? note : null, actorUserId(ctx)],
    );
    await this.event(tx, ctx, sub.id, status, note);
    if (status === "cancelled")
      await enqueueEvent(tx, ctx, {
        type: "subscription.cancelled",
        subjectType: "subscription",
        subjectId: sub.id,
        data: { subscription_id: sub.id, company_id: sub.company_id, reason: note },
      });
  }

  /** Staff: generate whatever is due now for this subscription (same rules as the job). */
  async billNow(ctx: RequestContext, id: string) {
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.writable(tx, ctx, id, "invoice:issue");
    });
    const result = await this.processOne(ctx.orgId, id, ctx);
    return withTenant(this.db, ctx.orgId, async (tx) => ({
      ...(await this.detail(tx, await this.load(tx, id))),
      run: result,
    }));
  }

  // ------------------------------------------------------------------ the engine

  /** Background job: every organization with live recurring billing. */
  async runDue() {
    const orgs = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await tx.query<{ organization_id: string }>(
            "SELECT organization_id FROM app_orgs_with_subscription_work()",
          )
        ).rows,
    );
    const total = { subscriptions: 0, invoices: 0, payment_requests: 0, errors: 0 };
    for (const { organization_id } of orgs) {
      const ids = await withTenant(this.db, organization_id, async (tx) => {
        const today = await orgToday(tx, this.clock.now());
        return (
          await tx.query<{ id: string }>(
            `SELECT id FROM subscriptions
              WHERE (status IN ('trialing','active','past_due') AND next_billing_date <= $1::date)
                 OR (status = 'paused' AND resume_on <= $1::date)
                 OR (status IN ('active','past_due') AND EXISTS (
                      SELECT 1 FROM subscription_invoices si JOIN invoices i ON i.id = si.invoice_id
                       WHERE si.subscription_id = subscriptions.id AND i.status IN ('issued','partially_paid')
                         AND i.balance_due > 0 AND i.due_date < $1::date))
                 OR status = 'past_due'`,
            [today],
          )
        ).rows;
      });
      for (const { id } of ids) {
        const r = await this.processOne(organization_id, id);
        total.subscriptions++;
        total.invoices += r.invoices;
        total.payment_requests += r.payment_requests;
        if (r.error) total.errors++;
      }
    }
    return total;
  }

  /**
   * One subscription, under its row lock (a concurrent run skips it): resume if due, start after
   * the trial, end or renew at term end, raise each due period's invoice, then failed payments.
   */
  async processOne(orgId: string, id: string, actor?: RequestContext) {
    const ctx = systemContext(orgId, actor?.requestId ?? `subscriptions-${newId()}`);
    const result = { invoices: 0, payment_requests: 0, error: null as string | null, skipped: false };
    await withTenant(this.db, orgId, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "SELECT id FROM subscriptions WHERE id = $1 FOR UPDATE SKIP LOCKED",
        [id],
      );
      if (!rows[0]) {
        result.skipped = true;
        return;
      }
      const today = await orgToday(tx, this.clock.now());
      for (let step = 0; step < MAX_PERIODS_PER_RUN; step++) {
        const sub = await this.load(tx, id);
        if (sub.status === "paused" && sub.resume_on && sub.resume_on <= today) {
          await this.resumeTx(tx, ctx, sub, today);
          continue;
        }
        if (!LIVE.includes(sub.status) || !sub.next_billing_date || sub.next_billing_date > today) break;
        const period = periodOf(sub.billing_anchor, freq(sub), sub.period_index);
        if (sub.status === "trialing") {
          await tx.query("UPDATE subscriptions SET status = 'active' WHERE id = $1", [id]);
          await this.event(tx, ctx, id, "trial_ended", "Trial ended; billing starts");
          continue;
        }
        if (sub.cancel_at_period_end) {
          await this.endTx(
            tx,
            ctx,
            sub,
            "cancelled",
            sub.cancel_reason ?? "Cancelled at the end of the period",
          );
          break;
        }
        if (
          sub.kind === "schedule" &&
          ((sub.end_date && period.start > sub.end_date) ||
            (sub.max_occurrences && sub.occurrences >= sub.max_occurrences))
        ) {
          await this.endTx(tx, ctx, sub, "completed", "All scheduled invoices raised");
          break;
        }
        if (sub.term_end && period.start >= sub.term_end) {
          if (!sub.auto_renew) {
            await this.endTx(tx, ctx, sub, "expired", `Term ended on ${addDays(sub.term_end, -1)}`);
            break;
          }
          const next = addIntervals(sub.term_end, freq(sub), sub.term_periods!);
          await tx.query("UPDATE subscriptions SET term_end = $2, renewals = renewals + 1 WHERE id = $1", [
            id,
            next,
          ]);
          await this.event(tx, ctx, id, "renewed", `Renewed until ${addDays(next, -1)}`, { term_end: next });
          await writeAudit(tx, ctx, {
            action: "subscription.renewed",
            entityType: "subscription",
            entityId: id,
            changes: { term_end: next },
          });
          continue;
        }
        let items = sub.items;
        if (sub.pending_items) {
          items = sub.pending_items;
          await tx.query(
            "UPDATE subscriptions SET items = pending_items, pending_items = NULL WHERE id = $1",
            [id],
          );
          await this.event(tx, ctx, id, "items_changed", "New lines apply from this period");
        }
        // Each period's invoice in a savepoint: a failure is recorded and retried on the next run.
        await tx.query("SAVEPOINT billing_period");
        try {
          const lines = items.map((i) => ({
            ...i,
            description: [i.description, `Service period: ${formatPeriod(period.start, period.end)}`]
              .filter(Boolean)
              .join("\n"),
          }));
          await this.raiseInvoice(
            tx,
            ctx,
            { ...sub, items },
            lines,
            { kind: "period", ...period },
            `Subscription: ${sub.name}`,
          );
          await tx.query("RELEASE SAVEPOINT billing_period");
        } catch (err) {
          await tx.query("ROLLBACK TO SAVEPOINT billing_period");
          const message =
            err instanceof AppError
              ? err.message + (err.details?.[0] ? `: ${err.details[0].message}` : "")
              : "Unexpected error";
          if (!(err instanceof AppError)) console.error(err);
          if (sub.last_error !== message) await this.event(tx, ctx, id, "generation_failed", message);
          await tx.query("UPDATE subscriptions SET last_error = $2, last_error_at = $3 WHERE id = $1", [
            id,
            message,
            this.clock.now(),
          ]);
          result.error = message;
          break;
        }
        const nextStart = periodOf(sub.billing_anchor, freq(sub), sub.period_index + 1).start;
        await tx.query(
          `UPDATE subscriptions SET period_index = period_index + 1, occurrences = occurrences + 1, current_period_start = $2,
                  current_period_end = $3, next_billing_date = $3, last_error = NULL, last_error_at = NULL WHERE id = $1`,
          [id, period.start, nextStart],
        );
        result.invoices++;
        if (sub.kind === "schedule") {
          const after = await this.load(tx, id);
          if (
            (after.max_occurrences && after.occurrences >= after.max_occurrences) ||
            (after.end_date && nextStart > after.end_date)
          ) {
            await this.endTx(tx, ctx, after, "completed", "All scheduled invoices raised");
            break;
          }
        }
      }
      result.payment_requests = await this.dunning(tx, ctx, id, today);
    });
    return result;
  }

  /** Raise one invoice for the subscription (draft, or issued and optionally emailed) and link it. */
  private async raiseInvoice(
    tx: Tx,
    ctx: RequestContext,
    sub: Row,
    lines: RecurringItem[],
    period: { kind: "period" | "proration"; start: string; end: string },
    source: string,
  ) {
    const invoiceId = await this.invoices.createDraftInTx(
      tx,
      ctx,
      {
        company_id: sub.company_id,
        contact_id: sub.contact_id,
        owner_member_id: sub.owner_member_id,
        currency: sub.currency,
        prices_include_tax: sub.prices_include_tax,
        ...(sub.payment_terms_days !== null ? { payment_terms_days: sub.payment_terms_days } : {}),
        items: lines,
      },
      source,
    );
    try {
      await tx.query(
        `INSERT INTO subscription_invoices (id, organization_id, subscription_id, invoice_id, kind, period_start, period_end)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [newId(), ctx.orgId, sub.id, invoiceId, period.kind, period.start, period.end],
      );
    } catch (err) {
      if (isUniqueViolation(err, "subscription_invoices_period_uniq"))
        throw conflict("This period has already been invoiced");
      throw err;
    }
    let note = `Draft invoice for ${formatPeriod(period.start, period.end)}`;
    if (sub.auto_issue) {
      const to = sub.auto_email
        ? (sub.email_to ?? [await billingEmailFor(tx, sub)].filter((e): e is string => !!e))
        : [];
      const issued = await this.invoices.issueDraftInTx(tx, ctx, invoiceId, {
        email: to.length ? { to } : null,
      });
      note = `Invoice ${issued.invoice.number} for ${formatPeriod(period.start, period.end)}${to.length ? `, emailed to ${to.join(", ")}` : sub.auto_email ? ", not emailed: the customer has no billing email" : ""}`;
    }
    if (period.kind === "period")
      await this.event(tx, ctx, sub.id, "invoice_generated", note, { invoice_id: invoiceId });
    await writeAudit(tx, ctx, {
      action: "subscription.invoice_generated",
      entityType: "subscription",
      entityId: sub.id,
      changes: {
        invoice_id: invoiceId,
        kind: period.kind,
        period_start: period.start,
        period_end: period.end,
      },
    });
    return invoiceId;
  }

  /**
   * Failed payments (subscriptions only): an issued invoice of this subscription unpaid after its
   * due date makes it past due. Payment requests go out on the retry days after the due date (one
   * per invoice per run); after the last one plus DUNNING_GRACE_DAYS the final action applies.
   * Paying every overdue invoice makes it active again. Returns the number of requests sent.
   */
  private async dunning(tx: Tx, ctx: RequestContext, id: string, today: string) {
    const sub = await this.load(tx, id);
    if (sub.kind !== "subscription" || !["active", "past_due"].includes(sub.status)) return 0;
    const { rows: overdue } = await tx.query<{ id: string; due_date: string; sent: number }>(
      `SELECT i.id, i.due_date::text AS due_date,
              (SELECT count(*)::int FROM subscription_dunning d WHERE d.invoice_id = i.id) AS sent
         FROM subscription_invoices si JOIN invoices i ON i.id = si.invoice_id
        WHERE si.subscription_id = $1 AND i.status IN ('issued','partially_paid') AND i.balance_due > 0 AND i.due_date < $2::date
        ORDER BY i.due_date, i.id`,
      [id, today],
    );
    if (!overdue.length) {
      if (sub.status === "past_due") {
        await tx.query("UPDATE subscriptions SET status = 'active', past_due_since = NULL WHERE id = $1", [
          id,
        ]);
        await this.event(tx, ctx, id, "payment_recovered", "Overdue invoices paid; active again");
      }
      return 0;
    }
    if (sub.status === "active") {
      await tx.query("UPDATE subscriptions SET status = 'past_due', past_due_since = $2 WHERE id = $1", [
        id,
        overdue[0]!.due_date,
      ]);
      await this.event(tx, ctx, id, "past_due", `Invoice due on ${overdue[0]!.due_date} is unpaid`);
      await enqueueEvent(tx, ctx, {
        type: "subscription.past_due",
        subjectType: "subscription",
        subjectId: id,
        data: { subscription_id: id, company_id: sub.company_id, since: overdue[0]!.due_date },
      });
    }
    const steps = [...(sub.dunning_retry_days as number[])].sort((a, b) => a - b);
    let sent = 0;
    for (const inv of overdue) {
      const next = steps[inv.sent];
      if (next === undefined || addDays(inv.due_date, next) > today) continue;
      await this.sendPaymentRequest(tx, ctx, sub, inv.id, inv.sent + 1, steps.length, today);
      sent++;
    }
    // Final action, judged on the oldest overdue invoice.
    const oldest = overdue[0]!;
    const { rows: counted } = await tx.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM subscription_dunning WHERE invoice_id = $1",
      [oldest.id],
    );
    const sentForOldest = counted[0]!.n;
    const lastDay = steps.at(-1) ?? 0;
    if (
      sub.dunning_final_action !== "none" &&
      sentForOldest >= steps.length &&
      addDays(oldest.due_date, lastDay + DUNNING_GRACE_DAYS) <= today
    ) {
      const note = `Invoice due on ${oldest.due_date} still unpaid after ${steps.length} payment request${steps.length === 1 ? "" : "s"}`;
      const current = await this.load(tx, id);
      if (sub.dunning_final_action === "cancel") await this.endTx(tx, ctx, current, "cancelled", note);
      else {
        await tx.query(
          "UPDATE subscriptions SET status = 'paused', paused_at = $2, resume_on = NULL, past_due_since = NULL WHERE id = $1",
          [id, this.clock.now()],
        );
        await this.event(tx, ctx, id, "paused", `Paused for non-payment: ${note}`);
      }
      await writeAudit(tx, ctx, {
        action: `subscription.${sub.dunning_final_action === "cancel" ? "cancelled" : "paused"}_for_non_payment`,
        entityType: "subscription",
        entityId: id,
        changes: { invoice_id: oldest.id },
      });
    }
    return sent;
  }

  private async sendPaymentRequest(
    tx: Tx,
    ctx: RequestContext,
    sub: Row,
    invoiceId: string,
    attempt: number,
    of: number,
    today: string,
  ) {
    const inv = await loadInvoice(tx, invoiceId, today);
    const to = sub.email_to ?? [await billingEmailFor(tx, sub)].filter((e): e is string => !!e);
    let emailId: string | null = null;
    if (to.length) {
      const now = this.clock.now();
      const link = await createInvoiceShareLink(tx, ctx.orgId, invoiceId, null, now);
      const url = publicInvoiceUrl(this.webPublicUrl, link.token);
      const org = await orgDisplayName(tx);
      emailId = await queueEmail(tx, ctx.orgId, {
        to,
        subject: `Payment due: invoice ${inv.number} (${sub.name})`,
        body: [
          `Dear ${inv.company_name},`,
          "",
          `We have not yet received payment for invoice ${inv.number} for your ${sub.name}, due on ${inv.due_date}.`,
          "",
          `Balance due: ${formatAmountWithCode(inv.balance_due, inv.currency)}`,
          "",
          `View the invoice and pay online: ${url}`,
          "",
          "If you have already paid, please ignore this message or reply with the payment details.",
          "",
          "Regards,",
          org,
        ].join("\n"),
        relatedType: "invoice",
        relatedId: invoiceId,
        userId: null,
      });
    }
    await tx.query(
      `INSERT INTO subscription_dunning (id, organization_id, subscription_id, invoice_id, attempt, email_id, sent_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [newId(), ctx.orgId, sub.id, invoiceId, attempt, emailId, this.clock.now()],
    );
    await this.event(
      tx,
      ctx,
      sub.id,
      "payment_request_sent",
      to.length
        ? `Payment request ${attempt} of ${of} for ${inv.number} sent to ${to.join(", ")}`
        : `Payment request ${attempt} of ${of} for ${inv.number} not sent: the customer has no billing email`,
      { invoice_id: invoiceId, email_id: emailId },
    );
  }

  private async event(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    event: string,
    note: string | null,
    data?: unknown,
  ) {
    await tx.query(
      `INSERT INTO subscription_events (id, organization_id, subscription_id, event, note, data, actor_type, actor_id, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        newId(),
        ctx.orgId,
        id,
        event,
        note,
        data === undefined ? null : JSON.stringify(data),
        ctx.actorType ?? "user",
        actorUserId(ctx),
        this.clock.now(),
      ],
    );
  }
}
