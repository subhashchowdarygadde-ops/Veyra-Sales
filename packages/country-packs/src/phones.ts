import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

export type PhoneResult = { valid: true; e164: string; national: string } | { valid: false };

/**
 * Normalize a phone number to E.164. A number without a leading "+" is read in `defaultCountry`.
 * Uses libphonenumber-js metadata (length and prefix checks, not reachability).
 */
export function normalizePhone(input: string, defaultCountry?: string): PhoneResult {
  const value = input.trim();
  if (!value) return { valid: false };
  const parsed = parsePhoneNumberFromString(value, defaultCountry as CountryCode | undefined);
  if (!parsed || !parsed.isValid()) return { valid: false };
  return { valid: true, e164: parsed.number, national: parsed.formatNational() };
}

/** Display an E.164 number in international format, e.g. "+971 4 123 4567". */
export function formatPhone(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  return parsed ? parsed.formatInternational() : e164;
}
