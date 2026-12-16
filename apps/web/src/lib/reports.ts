/** Types and helpers for the report screens (API: GET /reports and GET /reports/:key). */
export type ColumnType = "text" | "number" | "money" | "percent" | "date" | "currency";
export interface ReportColumn {
  key: string;
  label: string;
  type: ColumnType;
}
export type ReportRow = Record<string, string | number | null>;

export interface ReportResult {
  key: string;
  title: string;
  description: string;
  period: { from: string; to: string } | { as_of: string } | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow[];
  link?: { key: string; path: string };
  notes: string[];
}

export interface CatalogueEntry {
  key: string;
  title: string;
  category: "Sales" | "Billing";
  available: boolean;
}

/** Which filters each report takes, so the screen only shows the ones that change the result. */
export const REPORT_FILTERS: Record<
  string,
  {
    dates: "range" | "as_of" | "none";
    owner?: boolean;
    currency?: boolean;
    groupBy?: boolean;
    pipeline?: boolean;
    status?: "invoice" | "method";
  }
> = {
  lead_sources: { dates: "range", owner: true },
  lead_conversion: { dates: "range", owner: true },
  pipeline: { dates: "none", owner: true, pipeline: true },
  win_loss: { dates: "range", owner: true, groupBy: true },
  sales_performance: { dates: "range", owner: true },
  quotation_conversion: { dates: "range", owner: true },
  invoice_register: { dates: "range", owner: true, currency: true, status: "invoice" },
  payment_register: { dates: "range", currency: true, status: "method" },
  receivables: { dates: "as_of", currency: true },
  ageing: { dates: "as_of", currency: true },
  customer_revenue: { dates: "range", currency: true },
  recurring_billing: { dates: "range", owner: true, currency: true },
};

export const REPORT_BLURB: Record<string, string> = {
  lead_sources: "Where leads come from and how many convert.",
  lead_conversion: "Leads created and converted per owner, with days to convert.",
  pipeline: "Open deals by stage, with probability-weighted value.",
  win_loss: "Deals won and lost by owner, source or lost reason.",
  sales_performance: "Won deals, accepted quotations, invoicing and collections per salesperson.",
  quotation_conversion: "Quotations sent, accepted, rejected and expired.",
  invoice_register: "Every invoice issued in the period with tax, payments and balance.",
  payment_register: "Every payment received in the period.",
  receivables: "What each customer owes, including the overdue part.",
  ageing: "Unpaid balances by days past due.",
  customer_revenue: "Billed, credited and collected per customer.",
  recurring_billing: "Live subscriptions and schedules with monthly recurring amount.",
};

export const INVOICE_STATUSES = ["issued", "partially_paid", "paid", "overdue", "void"];
