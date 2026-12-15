import { MoneyError } from "./decimal.js";

export interface Currency {
  /** ISO 4217 code, e.g. "INR". */
  code: string;
  /** Number of minor units (decimal places) per ISO 4217, e.g. 2 for INR, 0 for JPY, 3 for KWD. */
  minorUnits: number;
  /** English names of the major and minor unit, used for amount in words. */
  major: string;
  minor: string | null;
}

function c(code: string, minorUnits: number, major: string, minor: string | null): Currency {
  return { code, minorUnits, major, minor };
}

/**
 * Currencies supported for documents. Minor units follow ISO 4217 (list maintained by SIX).
 * Adding a currency here is enough to allow it on documents; formatting uses Intl.
 */
export const CURRENCIES: Readonly<Record<string, Currency>> = Object.freeze(
  Object.fromEntries(
    [
      // South Asia
      c("INR", 2, "Rupees", "Paise"),
      c("LKR", 2, "Rupees", "Cents"),
      c("NPR", 2, "Rupees", "Paisa"),
      c("BDT", 2, "Taka", "Poisha"),
      c("PKR", 2, "Rupees", "Paisa"),
      // GCC and Middle East
      c("AED", 2, "Dirhams", "Fils"),
      c("SAR", 2, "Riyals", "Halalas"),
      c("QAR", 2, "Riyals", "Dirhams"),
      c("KWD", 3, "Dinars", "Fils"),
      c("BHD", 3, "Dinars", "Fils"),
      c("OMR", 3, "Rials", "Baisa"),
      c("JOD", 3, "Dinars", "Fils"),
      c("EGP", 2, "Pounds", "Piastres"),
      // Europe
      c("EUR", 2, "Euros", "Cents"),
      c("GBP", 2, "Pounds", "Pence"),
      c("CHF", 2, "Francs", "Centimes"),
      c("SEK", 2, "Kronor", "Ore"),
      c("NOK", 2, "Kroner", "Ore"),
      c("DKK", 2, "Kroner", "Ore"),
      c("PLN", 2, "Zloty", "Groszy"),
      c("CZK", 2, "Koruna", "Haleru"),
      // Americas
      c("USD", 2, "Dollars", "Cents"),
      c("CAD", 2, "Dollars", "Cents"),
      c("MXN", 2, "Pesos", "Centavos"),
      c("BRL", 2, "Reais", "Centavos"),
      // Southeast and East Asia, Oceania
      c("SGD", 2, "Dollars", "Cents"),
      c("MYR", 2, "Ringgit", "Sen"),
      c("IDR", 2, "Rupiah", "Sen"),
      c("THB", 2, "Baht", "Satang"),
      c("PHP", 2, "Pesos", "Centavos"),
      c("VND", 0, "Dong", null),
      c("HKD", 2, "Dollars", "Cents"),
      c("CNY", 2, "Yuan", "Fen"),
      c("JPY", 0, "Yen", null),
      c("KRW", 0, "Won", null),
      c("AUD", 2, "Dollars", "Cents"),
      c("NZD", 2, "Dollars", "Cents"),
      // Africa
      c("ZAR", 2, "Rand", "Cents"),
      c("KES", 2, "Shillings", "Cents"),
      c("NGN", 2, "Naira", "Kobo"),
    ].map((cur) => [cur.code, Object.freeze(cur)]),
  ),
);

export function getCurrency(code: string): Currency {
  const currency = CURRENCIES[code];
  if (!currency) throw new MoneyError("unsupported_currency", `Unsupported currency: ${code}`);
  return currency;
}

export function isSupportedCurrency(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, code);
}
