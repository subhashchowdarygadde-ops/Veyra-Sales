import { isCountryCode, getCountryPack } from "./packs.js";

export interface AddressInput {
  country: string;
  line1: string;
  line2?: string | null;
  city: string;
  regionCode?: string | null;
  regionName?: string | null;
  postalCode?: string | null;
}

export type AddressIssue = {
  field: "country" | "regionCode" | "postalCode" | "line1" | "city";
  message: string;
};

/**
 * Validate an address against the country's format. Customers can be in any country: the rules
 * come from the customer's country pack, not the seller's. With `postalOptional`, a missing postal
 * code is accepted (CRM records are often incomplete); a postal code that is given must still fit
 * the country's format.
 */
export function validateAddress(
  address: AddressInput,
  options: { postalOptional?: boolean } = {},
): AddressIssue[] {
  const issues: AddressIssue[] = [];
  const country = address.country.toUpperCase();
  if (!isCountryCode(country)) return [{ field: "country", message: "Choose a country" }];
  const format = getCountryPack(country).address;
  if (!address.line1.trim()) issues.push({ field: "line1", message: "Enter the street address" });
  if (!address.city.trim()) issues.push({ field: "city", message: "Enter the city" });
  const region = address.regionCode?.trim() ?? "";
  if (format.regions) {
    if (region && !format.regions.some((r) => r.code === region))
      issues.push({ field: "regionCode", message: `Choose a valid ${format.regionLabel.toLowerCase()}` });
    if (!region && format.regionRequired)
      issues.push({ field: "regionCode", message: `${format.regionLabel} is required` });
  } else if (format.regionRequired && !region && !address.regionName?.trim()) {
    issues.push({ field: "regionCode", message: `${format.regionLabel} is required` });
  }
  const postal = address.postalCode?.trim() ?? "";
  if (!postal) {
    if (format.postalRequired && !options.postalOptional)
      issues.push({ field: "postalCode", message: `${format.postalLabel} is required` });
  } else if (format.postalPattern && !format.postalPattern.test(postal)) {
    issues.push({ field: "postalCode", message: `Enter a valid ${format.postalLabel}` });
  }
  return issues;
}

/** Name of a region code under the country's pack, or the code itself. */
export function regionName(country: string, code: string | null | undefined): string | null {
  if (!code) return null;
  const regions = getCountryPack(country).address.regions;
  return regions?.find((r) => r.code === code)?.name ?? code;
}
