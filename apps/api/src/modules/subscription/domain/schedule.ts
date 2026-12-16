import { Decimal, getCurrency, roundMoney } from "@veyra-sales/money";

/**
 * Billing calendar and proration for recurring billing (spec Module J). Pure functions: dates are
 * ISO calendar dates ("2027-01-31") in the organization's timezone, money is decimal strings.
 *
 * Periods are counted from an anchor date, never by adding one interval to the previous period:
 * a monthly anchor of 31 January gives 28 February, then 31 March (not 28 March). A period is
 * [start, end): `end` is the next period's start, so the last day of service is end - 1 day.
 */
export type IntervalUnit = "day" | "week" | "month" | "year";

export interface Frequency {
  unit: IntervalUnit;
  count: number;
}

export interface RecurringItem {
  product_id?: string | null;
  name: string;
  description?: string | null;
  unit?: string;
  quantity: string;
  unit_price: string;
  discount?: { type: "percent" | "amount"; value: string } | null;
  tax_category_id: string;
}

const DAY_MS = 86_400_000;

function parse(date: string) {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { y, m, d };
}
const iso = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** Start of period n (0-based) counted from the anchor. */
export function periodStart(anchor: string, f: Frequency, n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error("period index must be a whole number ≥ 0");
  if (f.unit === "day") return addDays(anchor, n * f.count);
  if (f.unit === "week") return addDays(anchor, n * 7 * f.count);
  const { y, m, d } = parse(anchor);
  const months = (f.unit === "year" ? 12 : 1) * f.count * n;
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return iso(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function periodOf(anchor: string, f: Frequency, n: number): { start: string; end: string } {
  return { start: periodStart(anchor, f, n), end: periodStart(anchor, f, n + 1) };
}

/** Add whole intervals to a date (used for term ends), keeping the date's day where it exists. */
export function addIntervals(date: string, f: Frequency, n: number): string {
  return periodStart(date, f, n);
}

/**
 * Share of a period still to come from `from` (inclusive) to the period end: remaining days over
 * the period's days. A change on the first day is a whole period; on or after the end, nothing.
 */
export function remainingShare(period: { start: string; end: string }, from: string) {
  const total = daysBetween(period.start, period.end);
  const remaining = Math.max(
    0,
    Math.min(total, daysBetween(from < period.start ? period.start : from, period.end)),
  );
  return { remaining, total, factor: new Decimal(remaining).dividedBy(total) };
}

/** A line's amount before tax: quantity × unit price less its discount, in currency precision. */
export function lineNet(item: RecurringItem, currency: string): Decimal {
  const mu = getCurrency(currency).minorUnits;
  const gross = roundMoney(new Decimal(item.quantity).times(item.unit_price), mu);
  if (!item.discount) return gross;
  const v = new Decimal(item.discount.value);
  const off = item.discount.type === "percent" ? roundMoney(gross.times(v).dividedBy(100), mu) : v;
  return Decimal.max(gross.minus(off), 0);
}

/**
 * Proration for a mid-period change: for each tax category, the increase in the period's amount
 * before tax, times the share of the period still to come. Decreases are not refunded: they take
 * effect from the next period (ADR-0008). Returns invoice lines, one per category that increased.
 */
export function prorationLines(
  before: RecurringItem[],
  after: RecurringItem[],
  currency: string,
  share: { remaining: number; total: number; factor: Decimal },
  label: string,
): RecurringItem[] {
  const mu = getCurrency(currency).minorUnits;
  const byCategory = (items: RecurringItem[]) => {
    const m = new Map<string, Decimal>();
    for (const i of items)
      m.set(i.tax_category_id, (m.get(i.tax_category_id) ?? new Decimal(0)).plus(lineNet(i, currency)));
    return m;
  };
  const was = byCategory(before);
  const now = byCategory(after);
  const lines: RecurringItem[] = [];
  for (const [category, amount] of now) {
    const increase = amount.minus(was.get(category) ?? 0);
    if (increase.lessThanOrEqualTo(0)) continue;
    const charge = roundMoney(increase.times(share.factor), mu);
    if (charge.lessThanOrEqualTo(0)) continue;
    lines.push({
      name: `Proration: ${label}`,
      description: `Increase of ${increase.toFixed(mu)} for ${share.remaining} of ${share.total} days`,
      quantity: "1",
      unit_price: charge.toFixed(mu),
      tax_category_id: category,
    });
  }
  return lines;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const human = (date: string) => {
  const { y, m, d } = parse(date);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

/** "1 Jan 2027 – 31 Jan 2027" for [start, end). */
export function formatPeriod(start: string, end: string): string {
  return `${human(start)} – ${human(addDays(end, -1))}`;
}

export function describeFrequency(f: Frequency): string {
  if (f.count === 1) return { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" }[f.unit];
  if (f.unit === "month" && f.count === 3) return "Quarterly";
  if (f.unit === "month" && f.count === 6) return "Every 6 months";
  return `Every ${f.count} ${f.unit}s`;
}
