/**
 * Built-in automation rules (Phase 6c, ADR-0012). Each organization can turn a rule on or off, add
 * an email copy and, where a rule has a number of days, change it. A missing settings row means the
 * defaults below. Event rules react to outbox events; scheduled rules look at the records on every
 * run and use a dedupe key so that one situation notifies once.
 */
export type RuleKind = "event" | "scheduled";

export interface RuleDefinition {
  title: string;
  description: string;
  kind: RuleKind;
  enabledByDefault: boolean;
  /** Days setting, when the rule has one: its default and what it means. */
  days?: { default: number; label: string };
  /** Who is notified, in words for the settings screen. */
  recipients: string;
}

export const RULES = {
  follow_up_due: {
    title: "Follow-up reminders",
    description:
      "When a task, call, meeting or follow-up reaches its reminder time (or its due time if it has no reminder).",
    kind: "scheduled",
    enabledByDefault: true,
    recipients: "The person it is assigned to",
  },
  stale_deal: {
    title: "Deals going quiet",
    description: "When an open deal has had no activity and no stage change for a number of days.",
    kind: "scheduled",
    enabledByDefault: true,
    days: { default: 14, label: "Days without activity" },
    recipients: "The deal owner",
  },
  quotation_expiring: {
    title: "Quotations about to expire",
    description:
      "When a sent quotation with no answer is close to its valid-until date, and again when it lapses.",
    kind: "scheduled",
    enabledByDefault: true,
    days: { default: 3, label: "Days before expiry" },
    recipients: "The quotation owner",
  },
  invoice_overdue: {
    title: "Overdue invoices",
    description:
      "When an issued invoice passes its due date with money still owed. Customer reminders are set in Billing settings.",
    kind: "scheduled",
    enabledByDefault: true,
    recipients: "The invoice owner",
  },
  customer_inactive: {
    title: "Inactive customers",
    description: "When a customer has had no activity, invoice or payment for a number of days.",
    kind: "scheduled",
    enabledByDefault: false,
    days: { default: 60, label: "Days without contact" },
    recipients: "The customer's owner",
  },
  record_assigned: {
    title: "Leads and deals assigned",
    description: "When someone else creates a lead for you or gives you a lead or deal.",
    kind: "event",
    enabledByDefault: true,
    recipients: "The new owner",
  },
  deal_closed: {
    title: "Deals won or lost",
    description: "When a deal is marked won or lost.",
    kind: "event",
    enabledByDefault: true,
    recipients: "The deal owner and the managers of the owner's teams",
  },
  quotation_answered: {
    title: "Quotation answers",
    description: "When a quotation is accepted or declined, by the customer or by a colleague.",
    kind: "event",
    enabledByDefault: true,
    recipients: "The quotation owner",
  },
  payment_received: {
    title: "Payments received",
    description: "When a payment, recorded by hand or paid online, is applied to an invoice.",
    kind: "event",
    enabledByDefault: true,
    recipients: "The owner of each invoice paid",
  },
} as const satisfies Record<string, RuleDefinition>;

export type RuleKey = keyof typeof RULES;
export const RULE_KEYS = Object.keys(RULES) as RuleKey[];

/** Outbox event types each event rule handles. */
export const EVENT_RULES: Record<string, RuleKey> = {
  "lead.created": "record_assigned",
  "lead.assigned": "record_assigned",
  "deal.assigned": "record_assigned",
  "deal.won": "deal_closed",
  "deal.lost": "deal_closed",
  "quotation.accepted": "quotation_answered",
  "quotation.rejected": "quotation_answered",
  "payment.recorded": "payment_received",
  "payment.online_succeeded": "payment_received",
};

/** Events older than this when first seen are marked handled without notifying (no flood of old news). */
export const EVENT_MAX_AGE_HOURS = 48;
/** Follow-ups whose time passed longer ago than this are not reminded (the dashboard lists them). */
export const FOLLOW_UP_LOOKBACK_DAYS = 7;
/** Lapsed quotations are mentioned only within this many days after expiry. */
export const EXPIRED_QUOTE_LOOKBACK_DAYS = 30;
