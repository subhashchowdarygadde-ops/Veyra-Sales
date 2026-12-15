import { MoneyError } from "./decimal.js";

/**
 * Indian financial year label for a calendar date (YYYY-MM-DD), e.g. "2026-12-14" -> "2026-27".
 * `startMonth` is configurable per organization (default April).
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
