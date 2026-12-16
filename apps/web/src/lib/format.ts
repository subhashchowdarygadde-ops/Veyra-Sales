/**
 * Display formatting. Amounts arrive from the API as decimal strings and are passed to Intl as
 * strings: they are never converted to JavaScript numbers, so no rounding error can appear.
 */
import { formatAmount, formatMoney as packMoney } from "@veyra-sales/country-packs";
import { getCurrency, isSupportedCurrency } from "@veyra-sales/money";

/**
 * Locale used for numbers and dates. The session sets it from the organization (en-IN, en-GB,
 * en-AE, en-US...); public pages set it from the document's supplier.
 */
let LOCALE = "en-IN";
let TIME_ZONE: string | undefined;
/**
 * Today's calendar date (YYYY-MM-DD) in the organization's timezone once the session has set it,
 * else the browser's. Default dates must use it: near midnight the browser's date can be a day
 * off the organization's, and the API checks dates in the organization's timezone.
 */
export function todayInOrg(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function setFormatLocale(locale: string, timeZone?: string) {
  LOCALE = locale;
  TIME_ZONE = timeZone;
}
export const formatLocale = () => LOCALE;

/**
 * Amount in its currency, e.g. ₹1,23,456.00, £1,234.50, AED 2,625.00, ¥1,000, KWD 1.500.
 * The currency is always explicit: amounts in different currencies are never mixed or converted.
 */
export function formatMoney(value: string | null | undefined, currency: string): string {
  if (value === null || value === undefined || value === "") return "—";
  if (!isSupportedCurrency(currency)) return `${currency} ${value}`;
  return packMoney(value, currency, LOCALE);
}

/** Number at the currency's precision without a symbol (for tables with a currency column). */
export function formatPlain(value: string | null | undefined, currency: string): string {
  if (value === null || value === undefined || value === "") return "—";
  return isSupportedCurrency(currency) ? formatAmount(value, currency, LOCALE) : value;
}

/**
 * Compact amount for dense places like board columns: ₹1.3L, £125K. Amounts under 100,000 are
 * shown in full. Display only.
 */
export function formatMoneyShort(value: string, currency: string): string {
  const digits = value.replace(/^-/, "").split(".")[0]!.length;
  if (!isSupportedCurrency(currency) || digits < 6) return formatMoney(value, currency);
  return new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1,
    minimumFractionDigits: 0,
  }).format(value as unknown as number);
}

/** Several per-currency amounts on one line: "₹1,000.00 · $20.00". Never summed. */
export function formatMoneyList(values: { currency: string; value: string }[], short = false): string {
  if (values.length === 0) return "—";
  return values
    .map((v) => (short ? formatMoneyShort(v.value, v.currency) : formatMoney(v.value, v.currency)))
    .join(" · ");
}

/** Decimal places of a currency (INR 2, JPY 0, KWD 3). */
export const minorUnits = (currency: string) =>
  isSupportedCurrency(currency) ? getCurrency(currency).minorUnits : 2;

/** Calendar dates (YYYY-MM-DD) are shown as they are, never shifted by the browser's timezone. */
export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m)
    return new Intl.DateTimeFormat(LOCALE, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))));
  return new Intl.DateTimeFormat(LOCALE, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: TIME_ZONE,
  }).format(new Date(iso));
};

export const formatDateTime = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat(LOCALE, {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
        timeZone: TIME_ZONE,
      }).format(new Date(iso))
    : "—";

export const formatTimestamp = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat(LOCALE, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: TIME_ZONE,
      }).format(new Date(iso))
    : "—";

export const fullName = (p: { first_name: string; last_name?: string | null }) =>
  [p.first_name, p.last_name].filter(Boolean).join(" ");

/** Value for <input type="datetime-local"> from an ISO instant, in the browser's timezone. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** ISO instant from a datetime-local value (interpreted in the browser's timezone). */
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);

export const humanize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
