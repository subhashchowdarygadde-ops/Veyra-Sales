import { Decimal, MoneyError, toDecimal, type DecimalInput } from "./decimal.js";

/**
 * GST state/UT codes as used in GSTINs and e-invoice "place of supply".
 * `utWithoutLegislature` UTs charge UTGST instead of SGST on intra-territory supplies.
 *
 * [Verify] against the current GSTN state-code master before statutory launch.
 */
export const GST_STATES: Readonly<Record<string, { name: string; utWithoutLegislature: boolean }>> =
  Object.freeze({
    "01": { name: "Jammu and Kashmir", utWithoutLegislature: false },
    "02": { name: "Himachal Pradesh", utWithoutLegislature: false },
    "03": { name: "Punjab", utWithoutLegislature: false },
    "04": { name: "Chandigarh", utWithoutLegislature: true },
    "05": { name: "Uttarakhand", utWithoutLegislature: false },
    "06": { name: "Haryana", utWithoutLegislature: false },
    "07": { name: "Delhi", utWithoutLegislature: false },
    "08": { name: "Rajasthan", utWithoutLegislature: false },
    "09": { name: "Uttar Pradesh", utWithoutLegislature: false },
    "10": { name: "Bihar", utWithoutLegislature: false },
    "11": { name: "Sikkim", utWithoutLegislature: false },
    "12": { name: "Arunachal Pradesh", utWithoutLegislature: false },
    "13": { name: "Nagaland", utWithoutLegislature: false },
    "14": { name: "Manipur", utWithoutLegislature: false },
    "15": { name: "Mizoram", utWithoutLegislature: false },
    "16": { name: "Tripura", utWithoutLegislature: false },
    "17": { name: "Meghalaya", utWithoutLegislature: false },
    "18": { name: "Assam", utWithoutLegislature: false },
    "19": { name: "West Bengal", utWithoutLegislature: false },
    "20": { name: "Jharkhand", utWithoutLegislature: false },
    "21": { name: "Odisha", utWithoutLegislature: false },
    "22": { name: "Chhattisgarh", utWithoutLegislature: false },
    "23": { name: "Madhya Pradesh", utWithoutLegislature: false },
    "24": { name: "Gujarat", utWithoutLegislature: false },
    "26": { name: "Dadra and Nagar Haveli and Daman and Diu", utWithoutLegislature: true },
    "27": { name: "Maharashtra", utWithoutLegislature: false },
    "29": { name: "Karnataka", utWithoutLegislature: false },
    "30": { name: "Goa", utWithoutLegislature: false },
    "31": { name: "Lakshadweep", utWithoutLegislature: true },
    "32": { name: "Kerala", utWithoutLegislature: false },
    "33": { name: "Tamil Nadu", utWithoutLegislature: false },
    "34": { name: "Puducherry", utWithoutLegislature: false },
    "35": { name: "Andaman and Nicobar Islands", utWithoutLegislature: true },
    "36": { name: "Telangana", utWithoutLegislature: false },
    "37": { name: "Andhra Pradesh", utWithoutLegislature: false },
    "38": { name: "Ladakh", utWithoutLegislature: true },
    "97": { name: "Other Territory", utWithoutLegislature: true },
  });

export const OTHER_TERRITORY_CODE = "97";

/**
 * A tax component code, e.g. "CGST", "SGST", "UTGST", "IGST", "CESS" (India GST), "VAT" (VAT regimes)
 * or a sales-tax jurisdiction code such as "STATE" or "CITY". Regimes decide which codes appear.
 */
export type TaxComponentType = string;

/** Component codes produced by the India GST regime. */
export type GstComponentType = "CGST" | "SGST" | "UTGST" | "IGST" | "CESS";

export interface TaxComponentRate {
  type: TaxComponentType;
  /** Percentage, e.g. "9" for 9 %. */
  rate: DecimalInput;
}

/**
 * - `regular`: domestic taxable supply.
 * - `sez_with_payment` / `export_with_payment`: zero-rated supply with IGST paid.
 * - `sez_lut` / `export_lut`: zero-rated under Letter of Undertaking, no tax charged.
 * - `exempt` / `nil_rated` / `non_gst`: no tax; category kept for reporting.
 */
export type SupplyType =
  | "regular"
  | "sez_with_payment"
  | "sez_lut"
  | "export_with_payment"
  | "export_lut"
  | "exempt"
  | "nil_rated"
  | "non_gst";

export interface GstResolutionInput {
  supplierStateCode: string;
  placeOfSupplyStateCode: string;
  supplyType: SupplyType;
  /** Total GST rate for the tax category, e.g. "18". Split into CGST+SGST/UTGST or used as IGST. */
  gstRate: DecimalInput;
  /** Optional compensation cess rate (ad valorem). */
  cessRate?: DecimalInput;
}

export interface GstResolution {
  interState: boolean;
  components: TaxComponentRate[];
}

export function assertStateCode(code: string, field: string): void {
  if (!GST_STATES[code])
    throw new MoneyError("invalid_state_code", `${field} is not a valid GST state code: ${code}`);
}

/**
 * Decide which GST components apply. This is the only place in the codebase that encodes the
 * intra-state vs inter-state rule; rates themselves always come from configuration.
 */
export function resolveGstComponents(input: GstResolutionInput): GstResolution {
  assertStateCode(input.supplierStateCode, "supplierStateCode");
  assertStateCode(input.placeOfSupplyStateCode, "placeOfSupplyStateCode");
  const gstRate = toDecimal(input.gstRate, "gstRate");
  const cessRate = input.cessRate === undefined ? new Decimal(0) : toDecimal(input.cessRate, "cessRate");
  if (gstRate.isNegative() || cessRate.isNegative()) {
    throw new MoneyError("negative_rate", "Tax rates must not be negative");
  }

  const zeroTax = ["sez_lut", "export_lut", "exempt", "nil_rated", "non_gst"].includes(input.supplyType);
  // SEZ and exports are always treated as inter-state (IGST) supplies.
  const forcedInterState = input.supplyType.startsWith("sez_") || input.supplyType.startsWith("export_");
  const interState = forcedInterState || input.supplierStateCode !== input.placeOfSupplyStateCode;

  if (zeroTax) return { interState, components: [] };

  const components: TaxComponentRate[] = [];
  if (interState) {
    components.push({ type: "IGST", rate: gstRate });
  } else {
    const half = gstRate.dividedBy(2);
    const state = GST_STATES[input.placeOfSupplyStateCode]!;
    components.push({ type: "CGST", rate: half });
    components.push({ type: state.utWithoutLegislature ? "UTGST" : "SGST", rate: half });
  }
  if (!cessRate.isZero()) components.push({ type: "CESS", rate: cessRate });
  return { interState, components };
}

const GSTIN_PATTERN = /^(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GSTIN_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Structural GSTIN validation: format, valid state code and the mod-36 check character.
 * This does not prove the GSTIN is active; that needs a GSTN lookup (separate integration).
 */
export function validateGstin(
  gstin: string,
): { valid: true; stateCode: string } | { valid: false; reason: string } {
  const value = gstin.trim().toUpperCase();
  const match = GSTIN_PATTERN.exec(value);
  if (!match) return { valid: false, reason: "format" };
  const stateCode = match[1]!;
  if (!GST_STATES[stateCode] || stateCode === OTHER_TERRITORY_CODE)
    return { valid: false, reason: "state_code" };
  if (gstinCheckCharacter(value.slice(0, 14)) !== value[14]) return { valid: false, reason: "checksum" };
  return { valid: true, stateCode };
}

export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const code = GSTIN_CHARSET.indexOf(first14[i]!);
    const product = code * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARSET[(36 - (sum % 36)) % 36]!;
}
