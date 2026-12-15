import { isSupportedCurrency } from "@veyra-sales/money";
import { z } from "zod";

/**
 * Request fields shared by every sales document (quotations, invoices): currency, exchange rate,
 * tax treatment and place of supply. The document builder checks them against the organization's
 * tax regime; these schemas only check their shape.
 */
export const CurrencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isSupportedCurrency, "Choose a supported currency");

export const TaxTreatmentSchema = z.enum([
  // India GST supply types
  "regular",
  "sez_with_payment",
  "sez_lut",
  "export_with_payment",
  "export_lut",
  // VAT
  "standard",
  "zero_rated",
  "reverse_charge",
  "out_of_scope",
  // US sales tax
  "exempt",
  // No tax
  "none",
]);

export const TaxHeaderFields = {
  currency: CurrencyCode.optional(),
  /** Units of the organization's base currency per one unit of the document currency. */
  exchange_rate: z
    .string()
    .trim()
    .regex(/^\d{1,10}(\.\d{1,10})?$/, "Enter a rate such as 23.4512")
    .refine((v) => /[1-9]/.test(v), "The rate must be more than zero")
    .nullish(),
  tax_treatment: TaxTreatmentSchema.optional(),
  place_of_supply_region: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{1,3}$/, "Use the region code, such as 29 or DU")
    .nullish(),
  place_of_supply_country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Use a two-letter country code")
    .nullish(),
  sales_tax_rate_id: z.string().uuid().nullish(),
};

/** HSN/SAC in India, commodity or product codes elsewhere. The builder checks HSN/SAC for India. */
export const ItemCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9.\- ]{1,20}$/, "Use up to 20 letters, digits, dots or hyphens")
  .nullish()
  .or(z.literal("").transform(() => null));

/** A document number pattern; it must contain {SEQ}. */
export const NumberPattern = z
  .string()
  .regex(/^[A-Za-z0-9/{}-]{5,40}$/, "Use letters, digits, '/', '-' and tokens such as {PREFIX}, {FY}, {SEQ}")
  .refine((v) => v.includes("{SEQ}"), "The pattern must contain {SEQ}");
