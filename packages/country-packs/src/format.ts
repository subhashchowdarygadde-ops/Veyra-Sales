import { getCurrency } from "@veyra-sales/money";

/**
 * Locale-aware formatting. Amounts are decimal strings and are passed to Intl as strings, so no
 * float conversion happens (Intl.NumberFormat accepts exact decimal strings).
 */
export function formatMoney(amount: string, currency: string, locale: string): string {
  const { minorUnits } = getCurrency(currency);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: minorUnits,
    maximumFractionDigits: minorUnits,
  }).format(amount as unknown as number);
}

/** Number without a currency symbol, at the currency's precision. */
export function formatAmount(amount: string, currency: string, locale: string): string {
  const { minorUnits } = getCurrency(currency);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: minorUnits,
    maximumFractionDigits: minorUnits,
  }).format(amount as unknown as number);
}

/** Calendar date (YYYY-MM-DD) in the locale's medium style, e.g. 15 Dec 2026 or Dec 15, 2026. */
export function formatDate(date: string, locale: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return date;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(d);
}

/** Instant shown in a timezone, e.g. for audit history. */
export function formatDateTime(iso: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(
    new Date(iso),
  );
}

/** Today's calendar date in a timezone, as YYYY-MM-DD. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function isValidLocale(locale: string): boolean {
  try {
    return Intl.getCanonicalLocales(locale).length === 1 && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(locale);
  } catch {
    return false;
  }
}
