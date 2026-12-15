import type { CountryPack } from "@veyra-sales/country-packs";
import type { Tone } from "@/components/ui";
import { en } from "@/i18n/en";
import { minorUnits } from "./format";
import type { DocEvent, DocItem, DocTotals, TaxAmount, TaxComponent } from "./sales";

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
  /** Late-fee terms snapshotted at issue; printed on reminders, never charged automatically. */
  late_fee: { type: "percent" | "fixed"; value: string; period_days: number | null } | null;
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

export type PaymentMethod =
  "bank_transfer" | "upi" | "cash" | "cheque" | "card" | "direct_debit" | "online" | "other";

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
  /** Set when a payment gateway collected the money (online checkout). */
  gateway_id: string | null;
  gateway_provider: "stripe" | "razorpay" | null;
  provider_payment_id: string | null;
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
  exchange_rate: string | null;
  tax_regime: DocTotals["tax_regime"];
  tax_treatment: DocTotals["tax_treatment"];
  place_of_supply_region: string | null;
  place_of_supply_country: string | null;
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
  currency: string;
  tax_rates: TaxComponent[];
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
  round_off_to_whole: boolean;
  /** Tokens {PREFIX} {FY} {YYYY} {YY} {MM} {SEQ}; at most number_max_length characters. */
  number_pattern: string;
  number_max_length: number;
  show_amount_in_words: boolean;
  late_fee_type: "none" | "percent" | "fixed";
  late_fee_value: string | null;
  late_fee_period_days: number | null;
  reminders_enabled: boolean;
  reminder_offsets: number[];
}

export type AgeingBucket = "current" | "1_30" | "31_60" | "61_90" | "90_plus";

type BucketAmounts = Record<AgeingBucket, string>;

/** Receivables ageing. Every amount belongs to one currency; totals are per currency. */
export interface Ageing {
  as_of: string;
  base_currency: string;
  buckets: AgeingBucket[];
  customers: ({
    company_id: string;
    company_name: string;
    currency: string;
    open_invoices: number;
    outstanding: string;
    unapplied_credits: string;
    net_balance: string;
  } & BucketAmounts)[];
  invoices: {
    id: string;
    number: string;
    company_id: string;
    company_name: string;
    currency: string;
    issue_date: string;
    due_date: string;
    grand_total: string;
    balance: string;
    days_past_due: number;
    bucket: AgeingBucket;
  }[];
  totals: (BucketAmounts & {
    currency: string;
    outstanding: string;
    overdue: string;
    unapplied_credits: string;
    net_balance: string;
  })[];
}

export interface Statement {
  organization: { display_name: string; legal_name: string; country: string; locale: string };
  customer: {
    id: string;
    name: string;
    legal_name: string | null;
    tax_id: string | null;
    tax_id_type: string | null;
    default_currency: string | null;
  };
  from: string;
  to: string;
  /** The statement is in one currency; currencies lists every currency the customer has documents in. */
  currency: string;
  currencies: string[];
  opening_balance: string;
  total_debits: string;
  total_credits: string;
  closing_balance: string;
  entries: {
    date: string;
    type: string;
    document_id?: string;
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
  currencies: {
    currency: string;
    invoices_issued: number;
    invoiced: string;
    paid: string;
    credited: string;
    outstanding: string;
    overdue: string;
    overdue_invoices: number;
    unapplied_credits: string;
    net_balance: string;
  }[];
  drafts: number;
  last_payment: { payment_date: string; amount: string; currency: string } | null;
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

const METHOD_LABEL: Record<PaymentMethod, string> = en.paymentMethod;

/** Methods offered in the organization's country, in the pack's order, with the local transfer hint. */
export function paymentMethodsFor(pack: Pick<CountryPack, "paymentMethods" | "bankTransferHint">) {
  return pack.paymentMethods.map((value) => ({
    value,
    label:
      value === "bank_transfer" ? `${METHOD_LABEL[value]} (${pack.bankTransferHint})` : METHOD_LABEL[value],
  }));
}
export const methodLabel = (m: PaymentMethod) => METHOD_LABEL[m] ?? m;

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

/**
 * Exact arithmetic on amounts as integers of the currency's minor unit (paise, cents, fils; yen
 * have none). Display and form checks only: the API computes every stored amount.
 */
export function toMinor(v: string, currency: string): bigint {
  const units = minorUnits(currency);
  const neg = v.trim().startsWith("-");
  const [i = "0", f = ""] = v.trim().replace(/^-/, "").split(".");
  const p = BigInt(i || "0") * 10n ** BigInt(units) + BigInt((f + "000").slice(0, units) || "0");
  return neg ? -p : p;
}
export function fromMinor(p: bigint, currency: string): string {
  const units = minorUnits(currency);
  const neg = p < 0n;
  const a = neg ? -p : p;
  const scale = 10n ** BigInt(units);
  const int = `${neg ? "-" : ""}${a / scale}`;
  return units === 0 ? int : `${int}.${String(a % scale).padStart(units, "0")}`;
}
export const isZero = (v: string) => !/[1-9]/.test(v);
/** A positive amount with at most the currency's decimals. */
export const moneyPattern = (currency: string) => {
  const units = minorUnits(currency);
  return new RegExp(`^\\d{1,14}${units ? `(\\.\\d{1,${units}})?` : ""}$`);
};

/** Today's date (YYYY-MM-DD) in the browser's timezone. */
export function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
