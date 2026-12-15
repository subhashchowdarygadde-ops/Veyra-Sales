import { validateGstin } from "@veyra-sales/money";

/**
 * Tax identifier types. Validation is structural (format and, where published, the check digit);
 * it does not prove the number is registered. Live checks (GSTN, HMRC, VIES, FTA) are separate
 * integrations.
 */
export type TaxIdType =
  | "IN_GSTIN"
  | "IN_PAN"
  | "AE_TRN"
  | "GB_VAT"
  | "US_EIN"
  | "US_SALES_TAX_PERMIT"
  | "EU_VAT"
  | "SA_VAT"
  | "VAT"
  | "OTHER";

export interface TaxIdTypeInfo {
  type: TaxIdType;
  label: string;
  /** Country the type belongs to; null when it applies to any country. */
  country: string | null;
  example: string;
}

export const TAX_ID_TYPES: Readonly<Record<TaxIdType, TaxIdTypeInfo>> = Object.freeze({
  IN_GSTIN: { type: "IN_GSTIN", label: "GSTIN", country: "IN", example: "29ABCDE1234F1Z5" },
  IN_PAN: { type: "IN_PAN", label: "PAN", country: "IN", example: "ABCDE1234F" },
  AE_TRN: { type: "AE_TRN", label: "TRN", country: "AE", example: "100123456700003" },
  GB_VAT: { type: "GB_VAT", label: "VAT registration number", country: "GB", example: "GB 123 4567 89" },
  US_EIN: { type: "US_EIN", label: "EIN", country: "US", example: "12-3456789" },
  US_SALES_TAX_PERMIT: { type: "US_SALES_TAX_PERMIT", label: "Sales tax permit", country: "US", example: "" },
  EU_VAT: { type: "EU_VAT", label: "EU VAT number", country: null, example: "DE123456789" },
  SA_VAT: { type: "SA_VAT", label: "VAT number", country: "SA", example: "300000000000003" },
  VAT: { type: "VAT", label: "VAT / GST number", country: null, example: "" },
  OTHER: { type: "OTHER", label: "Tax ID", country: null, example: "" },
});

export type TaxIdValidation =
  | { valid: true; normalized: string; derived?: { regionCode?: string; pan?: string } }
  | { valid: false; reason: "format" | "checksum" | "state_code" | "empty" };

const EU_PREFIXES = "AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI";

/** UK VAT check: weights 8..2 on the first 7 digits plus the 2-digit check; remainder 0, or 42/55 for newer series. */
function gbVatChecksumOk(nine: string): boolean {
  const weights = [8, 7, 6, 5, 4, 3, 2, 10, 1];
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += weights[i]! * Number(nine[i]);
  const remainder = sum % 97;
  return Number(nine.slice(0, 3)) >= 100 ? [0, 42, 55].includes(remainder) : remainder === 0;
}

export function validateTaxId(type: TaxIdType, raw: string): TaxIdValidation {
  const compact = raw.replace(/[\s.-]/g, "").toUpperCase();
  if (!compact) return { valid: false, reason: "empty" };
  switch (type) {
    case "IN_GSTIN": {
      const r = validateGstin(compact);
      if (!r.valid) return { valid: false, reason: r.reason as "format" | "checksum" | "state_code" };
      return {
        valid: true,
        normalized: compact,
        derived: { regionCode: r.stateCode, pan: compact.slice(2, 12) },
      };
    }
    case "IN_PAN":
      return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(compact)
        ? { valid: true, normalized: compact }
        : { valid: false, reason: "format" };
    case "AE_TRN":
      return /^\d{15}$/.test(compact)
        ? { valid: true, normalized: compact }
        : { valid: false, reason: "format" };
    case "SA_VAT":
      return /^3\d{13}3$/.test(compact)
        ? { valid: true, normalized: compact }
        : { valid: false, reason: "format" };
    case "GB_VAT": {
      const n = compact.replace(/^(GB|XI)/, "");
      if (/^(GD[0-4]\d{2}|HA[5-9]\d{2})$/.test(n)) return { valid: true, normalized: `GB${n}` };
      if (!/^(\d{9}|\d{12})$/.test(n)) return { valid: false, reason: "format" };
      if (!gbVatChecksumOk(n.slice(0, 9))) return { valid: false, reason: "checksum" };
      return { valid: true, normalized: `${compact.startsWith("XI") ? "XI" : "GB"}${n}` };
    }
    case "US_EIN":
      return /^\d{9}$/.test(compact) && !compact.startsWith("00")
        ? { valid: true, normalized: `${compact.slice(0, 2)}-${compact.slice(2)}` }
        : { valid: false, reason: "format" };
    case "EU_VAT":
      return new RegExp(`^(${EU_PREFIXES})[A-Z0-9+*]{2,12}$`).test(compact)
        ? { valid: true, normalized: compact }
        : { valid: false, reason: "format" };
    case "US_SALES_TAX_PERMIT":
    case "VAT":
    case "OTHER": {
      const value = raw.trim().toUpperCase();
      return /^[A-Z0-9][A-Z0-9 ./-]{1,39}$/.test(value)
        ? { valid: true, normalized: value }
        : { valid: false, reason: "format" };
    }
    default: {
      const never: never = type;
      throw new Error(`Unknown tax ID type ${String(never)}`);
    }
  }
}
