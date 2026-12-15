import { MoneyError } from "./decimal.js";

/**
 * Financial-year label for a calendar date (YYYY-MM-DD): "2026-12-14" -> "2026-27" for a year
 * starting in April, "2026" for a calendar year (startMonth 1).
 * `startMonth` is configurable per organization; the country pack suggests the default.
 */
export function financialYearOf(date: string, startMonth = 4): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new MoneyError("invalid_date", `Expected YYYY-MM-DD, got ${date}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (startMonth === 1) return String(year);
  const start = month >= startMonth ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

const ALLOWED = /^[A-Za-z0-9/-]+$/;

/**
 * Render a document number from prefix + zero-padded sequence value.
 * CGST Rule 46(b): at most 16 characters of letters, digits, hyphen or slash.
 */
export function formatDocumentNumber(prefix: string, value: number, padding: number, maxLength = 16): string {
  if (!Number.isInteger(value) || value < 1)
    throw new MoneyError("invalid_sequence", "Sequence must be a positive integer");
  const number = `${prefix}${String(value).padStart(padding, "0")}`;
  if (!ALLOWED.test(number)) {
    throw new MoneyError(
      "invalid_number_chars",
      "Document numbers may only contain letters, digits, '-' and '/'",
    );
  }
  if (number.length > maxLength) {
    throw new MoneyError("number_too_long", `Document number ${number} exceeds ${maxLength} characters`);
  }
  return number;
}

/**
 * Render a document number from a token pattern. Tokens:
 * - `{PREFIX}` series prefix (e.g. INV)
 * - `{FY}` financial-year label: "26-27" for an April year, "2026" for a calendar year
 * - `{YYYY}` / `{YY}` / `{MM}` calendar year and month of the document date
 * - `{SEQ}` sequence, zero-padded to `padding`
 * `maxLength` is set by the country pack (16 under India GST, CGST Rule 46(b)).
 */
export function renderDocumentNumber(input: {
  pattern: string;
  prefix: string;
  date: string;
  fyStartMonth: number;
  sequence: number;
  padding: number;
  maxLength: number;
}): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.date);
  if (!m) throw new MoneyError("invalid_date", `Expected YYYY-MM-DD, got ${input.date}`);
  if (!input.pattern.includes("{SEQ}"))
    throw new MoneyError("invalid_number_pattern", "A number pattern must contain {SEQ}");
  if (!Number.isInteger(input.sequence) || input.sequence < 1)
    throw new MoneyError("invalid_sequence", "Sequence must be a positive integer");
  const fy = financialYearOf(input.date, input.fyStartMonth);
  const values: Record<string, string> = {
    PREFIX: input.prefix,
    FY: fy.length === 7 ? fy.slice(2) : fy,
    YYYY: m[1]!,
    YY: m[1]!.slice(2),
    MM: m[2]!,
    SEQ: String(input.sequence).padStart(input.padding, "0"),
  };
  const number = input.pattern.replace(/\{([A-Z]+)\}/g, (token, name: string) => {
    const value = values[name];
    if (value === undefined) throw new MoneyError("invalid_number_pattern", `Unknown token ${token}`);
    return value;
  });
  if (!ALLOWED.test(number)) {
    throw new MoneyError(
      "invalid_number_chars",
      "Document numbers may only contain letters, digits, '-' and '/'",
    );
  }
  if (number.length > input.maxLength) {
    throw new MoneyError(
      "number_too_long",
      `Document number ${number} exceeds ${input.maxLength} characters`,
    );
  }
  return number;
}
