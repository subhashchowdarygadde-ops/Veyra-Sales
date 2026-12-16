import { MoneyError, renderDocumentNumber } from "@veyra-sales/money";
import { t } from "@/i18n";
import { todayInOrg } from "./format";
import { en } from "@/i18n/en";
import type { Tone } from "@/components/ui";

/** Types and labels for catalogue, quotations and sales orders. Amounts are decimal strings. */
/** One configured rate component, e.g. { code: "GST", rate: "18" } or { code: "VAT", rate: "20" }. */
export interface TaxComponent {
  code: string;
  rate: string;
}

export type TaxKind = "taxable" | "zero_rated" | "exempt" | "out_of_scope";

export interface TaxCategory {
  id: string;
  name: string;
  kind: TaxKind;
  /** Return code for kinds the regime reports separately (India: nil_rated, non_gst). */
  reporting_code: string | null;
  description: string | null;
  archived_at: string | null;
  /** Components in force today, and their total. */
  components: TaxComponent[] | null;
  total_rate: string | null;
  rates: {
    id: string;
    components: TaxComponent[];
    effective_from: string;
    effective_to: string | null;
  }[];
}

/** US sales tax: one rate per jurisdiction the seller collects in. */
export interface SalesTaxRate {
  id: string;
  name: string;
  region_code: string | null;
  components: TaxComponent[];
  total_rate: string;
  is_default: boolean;
  archived_at: string | null;
}

export const TAX_KINDS: { value: TaxKind; label: string }[] = (
  ["taxable", "zero_rated", "exempt", "out_of_scope"] as const
).map((value) => ({ value, label: t(`taxKind.${value}`) }));

export interface Product {
  id: string;
  type: "goods" | "service";
  name: string;
  sku: string | null;
  description: string | null;
  category_id: string | null;
  category_name: string | null;
  unit: string;
  /** Classification code printed on lines (India HSN/SAC); optional elsewhere. */
  item_code: string | null;
  selling_price: string;
  cost_price: string | null;
  currency: string;
  tax_category_id: string;
  tax_category_name: string;
  tax_kind: TaxCategory["kind"];
  discount_allowed: boolean;
  is_active: boolean;
  created_at: string;
}

export interface PriceList {
  id: string;
  name: string;
  description: string | null;
  currency: string;
  archived_at: string | null;
  item_count?: number;
  company_count?: number;
  items?: {
    product_id: string;
    product_name: string;
    sku: string | null;
    unit: string;
    selling_price: string;
    unit_price: string;
  }[];
  companies?: { id: string; name: string }[];
}

export interface Discount {
  type: "percent" | "amount";
  value: string;
}

export interface TaxAmount {
  type: string;
  rate: string;
  amount: string;
}

export interface DocItem {
  id?: string;
  position: number;
  product_id: string | null;
  name: string;
  description: string | null;
  item_code: string | null;
  unit: string;
  quantity: string;
  unit_price: string;
  discount_type: "percent" | "amount" | null;
  discount_value: string | null;
  tax_category_id: string | null;
  tax_category_name: string | null;
  tax_rates: TaxComponent[];
  gross: string;
  line_discount: string;
  document_discount: string;
  taxable: string;
  taxes: TaxAmount[];
  tax_total: string;
  total: string;
}

export interface SnapshotAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  region_code: string | null;
  region_name: string | null;
  postal_code: string | null;
  country: string;
}

/** Supplier or customer as snapshotted on the document. */
export interface Party {
  name: string;
  legal_name: string | null;
  tax_id: string | null;
  tax_id_type: string | null;
  tax_id_label: string | null;
  country: string;
  region_code: string | null;
  region_name: string | null;
  address: SnapshotAddress | null;
  shipping_address?: SnapshotAddress | null;
  contact?: { id: string; name: string; email: string | null; phone: string | null } | null;
  /** Supplier only. */
  registered?: boolean;
  trade_name?: string | null;
  locale?: string;
  base_currency?: string;
  /** Customer only. */
  tax_status?: "registered" | "unregistered" | "consumer";
  tax_detail?: "composition" | "sez" | null;
  other_tax_ids?: { type: string; value: string }[];
}

export type TaxRegime = "in_gst" | "vat" | "us_sales_tax" | "none";
export type TaxTreatment =
  | "regular"
  | "sez_with_payment"
  | "sez_lut"
  | "export_with_payment"
  | "export_lut"
  | "standard"
  | "zero_rated"
  | "reverse_charge"
  | "out_of_scope"
  | "exempt"
  | "none";

/** Tax header shared by quotations, orders, invoices and credit notes. */
export interface TaxHeader {
  currency: string;
  /** Base-currency units per one document-currency unit; set when the regime needs it. */
  exchange_rate: string | null;
  tax_regime: TaxRegime;
  tax_treatment: TaxTreatment;
  place_of_supply_region: string | null;
  place_of_supply_country: string | null;
  sales_tax_rate_id: string | null;
}

export interface DocTotals extends TaxHeader {
  prices_include_tax: boolean;
  supplier: Party;
  customer: Party;
  subtotal: string;
  discount_total: string;
  taxable_total: string;
  tax_totals: TaxAmount[];
  tax_total: string;
  round_off: string;
  grand_total: string;
  terms: string | null;
  notes: string | null;
  items: DocItem[];
}

export interface QuotationVersion extends DocTotals {
  id: string;
  version: number;
  issue_date: string;
  valid_until: string;
  document_discount_type: "percent" | "amount" | null;
  document_discount_value: string | null;
  round_off_enabled: boolean;
  locked_at: string | null;
  created_at: string;
}

export type QuotationStatus = "draft" | "sent" | "accepted" | "rejected" | "cancelled" | "expired";

export interface Quotation {
  id: string;
  number: string;
  company_id: string;
  company_name: string;
  contact_id: string | null;
  deal_id: string | null;
  deal_name: string | null;
  owner_member_id: string;
  owner_name: string | null;
  status: Exclude<QuotationStatus, "expired">;
  effective_status: QuotationStatus;
  version: number;
  issue_date: string;
  valid_until: string;
  currency: string;
  grand_total: string;
  locked_at: string | null;
  sent_at: string | null;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_channel: "internal" | "customer_link" | null;
  rejection_reason: string | null;
  has_share_link: boolean;
  share_expires_at: string | null;
  sales_order_id: string | null;
  created_at: string;
  current?: QuotationVersion;
  versions?: {
    version: number;
    issue_date: string;
    valid_until: string;
    grand_total: string;
    locked_at: string | null;
  }[];
}

export interface DocEvent {
  id: string;
  version: number | null;
  event: string;
  actor_type: "user" | "customer" | "system";
  actor_name: string | null;
  note: string | null;
  occurred_at: string;
}

export type OrderStatus = "confirmed" | "in_progress" | "fulfilled" | "cancelled";

export interface SalesOrder extends DocTotals {
  id: string;
  number: string;
  company_id: string;
  company_name: string;
  quotation_id: string | null;
  quotation_number: string | null;
  quotation_version: number | null;
  deal_id: string | null;
  owner_member_id: string;
  owner_name: string | null;
  status: OrderStatus;
  order_date: string;
  expected_delivery_date: string | null;
  customer_po_number: string | null;
  cancel_reason: string | null;
  created_at: string;
  history?: DocEvent[];
}

export const QUOTATION_STATUS: Record<QuotationStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  sent: { label: "Sent", tone: "info" },
  accepted: { label: "Accepted", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  expired: { label: "Expired", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: Tone }> = {
  confirmed: { label: "Confirmed", tone: "info" },
  in_progress: { label: "In progress", tone: "accent" },
  fulfilled: { label: "Fulfilled", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

/** Treatments offered per regime, with plain-language labels. */
export const TREATMENTS: Record<TaxRegime, { value: TaxTreatment; label: string }[]> = {
  in_gst: [
    { value: "regular", label: t("treatment.regular") },
    { value: "sez_with_payment", label: t("treatment.sez_with_payment") },
    { value: "sez_lut", label: t("treatment.sez_lut") },
    { value: "export_with_payment", label: t("treatment.export_with_payment") },
    { value: "export_lut", label: t("treatment.export_lut") },
  ],
  vat: [
    { value: "standard", label: t("treatment.standard") },
    { value: "zero_rated", label: t("treatment.zero_rated") },
    { value: "reverse_charge", label: t("treatment.reverse_charge") },
    { value: "out_of_scope", label: t("treatment.out_of_scope") },
  ],
  us_sales_tax: [
    { value: "standard", label: t("treatment.standard_us") },
    { value: "exempt", label: t("treatment.exempt") },
  ],
  none: [{ value: "none", label: t("treatment.none") }],
};

export const treatmentLabel = (regime: TaxRegime, t: TaxTreatment) =>
  TREATMENTS[regime]?.find((x) => x.value === t)?.label ?? t;

/** "GST 18% + Cess 1%" style summary of a line's components. */
export function componentsLabel(components: TaxComponent[] | null | undefined): string {
  if (!components || components.length === 0) return "—";
  return components.map((c) => `${c.code} ${formatRate(c.rate)}`).join(" + ");
}

export const UNITS = [
  "NOS",
  "PCS",
  "HRS",
  "DAY",
  "MON",
  "YRS",
  "KGS",
  "MTR",
  "LTR",
  "BOX",
  "SET",
  "UNT",
  "OTH",
];

/** Display a stored rate ("18.0000" -> "18%"). String handling only. */
export function formatRate(rate: string | null | undefined): string {
  if (rate === null || rate === undefined) return "—";
  const [int, frac = ""] = rate.split(".");
  const f = frac.replace(/0+$/, "");
  return `${int}${f ? `.${f}` : ""}%`;
}

/** "2.0000" -> "2", "1.5000" -> "1.5". */
export function formatQty(q: string): string {
  const [int, frac = ""] = q.split(".");
  const f = frac.replace(/0+$/, "");
  return f ? `${int}.${f}` : int!;
}

/** Plain-language notes for tax outcomes the engine reports on a document. */
export const TAX_NOTE_TEXT: Record<string, string> = en.taxNote;

/**
 * Example of the next document number for a pattern, as the API renders it: the sequence is
 * padded to 5 digits, or fewer when the country's maximum length needs it. Null with the reason
 * when the pattern cannot fit or is invalid.
 */
export function previewNumber(input: {
  pattern: string;
  prefix: string;
  fyStartMonth: number;
  maxLength: number;
  date?: string;
}): { ok: true; number: string } | { ok: false; reason: string } {
  for (let padding = 5; padding >= 1; padding--) {
    try {
      return {
        ok: true,
        number: renderDocumentNumber({
          pattern: input.pattern,
          prefix: input.prefix,
          date: input.date ?? todayInOrg(),
          fyStartMonth: input.fyStartMonth,
          sequence: 1,
          padding,
          maxLength: input.maxLength,
        }),
      };
    } catch (err) {
      if (!(err instanceof MoneyError)) throw err;
      if (padding === 1 || err.code !== "number_too_long") return { ok: false, reason: err.message };
    }
  }
  return { ok: false, reason: "Invalid pattern" };
}

export const NUMBER_PATTERN_HINT = "Tokens: {PREFIX} {FY} {YYYY} {YY} {MM} {SEQ}. {SEQ} is required.";
