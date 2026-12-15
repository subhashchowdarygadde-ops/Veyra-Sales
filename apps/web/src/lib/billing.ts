import type { Tone } from "@/components/ui";
import type { DocEvent, DocItem, DocTotals, TaxAmount } from "./sales";

/** Billing types as the API returns them. Money values are decimal strings. */
export type InvoiceStatus = "draft" | "issued" | "partially_paid" | "paid" | "void";
export type InvoiceEffectiveStatus = InvoiceStatus | "overdue";

export interface Invoice extends DocTotals {
  id: string;
  number: string | null;
  financial_year: string | null;
  status: InvoiceStatus;
  effective_status: InvoiceEffectiveStatus;
  is_overdue: boolean;
  days_overdue: number;
  company_id: string;
  company_name: string;
  contact_id: string | null;
  deal_id: string | null;
  deal_name: string | null;
  quotation_id: string | null;
  quotation_number: string | null;
  sales_order_id: string | null;
  sales_order_number: string | null;
  replaces_invoice_id: string | null;
  replaces_invoice_number: string | null;
  owner_member_id: string;
  owner_name: string | null;
  issue_date: string;
  due_date: string;
  payment_terms_days: number;
  customer_po_number: string | null;
  reverse_charge: boolean;
  document_discount_type: "percent" | "amount" | null;
  document_discount_value: string | null;
  round_off_enabled: boolean;
  amount_paid: string;
  credits_applied: string;
  balance_due: string;
  issued_at: string | null;
  voided_at: string | null;
  voided_on: string | null;
  void_reason: string | null;
  created_at: string;
}

export interface InvoiceDetail extends Invoice {
  payments: {
    id: string;
    payment_id: string;
    payment_number: string;
    payment_date: string;
    method: PaymentMethod;
    reference: string | null;
    amount: string;
    allocated_on: string;
    reversed_at: string | null;
    reversed_on: string | null;
  }[];
  credit_applications: {
    id: string;
    credit_note_id: string;
    credit_note_number: string;
    amount: string;
    applied_on: string;
  }[];
  credit_notes: {
    id: string;
    number: string | null;
    status: CreditNoteStatus;
    issue_date: string;
    reason: CreditReason;
    grand_total: string;
    remaining: string;
  }[];
  reminders: {
    id: string;
    kind: "scheduled" | "manual";
    offset_days: number | null;
    sent_at: string;
    to_addresses: string[] | null;
    email_status: string | null;
  }[];
  replaced_by: { id: string; number: string | null; status: InvoiceStatus }[];
  payments_visible: boolean;
}

export type PaymentMethod = "bank_transfer" | "upi" | "cash" | "cheque" | "card" | "other";

export interface Payment {
  id: string;
  number: string;
  company_id: string;
  company_name: string;
  payment_date: string;
  amount: string;
  currency: string;
  method: PaymentMethod;
  reference: string | null;
  notes: string | null;
  status: "completed" | "reversed";
  amount_allocated: string;
  amount_refunded: string;
  unallocated: string;
  reversed_at: string | null;
  reversed_on: string | null;
  reversal_reason: string | null;
  created_at: string;
  recorded_by: string | null;
}

export interface Refund {
  id: string;
  amount: string;
  refund_date: string;
  method: PaymentMethod;
  reference: string | null;
  reason: string;
}

export interface PaymentDetail extends Payment {
  allocations: {
    id: string;
    invoice_id: string;
    invoice_number: string;
    issue_date: string;
    grand_total: string;
    amount: string;
    allocated_on: string;
    reversed_at: string | null;
  }[];
  refunds: Refund[];
  history: DocEvent[];
}

export type CreditNoteStatus = "draft" | "issued" | "void";
export type CreditReason = "correction" | "discount" | "return" | "cancellation" | "refund" | "other";

export interface CreditNote {
  id: string;
  number: string | null;
  status: CreditNoteStatus;
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  company_id: string;
  company_name: string;
  issue_date: string;
  reason: CreditReason;
  reason_note: string | null;
  currency: string;
  supply_type: string;
  place_of_supply: string | null;
  supplier: DocTotals["supplier"];
  customer: DocTotals["customer"];
  taxable_total: string;
  tax_totals: TaxAmount[];
  tax_total: string;
  round_off: string;
  grand_total: string;
  amount_applied: string;
  amount_refunded: string;
  remaining: string;
  issued_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_at: string;
}

export interface CreditNoteDetail extends CreditNote {
  items: (DocItem & { source_item_id: string | null })[];
  applications: {
    id: string;
    invoice_id: string;
    invoice_number: string;
    amount: string;
    applied_on: string;
  }[];
  refunds: Refund[];
  history: DocEvent[];
}

export interface CreditableLine {
  invoice_item_id: string;
  position: number;
  name: string;
  quantity: string;
  unit: string;
  taxable: string;
  gst_rate: string;
  credited: string;
  creditable: string;
}

export interface BillingSettings {
  invoice_prefix: string;
  credit_note_prefix: string;
  receipt_prefix: string;
  invoice_start_number: number;
  number_reset: "financial_year" | "never";
  payment_terms_days: number;
  default_terms: string | null;
  default_notes: string | null;
  payment_instructions: string | null;
  footer_text: string | null;
  accent_color: string;
  logo_data_url: string | null;
  round_off_to_rupee: boolean;
  reminders_enabled: boolean;
  reminder_offsets: number[];
}

export type AgeingBucket = "current" | "1_30" | "31_60" | "61_90" | "90_plus";

export interface Ageing {
  as_of: string;
  currency: string;
  buckets: AgeingBucket[];
  customers: ({
    company_id: string;
    company_name: string;
    open_invoices: number;
    outstanding: string;
    unapplied_credits: string;
    net_balance: string;
  } & Record<AgeingBucket, string>)[];
  invoices: {
    id: string;
    number: string;
    company_id: string;
    company_name: string;
    issue_date: string;
    due_date: string;
    grand_total: string;
    balance: string;
    days_past_due: number;
    bucket: AgeingBucket;
  }[];
  totals: Record<AgeingBucket, string> & {
    outstanding: string;
    overdue: string;
    unapplied_credits: string;
    net_balance: string;
  };
}

export interface Statement {
  customer: { id: string; name: string; legal_name: string | null; gstin: string | null };
  from: string;
  to: string;
  currency: string;
  opening_balance: string;
  total_debits: string;
  total_credits: string;
  closing_balance: string;
  entries: {
    date: string;
    type: string;
    reference: string;
    description: string;
    debit: string;
    credit: string;
    balance: string;
  }[];
  outstanding_invoices: string;
  unapplied_credits: string;
}

export interface BillingSummary {
  currency: string;
  invoices_issued: number;
  invoiced: string;
  paid: string;
  credited: string;
  outstanding: string;
  overdue: string;
  overdue_invoices: number;
  drafts: number;
  unapplied_credits: string;
  net_balance: string;
  last_payment: { payment_date: string; amount: string } | null;
}

export const INVOICE_STATUS: Record<InvoiceEffectiveStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  issued: { label: "Unpaid", tone: "info" },
  partially_paid: { label: "Partly paid", tone: "accent" },
  paid: { label: "Paid", tone: "success" },
  overdue: { label: "Overdue", tone: "danger" },
  void: { label: "Void", tone: "neutral" },
};

export const CREDIT_NOTE_STATUS: Record<CreditNoteStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  issued: { label: "Issued", tone: "success" },
  void: { label: "Void", tone: "neutral" },
};

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "bank_transfer", label: "Bank transfer (NEFT/RTGS/IMPS)" },
  { value: "upi", label: "UPI" },
  { value: "cheque", label: "Cheque" },
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "other", label: "Other" },
];
export const methodLabel = (m: PaymentMethod) =>
  PAYMENT_METHODS.find((x) => x.value === m)?.label.replace(/ \(.*\)$/, "") ?? m;

export const CREDIT_REASONS: { value: CreditReason; label: string }[] = [
  { value: "discount", label: "Discount after sale" },
  { value: "correction", label: "Correction of the invoice" },
  { value: "return", label: "Goods returned or service not delivered" },
  { value: "cancellation", label: "Cancellation" },
  { value: "refund", label: "Refund" },
  { value: "other", label: "Other" },
];

export const BUCKET_LABEL: Record<AgeingBucket, string> = {
  current: "Not yet due",
  "1_30": "1–30 days",
  "31_60": "31–60 days",
  "61_90": "61–90 days",
  "90_plus": "Over 90 days",
};

/** Exact two-decimal arithmetic on strings via BigInt paise. Display helpers only. */
export function toPaise(v: string): bigint {
  const neg = v.trim().startsWith("-");
  const [i = "0", f = ""] = v.trim().replace(/^-/, "").split(".");
  const p = BigInt(i || "0") * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -p : p;
}
export function fromPaise(p: bigint): string {
  const neg = p < 0n;
  const a = neg ? -p : p;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
}
export const isZero = (v: string) => toPaise(v) === 0n;
export const MONEY = /^\d{1,14}(\.\d{1,2})?$/;

/** Today's date (YYYY-MM-DD) in the browser's timezone. */
export function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
