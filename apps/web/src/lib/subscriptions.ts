/** Recurring billing (plans, subscriptions, recurring invoice schedules): API shapes and labels. */
export type IntervalUnit = "day" | "week" | "month" | "year";
export type SubscriptionKind = "schedule" | "subscription";
export type SubscriptionStatus =
  "trialing" | "active" | "past_due" | "paused" | "cancelled" | "expired" | "completed";

export interface RecurringItem {
  product_id?: string | null;
  name: string;
  description?: string | null;
  quantity: string;
  unit_price: string;
  tax_category_id: string;
}

export interface Plan {
  id: string;
  name: string;
  description: string | null;
  currency: string;
  interval_unit: IntervalUnit;
  interval_count: number;
  trial_days: number;
  items: RecurringItem[];
  status: "active" | "archived";
  frequency_label: string;
  amount_before_tax: string;
  live_subscriptions?: number;
}

export interface Subscription {
  id: string;
  kind: SubscriptionKind;
  status: SubscriptionStatus;
  name: string;
  company_id: string;
  company_name: string;
  contact_id: string | null;
  plan_id: string | null;
  plan_name: string | null;
  currency: string;
  items: RecurringItem[];
  pending_items: RecurringItem[] | null;
  interval_unit: IntervalUnit;
  interval_count: number;
  frequency_label: string;
  amount_before_tax: string;
  start_date: string;
  end_date: string | null;
  max_occurrences: number | null;
  occurrences: number;
  trial_end: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  next_billing_date: string | null;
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
  resume_on: string | null;
  cancel_at_period_end: boolean;
  cancel_reason: string | null;
  last_error: string | null;
  notes: string | null;
}

export interface SubscriptionDetail extends Subscription {
  upcoming: { period_start: string; period_end: string; label: string }[];
  invoices: {
    kind: "period" | "proration";
    period_start: string;
    period_end: string;
    invoice_id: string;
    number: string | null;
    status: string;
    issue_date: string;
    due_date: string;
    grand_total: string;
    balance_due: string;
    currency: string;
    is_overdue: boolean;
  }[];
  payment_requests: { invoice_id: string; attempt: number; sent_at: string; email_id: string | null }[];
  events: {
    id: string;
    event: string;
    note: string | null;
    actor_type: string;
    actor_name: string;
    occurred_at: string;
  }[];
}

export const STATUS: Record<
  SubscriptionStatus,
  { label: string; tone: "neutral" | "success" | "warning" | "danger" | "accent" }
> = {
  trialing: { label: "Trial", tone: "accent" },
  active: { label: "Active", tone: "success" },
  past_due: { label: "Past due", tone: "danger" },
  paused: { label: "Paused", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  expired: { label: "Expired", tone: "neutral" },
  completed: { label: "Completed", tone: "neutral" },
};

export const UNIT_LABEL: Record<IntervalUnit, string> = {
  day: "day(s)",
  week: "week(s)",
  month: "month(s)",
  year: "year(s)",
};

export const EVENT_LABEL: Record<string, string> = {
  created: "Created",
  trial_started: "Trial started",
  trial_ended: "Trial ended",
  invoice_generated: "Invoice raised",
  proration_invoiced: "Proration invoiced",
  items_changed: "Lines changed",
  paused: "Paused",
  resumed: "Resumed",
  renewed: "Renewed",
  expired: "Expired",
  completed: "Completed",
  cancel_scheduled: "Cancellation scheduled",
  cancel_unscheduled: "Cancellation withdrawn",
  cancelled: "Cancelled",
  past_due: "Past due",
  payment_request_sent: "Payment request",
  payment_recovered: "Payment received",
  generation_failed: "Invoice could not be raised",
  updated: "Settings changed",
};

export const emptyItem = (taxCategoryId = ""): RecurringItem => ({
  name: "",
  quantity: "1",
  unit_price: "",
  tax_category_id: taxCategoryId,
});
