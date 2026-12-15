import { MoneyError } from "./decimal.js";

export interface Currency {
  /** ISO 4217 code, e.g. "INR". */
  code: string;
  /** Number of minor units (decimal places), e.g. 2 for INR. */
  minorUnits: number;
}

/**
 * Currencies supported at launch. The database `currencies` table is the runtime source of truth;
 * this list exists so the pure engine can validate codes in tests and tools.
 */
export const CURRENCIES: Readonly<Record<string, Currency>> = Object.freeze({
  INR: { code: "INR", minorUnits: 2 },
  USD: { code: "USD", minorUnits: 2 },
  EUR: { code: "EUR", minorUnits: 2 },
  GBP: { code: "GBP", minorUnits: 2 },
  AED: { code: "AED", minorUnits: 2 },
  SGD: { code: "SGD", minorUnits: 2 },
  JPY: { code: "JPY", minorUnits: 0 },
});

export function getCurrency(code: string): Currency {
  const currency = CURRENCIES[code];
  if (!currency) throw new MoneyError("unsupported_currency", `Unsupported currency: ${code}`);
  return currency;
}
