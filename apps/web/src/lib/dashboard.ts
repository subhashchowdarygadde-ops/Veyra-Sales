/** Types and helpers for the dashboard (API: GET /dashboard, ADR-0011). */
export interface DealItem {
  id: string;
  number: string;
  name: string;
  currency: string;
  value: string;
  stage: string;
  owner: string;
  company: string | null;
  won_at?: string;
  last_activity_at?: string;
}
export interface QuotationItem {
  id: string;
  number: string;
  company: string;
  currency: string;
  total: string;
  valid_until: string;
  owner: string;
}
export interface InvoiceItem {
  id: string;
  number: string;
  company: string;
  currency: string;
  total: string;
  balance: string;
  due_date: string;
  days_overdue?: number;
}
export type ActionList<T> = { count: number; items: T[] } | null;

export interface Dashboard {
  period: { from: string; to: string };
  today: string;
  base_currency: string;
  leads: {
    total: number;
    qualified: number;
    new: number;
    converted: number;
    conversion_rate: string | null;
  } | null;
  deals: {
    open: number;
    won: number;
    lost: number;
    win_rate: string | null;
    sales_cycle_days: string | null;
    by_currency: {
      currency: string;
      open_deals: number;
      pipeline_value: string;
      weighted_value: string;
      won_deals: number;
      won_value: string;
      average_deal_size: string | null;
    }[];
  } | null;
  invoices: {
    issued: number;
    paid: number;
    partially_paid: number;
    unpaid: number;
    overdue: number;
    by_currency: {
      currency: string;
      invoiced: string;
      collected: string;
      outstanding: string;
      overdue: string;
    }[];
  } | null;
  actions: {
    deals_without_next_activity: ActionList<DealItem>;
    stale_deals: ActionList<DealItem>;
    recently_won: ActionList<DealItem>;
    quotations_awaiting_response: ActionList<QuotationItem>;
    invoices_due_soon: ActionList<InvoiceItem>;
    overdue_invoices: ActionList<InvoiceItem>;
  };
  thresholds: { stale_deal_days: number; due_soon_days: number; recent_win_days: number };
}

export type PeriodPreset = "this_month" | "last_month" | "this_quarter" | "this_year" | "custom";
export const PERIOD_LABEL: Record<PeriodPreset, string> = {
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  this_year: "This year",
  custom: "Custom dates",
};

const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m, d));
  return dt.toISOString().slice(0, 10);
};

/**
 * The date range of a preset, counted from the organization's today as the API reports it
 * (not the browser's clock, which can be a day off the organization's timezone).
 * Quarters and years are calendar ones.
 */
export function presetRange(preset: Exclude<PeriodPreset, "custom">, today: string) {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const mi = m - 1;
  switch (preset) {
    case "this_month":
      return { from: iso(y, mi, 1), to: today };
    case "last_month":
      return { from: iso(y, mi - 1, 1), to: iso(y, mi, 0) };
    case "this_quarter":
      return { from: iso(y, mi - (mi % 3), 1), to: today };
    case "this_year":
      return { from: iso(y, 0, 1), to: today };
  }
}
