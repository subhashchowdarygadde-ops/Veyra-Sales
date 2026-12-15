import { Decimal as DecimalJs } from "decimal.js";

/**
 * A Decimal constructor isolated from the global decimal.js configuration so that no other
 * code in the process can change our precision or rounding behaviour.
 *
 * Precision 40 significant digits is far beyond NUMERIC(18,4) inputs; all *rounding to
 * currency precision* is explicit via `roundMoney`, never implicit.
 */
export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP });
export type Decimal = InstanceType<typeof Decimal>;

/** Values accepted as decimal input. Numbers are deliberately NOT accepted, to keep floats out. */
export type DecimalInput = string | Decimal;

const DECIMAL_STRING = /^-?\d+(\.\d+)?$/;

export function toDecimal(value: DecimalInput, field = "value"): Decimal {
  if (value instanceof Decimal) return value;
  if (typeof value !== "string" || !DECIMAL_STRING.test(value.trim())) {
    throw new MoneyError(
      "invalid_decimal",
      `${field} must be a decimal string, got ${JSON.stringify(value)}`,
    );
  }
  return new Decimal(value.trim());
}

/** Round half-up to the given number of decimal places (currency minor units). */
export function roundMoney(value: Decimal, minorUnits: number): Decimal {
  return value.toDecimalPlaces(minorUnits, Decimal.ROUND_HALF_UP);
}

/** Format a decimal as a fixed-scale string, e.g. "1180.00". */
export function formatFixed(value: Decimal, minorUnits: number): string {
  return value.toFixed(minorUnits, Decimal.ROUND_HALF_UP);
}

export class MoneyError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MoneyError";
  }
}
