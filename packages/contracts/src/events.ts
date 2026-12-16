import { z } from "zod";

/**
 * The event catalogue of VEYRA Sales: every event type the application writes to its transactional
 * outbox, with the schema of its `data` payload. The API validates each event against this catalogue
 * before writing it, so an event that does not match its contract can never be stored.
 *
 * Rules (docs/integration-contracts/event-standards.md):
 * - Names are lowercase `<entity>.<past_tense_verb>`.
 * - Money is a decimal string ("1180.00"), never a number. Currency is an ISO 4217 code.
 * - Payloads carry identifiers and business facts, not personal data dumps. Consumers fetch details
 *   through the API with their own authorization.
 * - Adding an optional field keeps the version. Removing, renaming or retyping a field is a new
 *   version, and both versions are then listed here during the migration.
 */

const id = z.uuid();
const money = z.string().regex(/^-?\d+(\.\d+)?$/, "decimal string");
const currency = z.string().regex(/^[A-Z]{3}$/, "ISO 4217 code");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const isoDateTime = z.iso.datetime({ offset: true });
const leadStatus = z.enum(["new", "contacted", "qualified", "unqualified", "converted", "lost"]);
const dealStatus = z.enum(["open", "won", "lost"]);
const salesOrderStatus = z.enum(["confirmed", "in_progress", "fulfilled", "cancelled"]);
const decisionChannel = z.enum(["internal", "customer_link", "portal"]);

const dealBase = {
  deal_id: id,
  number: z.string(),
  company_id: id,
  value: money,
  currency,
};

const quotationDecision = z.strictObject({
  quotation_id: id,
  number: z.string(),
  version: z.int().positive(),
  grand_total: money,
  channel: decisionChannel,
});

export interface EventDefinition {
  /** Integer schema version of `data`. */
  version: number;
  /** The `subject.type` of the envelope. */
  subject: string;
  /** Which module writes it. */
  module: string;
  description: string;
  data: z.ZodType;
}

export const EVENT_CATALOGUE = {
  "organization.created": {
    version: 1,
    subject: "organization",
    module: "organization",
    description: "A new organization (tenant) was created by its first owner.",
    data: z.strictObject({
      organization_id: id,
      slug: z.string(),
      display_name: z.string(),
      owner_user_id: id,
    }),
  },
  "organization.member_added": {
    version: 1,
    subject: "member",
    module: "organization",
    description: "A person accepted an invitation and became a member of the organization.",
    data: z.strictObject({ organization_id: id, user_id: id, member_id: id }),
  },
  "lead.created": {
    version: 1,
    subject: "lead",
    module: "crm",
    description: "A lead was created.",
    data: z.strictObject({
      lead_id: id,
      number: z.string(),
      email: z.string().nullable(),
      source: z.string().nullable(),
      owner_member_id: id,
    }),
  },
  "lead.assigned": {
    version: 1,
    subject: "lead",
    module: "crm",
    description: "A lead moved to another owner.",
    data: z.strictObject({ lead_id: id, from: id.nullable(), to: id.nullable() }),
  },
  "lead.status_changed": {
    version: 1,
    subject: "lead",
    module: "crm",
    description: "A lead's status changed (for example new to contacted).",
    data: z.strictObject({ lead_id: id, from: leadStatus, to: leadStatus }),
  },
  "lead.converted": {
    version: 1,
    subject: "lead",
    module: "crm",
    description: "A qualified lead was converted into a company, a contact and optionally a deal.",
    data: z.strictObject({
      lead_id: id,
      number: z.string(),
      company_id: id,
      contact_id: id,
      deal_id: id.nullable(),
    }),
  },
  "company.created": {
    version: 1,
    subject: "company",
    module: "crm",
    description: "A customer company was created.",
    data: z.strictObject({
      company_id: id,
      name: z.string(),
      country: z.string().regex(/^[A-Z]{2}$/),
      tax_id: z.string().nullable(),
      tax_id_type: z.string().nullable(),
      owner_member_id: id,
    }),
  },
  "contact.created": {
    version: 1,
    subject: "contact",
    module: "crm",
    description: "A contact person was created.",
    data: z.strictObject({
      contact_id: id,
      company_id: id.nullable(),
      email: z.string().nullable(),
      owner_member_id: id,
    }),
  },
  "deal.created": {
    version: 1,
    subject: "deal",
    module: "crm",
    description: "A deal was created in a pipeline stage.",
    data: z.strictObject({ ...dealBase, stage_id: id, owner_member_id: id }),
  },
  "deal.assigned": {
    version: 1,
    subject: "deal",
    module: "crm",
    description: "A deal moved to another owner.",
    data: z.strictObject({ deal_id: id, from: id.nullable(), to: id.nullable() }),
  },
  "deal.stage_changed": {
    version: 1,
    subject: "deal",
    module: "crm",
    description:
      "A deal moved to another stage. Written before deal.won or deal.lost when the stage closes it.",
    data: z.strictObject({ ...dealBase, from_stage_id: id, to_stage_id: id, status: dealStatus }),
  },
  "deal.won": {
    version: 1,
    subject: "deal",
    module: "crm",
    description: "A deal moved to a won stage.",
    data: z.strictObject({ ...dealBase, won_at: isoDateTime }),
  },
  "deal.lost": {
    version: 1,
    subject: "deal",
    module: "crm",
    description: "A deal moved to a lost stage.",
    data: z.strictObject({ ...dealBase, lost_reason: z.string().nullable() }),
  },
  "activity.completed": {
    version: 1,
    subject: "activity",
    module: "crm",
    description: "A task, call, meeting, follow-up or note was completed.",
    data: z.strictObject({
      activity_id: id,
      type: z.enum(["task", "call", "meeting", "follow_up", "note"]),
      lead_id: id.nullable(),
      contact_id: id.nullable(),
      company_id: id.nullable(),
      deal_id: id.nullable(),
    }),
  },
  "product.created": {
    version: 1,
    subject: "product",
    module: "catalogue",
    description: "A product or service was added to the catalogue.",
    data: z.strictObject({
      product_id: id,
      name: z.string(),
      sku: z.string().nullable(),
      selling_price: money,
    }),
  },
  "quotation.created": {
    version: 1,
    subject: "quotation",
    module: "sales",
    description: "A draft quotation was created.",
    data: z.strictObject({
      quotation_id: id,
      number: z.string(),
      company_id: id,
      deal_id: id.nullable(),
      grand_total: money,
      currency,
    }),
  },
  "quotation.sent": {
    version: 1,
    subject: "quotation",
    module: "sales",
    description: "A quotation version was locked and sent to the customer.",
    data: z.strictObject({
      quotation_id: id,
      number: z.string(),
      version: z.int().positive(),
      grand_total: money,
    }),
  },
  "quotation.accepted": {
    version: 1,
    subject: "quotation",
    module: "sales",
    description:
      "The customer accepted a quotation: recorded by staff (internal), on the shared link (customer_link) or in the customer portal (portal).",
    data: quotationDecision,
  },
  "quotation.rejected": {
    version: 1,
    subject: "quotation",
    module: "sales",
    description: "The customer rejected a quotation, through the same channels as quotation.accepted.",
    data: quotationDecision,
  },
  "sales_order.created": {
    version: 1,
    subject: "sales_order",
    module: "sales",
    description: "An accepted quotation was turned into a sales order.",
    data: z.strictObject({
      sales_order_id: id,
      number: z.string(),
      quotation_id: id,
      company_id: id,
      grand_total: money,
      currency,
    }),
  },
  "sales_order.status_changed": {
    version: 1,
    subject: "sales_order",
    module: "sales",
    description: "A sales order moved to another status.",
    data: z.strictObject({
      sales_order_id: id,
      number: z.string(),
      from: salesOrderStatus,
      to: salesOrderStatus,
    }),
  },
  "invoice.issued": {
    version: 1,
    subject: "invoice",
    module: "billing",
    description: "A draft invoice was issued: it got its final number and can no longer be edited.",
    data: z.strictObject({
      invoice_id: id,
      number: z.string(),
      company_id: id,
      grand_total: money,
      currency,
      due_date: isoDate,
    }),
  },
  "invoice.voided": {
    version: 1,
    subject: "invoice",
    module: "billing",
    description: "An issued invoice with no payments was voided.",
    data: z.strictObject({ invoice_id: id, number: z.string(), reason: z.string() }),
  },
  "invoice.paid": {
    version: 1,
    subject: "invoice",
    module: "billing",
    description: "Payments and credits allocated to an invoice now cover it in full.",
    data: z.strictObject({ invoice_id: id, number: z.string() }),
  },
  "credit_note.issued": {
    version: 1,
    subject: "credit_note",
    module: "billing",
    description: "A credit note was issued against an invoice.",
    data: z.strictObject({
      credit_note_id: id,
      number: z.string(),
      invoice_id: id,
      grand_total: money,
      currency,
    }),
  },
  "payment.recorded": {
    version: 1,
    subject: "payment",
    module: "billing",
    description: "Staff recorded a payment received outside the platform (bank transfer, cash, cheque, UPI).",
    data: z.strictObject({
      payment_id: id,
      number: z.string(),
      company_id: id,
      amount: money,
      currency,
    }),
  },
  "payment.reversed": {
    version: 1,
    subject: "payment",
    module: "billing",
    description: "A recorded payment was reversed; its allocations were released.",
    data: z.strictObject({
      payment_id: id,
      number: z.string(),
      amount: money,
      reason: z.string(),
    }),
  },
  "payment.online_succeeded": {
    version: 1,
    subject: "payment",
    module: "gateway",
    description:
      "An online payment was confirmed by the payment provider's verified server-side state (never by a browser redirect alone).",
    data: z.strictObject({
      payment_id: id,
      invoice_id: id,
      amount: money,
      currency,
      provider: z.enum(["stripe", "razorpay"]),
    }),
  },
  "subscription.created": {
    version: 1,
    subject: "subscription",
    module: "subscription",
    description: "A subscription or recurring invoice schedule was created.",
    data: z.strictObject({
      subscription_id: id,
      kind: z.enum(["schedule", "subscription"]),
      company_id: id,
      currency,
    }),
  },
  "subscription.cancelled": {
    version: 1,
    subject: "subscription",
    module: "subscription",
    description: "A subscription was cancelled, at once or at the end of its period.",
    data: z.strictObject({ subscription_id: id, company_id: id, reason: z.string().nullable() }),
  },
  "subscription.past_due": {
    version: 1,
    subject: "subscription",
    module: "subscription",
    description: "A subscription's invoice is unpaid after its due date.",
    data: z.strictObject({ subscription_id: id, company_id: id, since: isoDate }),
  },
} as const satisfies Record<string, EventDefinition>;

export type EventType = keyof typeof EVENT_CATALOGUE;
export type EventData<T extends EventType> = z.infer<(typeof EVENT_CATALOGUE)[T]["data"]>;

export const EVENT_TYPES = Object.keys(EVENT_CATALOGUE).sort() as EventType[];

export function isEventType(type: string): type is EventType {
  return Object.prototype.hasOwnProperty.call(EVENT_CATALOGUE, type);
}

export class EventContractError extends Error {
  constructor(
    readonly eventType: string,
    readonly issues: string[],
  ) {
    super(`Event "${eventType}" does not match its contract: ${issues.join("; ")}`);
    this.name = "EventContractError";
  }
}

/** Throws EventContractError if the type is unknown, the version is not current, or the data does not match. */
export function assertEventContract(type: string, version: number, subject: string, data: unknown): void {
  if (!isEventType(type)) throw new EventContractError(type, ["unknown event type; add it to the catalogue"]);
  const def: EventDefinition = EVENT_CATALOGUE[type];
  const issues: string[] = [];
  if (version !== def.version) issues.push(`version ${version}, catalogue has ${def.version}`);
  if (subject !== def.subject) issues.push(`subject "${subject}", catalogue has "${def.subject}"`);
  const parsed = def.data.safeParse(data);
  if (!parsed.success)
    for (const i of parsed.error.issues) issues.push(`${i.path.join(".") || "(data)"}: ${i.message}`);
  if (issues.length) throw new EventContractError(type, issues);
}

/**
 * The envelope a consumer receives (event-standards.md). It maps one to one onto an outbox row:
 * id → event_id, event_type, event_version, organization_id → org_id, occurred_at,
 * actor_type/actor_id → actor, subject_type/subject_id → subject, correlation_id, payload → data.
 */
export const eventEnvelope = z.strictObject({
  event_id: id,
  event_type: z.string(),
  event_version: z.int().positive(),
  source: z.literal("veyra-sales"),
  org_id: id,
  occurred_at: isoDateTime,
  actor: z.strictObject({
    type: z.enum(["user", "system", "portal_customer"]),
    id: id.nullable(),
  }),
  subject: z.strictObject({ type: z.string(), id: id.nullable() }),
  correlation_id: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
});
export type EventEnvelope = z.infer<typeof eventEnvelope>;
