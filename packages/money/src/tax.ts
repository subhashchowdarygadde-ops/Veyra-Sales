import { Decimal, MoneyError, toDecimal, type DecimalInput } from "./decimal.js";
import { resolveGstComponents, type SupplyType, type TaxComponentRate } from "./gst.js";

/**
 * Tax engine: decides which tax components apply to a document line under the seller's tax regime.
 * Rates always come from configuration (the organization's tax categories); this module only
 * encodes how a regime turns a configured rate into the components charged on a line.
 * The rules are documented in docs/finance/calculation-rules-and-gst.md §2b.
 *
 * - `in_gst`: India GST. CGST + SGST/UTGST within a state, IGST across states, SEZ and exports.
 * - `vat`: standard VAT/GST (UAE, UK, EU, GCC, Singapore, Malaysia SST in the simple case).
 * - `us_sales_tax`: US sales tax with manually configured jurisdiction rates.
 * - `none`: the seller is not registered for tax; no tax is charged.
 */
export type TaxRegimeId = "in_gst" | "vat" | "us_sales_tax" | "none";
export const TAX_REGIMES: readonly TaxRegimeId[] = ["in_gst", "vat", "us_sales_tax", "none"];

/**
 * How a tax category is treated, independent of regime.
 * - `taxable`: the configured rate applies.
 * - `zero_rated`: taxable at 0 % (shown with a 0 % rate; India "nil rated" maps here).
 * - `exempt`: exempt supply; no tax line.
 * - `out_of_scope`: outside the tax system (India "non-GST"); no tax line.
 */
export type TaxCategoryKind = "taxable" | "zero_rated" | "exempt" | "out_of_scope";
export const TAX_CATEGORY_KINDS: readonly TaxCategoryKind[] = [
  "taxable",
  "zero_rated",
  "exempt",
  "out_of_scope",
];

/**
 * Document-level treatment under a VAT regime.
 * - `standard`: domestic supply; category rates apply.
 * - `zero_rated`: the whole supply is zero-rated (for example exports of goods or services).
 * - `reverse_charge`: the customer accounts for the tax; no tax is charged on the document.
 * - `out_of_scope`: the supply is outside the seller's VAT system (for example place of supply abroad).
 */
export type VatTreatment = "standard" | "zero_rated" | "reverse_charge" | "out_of_scope";
export const VAT_TREATMENTS: readonly VatTreatment[] = [
  "standard",
  "zero_rated",
  "reverse_charge",
  "out_of_scope",
];

/** One configured rate component of a tax category, e.g. { code: "GST", rate: "18" } or { code: "VAT", rate: "5" }. */
export interface ConfiguredRate {
  code: string;
  rate: DecimalInput;
}

/** Notes a document must carry because of how tax was resolved. Templates turn them into wording. */
export type TaxNote = "reverse_charge" | "zero_rated_supply" | "export_under_lut" | "out_of_scope_supply";

export type TaxResolutionInput =
  | {
      regime: "in_gst";
      categoryKind: TaxCategoryKind;
      /** Configured components: "GST" (total rate, split by the regime) and optional "CESS". */
      rates: ConfiguredRate[];
      supplierStateCode: string;
      placeOfSupplyStateCode: string;
      supplyType: SupplyType;
    }
  | {
      regime: "vat";
      categoryKind: TaxCategoryKind;
      /** Configured components, usually one, e.g. { code: "VAT", rate: "20" }. */
      rates: ConfiguredRate[];
      treatment: VatTreatment;
    }
  | {
      regime: "us_sales_tax";
      categoryKind: TaxCategoryKind;
      /** Jurisdiction components chosen for the document, e.g. STATE 6.25 + CITY 2. */
      jurisdictionRates: ConfiguredRate[];
      /** The customer holds an exemption (resale or exempt organization certificate). */
      customerExempt: boolean;
    }
  | { regime: "none" };

export interface TaxResolution {
  components: TaxComponentRate[];
  /** India GST only: true for IGST supplies. */
  interState?: boolean;
  notes: TaxNote[];
}

const HUNDRED = new Decimal(100);

function checkedRates(rates: ConfiguredRate[], field: string): { code: string; rate: Decimal }[] {
  const seen = new Set<string>();
  return rates.map((r, i) => {
    const code = r.code.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(code))
      throw new MoneyError("invalid_tax_code", `${field}[${i}].code is not a valid tax component code`);
    if (seen.has(code)) throw new MoneyError("duplicate_tax_code", `${field} repeats component ${code}`);
    seen.add(code);
    const rate = toDecimal(r.rate, `${field}[${i}].rate`);
    if (rate.isNegative() || rate.greaterThan(HUNDRED))
      throw new MoneyError("invalid_rate", `${field}[${i}].rate must be between 0 and 100`);
    return { code, rate };
  });
}

/** Resolve the tax components for one line. Pure; the result is snapshotted on the line. */
export function resolveTax(input: TaxResolutionInput): TaxResolution {
  switch (input.regime) {
    case "none":
      return { components: [], notes: [] };

    case "in_gst": {
      const rates = checkedRates(input.rates, "rates");
      const unknown = rates.find((r) => r.code !== "GST" && r.code !== "CESS");
      if (unknown)
        throw new MoneyError("invalid_tax_code", `India GST does not use component ${unknown.code}`);
      const gst = rates.find((r) => r.code === "GST")?.rate ?? new Decimal(0);
      const cess = rates.find((r) => r.code === "CESS")?.rate;
      // Exempt, nil-rated and non-GST categories never carry tax; LUT and exports are handled by
      // resolveGstComponents.
      const noTax = input.categoryKind !== "taxable";
      const resolved = resolveGstComponents({
        supplierStateCode: input.supplierStateCode,
        placeOfSupplyStateCode: input.placeOfSupplyStateCode,
        supplyType: noTax ? "exempt" : input.supplyType,
        gstRate: gst,
        ...(cess ? { cessRate: cess } : {}),
      });
      const notes: TaxNote[] = input.supplyType.endsWith("_lut") ? ["export_under_lut"] : [];
      return { components: resolved.components, interState: resolved.interState, notes };
    }

    case "vat": {
      const rates = checkedRates(input.rates, "rates");
      if (input.treatment === "reverse_charge") return { components: [], notes: ["reverse_charge"] };
      if (input.treatment === "out_of_scope") return { components: [], notes: ["out_of_scope_supply"] };
      if (input.categoryKind === "exempt" || input.categoryKind === "out_of_scope")
        return { components: [], notes: [] };
      const zero = input.treatment === "zero_rated" || input.categoryKind === "zero_rated";
      if (rates.length === 0) {
        if (zero) throw new MoneyError("missing_rate", "A zero-rated VAT line needs a component code");
        throw new MoneyError("missing_rate", "A taxable VAT category needs a configured rate");
      }
      const components = rates.map((r) => ({ type: r.code, rate: zero ? new Decimal(0) : r.rate }));
      return { components, notes: input.treatment === "zero_rated" ? ["zero_rated_supply"] : [] };
    }

    case "us_sales_tax": {
      const rates = checkedRates(input.jurisdictionRates, "jurisdictionRates");
      if (input.customerExempt || input.categoryKind !== "taxable") return { components: [], notes: [] };
      return { components: rates.map((r) => ({ type: r.code, rate: r.rate })), notes: [] };
    }

    default: {
      const never: never = input;
      throw new MoneyError("unknown_regime", `Unknown tax regime ${JSON.stringify(never)}`);
    }
  }
}

/**
 * Convert a tax total into the regime's reporting currency (UK VAT must be stated in sterling, UAE
 * VAT in AED). `rate` is units of reporting currency per one unit of document currency.
 */
export function convertAmount(amount: DecimalInput, rate: DecimalInput, minorUnits: number): string {
  const a = toDecimal(amount, "amount");
  const r = toDecimal(rate, "rate");
  if (!r.greaterThan(0))
    throw new MoneyError("invalid_exchange_rate", "Exchange rate must be greater than 0");
  return a.times(r).toFixed(minorUnits, Decimal.ROUND_HALF_UP);
}
