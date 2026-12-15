import type { Tone } from "@/components/ui";

/** Types and labels for catalogue, quotations and sales orders. Amounts are decimal strings. */
export interface TaxCategory {
  id: string;
  name: string;
  kind: "taxable" | "exempt" | "nil_rated" | "non_gst";
  description: string | null;
  archived_at: string | null;
  gst_rate: string | null;
  cess_rate: string | null;
  rates: {
    id: string;
    gst_rate: string;
    cess_rate: string;
    effective_from: string;
    effective_to: string | null;
  }[];
}

export interface Product {
  id: string;
  type: "goods" | "service";
  name: string;
  sku: string | null;
  description: string | null;
  category_id: string | null;
  category_name: string | null;
  unit: string;
  hsn_sac: string | null;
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
  hsn_sac: string | null;
  unit: string;
  quantity: string;
  unit_price: string;
  discount_type: "percent" | "amount" | null;
  discount_value: string | null;
  tax_category_id: string | null;
  tax_category_name: string | null;
  gst_rate: string;
  cess_rate: string;
  gross: string;
  line_discount: string;
  document_discount: string;
  taxable: string;
  taxes: TaxAmount[];
  tax_total: string;
  total: string;
}

export interface Party {
  name: string;
  legal_name: string | null;
  gstin: string | null;
  state_code: string | null;
  address: Record<string, string | null> | null;
  shipping_address?: Record<string, string | null> | null;
  contact?: { id: string; name: string; email: string | null; phone: string | null } | null;
  registered?: boolean;
  gst_treatment?: string;
}

export interface DocTotals {
  currency: string;
  prices_include_tax: boolean;
  supply_type: string;
  place_of_supply: string | null;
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

export const SUPPLY_TYPES: { value: string; label: string }[] = [
  { value: "regular", label: "Regular (within India)" },
  { value: "sez_with_payment", label: "SEZ, with IGST" },
  { value: "sez_lut", label: "SEZ, under LUT (no tax)" },
  { value: "export_with_payment", label: "Export, with IGST" },
  { value: "export_lut", label: "Export, under LUT (no tax)" },
];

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
