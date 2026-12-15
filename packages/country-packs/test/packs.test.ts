import { describe, expect, it } from "vitest";
import { getCurrency, isSupportedCurrency, resolveTax } from "@veyra-sales/money";
import {
  COUNTRIES,
  DEDICATED_COUNTRIES,
  formatDate,
  formatMoney,
  getCountryPack,
  isValidLocale,
  isValidTimeZone,
  normalizePhone,
  regionName,
  todayIn,
  validateAddress,
  validateTaxId,
} from "../src/index.js";

describe("country list and packs (PACK-001..004)", () => {
  it("PACK-001 lists every ISO 3166-1 country once", () => {
    expect(COUNTRIES.length).toBe(249);
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(249);
    expect(COUNTRIES.find((c) => c.code === "AE")?.name).toBe("United Arab Emirates");
  });

  it("PACK-002 dedicated packs are internally consistent", () => {
    expect(DEDICATED_COUNTRIES).toEqual(["IN", "AE", "GB", "US"]);
    for (const code of DEDICATED_COUNTRIES) {
      const pack = getCountryPack(code);
      expect(isSupportedCurrency(pack.currency)).toBe(true);
      expect(isValidLocale(pack.locale)).toBe(true);
      expect(pack.timezone && isValidTimeZone(pack.timezone)).toBe(true);
      expect(pack.fyStartMonth).toBeGreaterThanOrEqual(1);
      expect(pack.numbering.defaultPattern).toContain("{SEQ}");
      // Every seeded category resolves under the pack's default regime.
      for (const cat of pack.defaultTaxCategories) {
        const regime = pack.taxRegimes[0]!;
        const r =
          regime === "in_gst"
            ? resolveTax({
                regime,
                categoryKind: cat.kind,
                rates: cat.rates,
                supplierStateCode: "29",
                placeOfSupplyStateCode: "29",
                supplyType: "regular",
              })
            : regime === "vat"
              ? cat.kind === "exempt" || cat.kind === "out_of_scope" || cat.rates.length
                ? resolveTax({ regime, categoryKind: cat.kind, rates: cat.rates, treatment: "standard" })
                : null
              : regime === "us_sales_tax"
                ? resolveTax({ regime, categoryKind: cat.kind, jurisdictionRates: [], customerExempt: false })
                : resolveTax({ regime: "none" });
        expect(r === null || Array.isArray(r.components)).toBe(true);
      }
    }
  });

  it("PACK-003 country defaults match the market", () => {
    const ae = getCountryPack("AE");
    expect([ae.currency, ae.taxRegimes[0], ae.invoice.taxReportingCurrency, ae.fyStartMonth]).toEqual([
      "AED",
      "vat",
      "AED",
      1,
    ]);
    const gb = getCountryPack("gb");
    expect([gb.currency, gb.invoice.taxReportingCurrency, gb.invoice.titleRegistered]).toEqual([
      "GBP",
      "GBP",
      "VAT Invoice",
    ]);
    const us = getCountryPack("US");
    expect([us.currency, us.taxRegimes[0], us.locale]).toEqual(["USD", "us_sales_tax", "en-US"]);
    const india = getCountryPack("IN");
    expect([india.numbering.maxLength, india.fyStartMonth, india.invoice.amountInWords]).toEqual([
      16,
      4,
      "indian",
    ]);
  });

  it("PACK-004 generic pack for other countries assumes no rates", () => {
    const sg = getCountryPack("SG");
    expect(sg.dedicated).toBe(false);
    expect(sg.currency).toBe("SGD");
    expect(sg.taxRegimes).toEqual(["vat", "none"]);
    expect(sg.defaultTaxCategories.every((c) => c.rates.every((r) => r.rate === "0"))).toBe(true);
    expect(getCountryPack("DE").registrationIdType).toBe("EU_VAT");
    expect(getCountryPack("SA").currency).toBe("SAR");
    expect(getCountryPack("FJ").currency).toBe("USD");
    expect(() => getCountryPack("ZZ")).toThrow(/Unknown country/);
    expect(getCurrency(getCountryPack("KW").currency).minorUnits).toBe(3);
  });
});

describe("tax ID validation (TAXID-001..006)", () => {
  it("TAXID-001 GSTIN with derived state and PAN", () => {
    const r = validateTaxId("IN_GSTIN", "29abcde1234f1z5");
    expect(r.valid).toBe(false); // wrong check character
    const ok = validateTaxId("IN_GSTIN", "27AAPFU0939F1ZV");
    expect(ok).toEqual({
      valid: true,
      normalized: "27AAPFU0939F1ZV",
      derived: { regionCode: "27", pan: "AAPFU0939F" },
    });
  });

  it("TAXID-002 UK VAT numbers: old and new check-digit series, branch and government formats", () => {
    expect(validateTaxId("GB_VAT", "GB 980 7806 84")).toEqual({ valid: true, normalized: "GB980780684" });
    // Constructed for the post-2010 series: 8×1 + 47 = 55, remainder 55 mod 97.
    expect(validateTaxId("GB_VAT", "100000047")).toEqual({ valid: true, normalized: "GB100000047" });
    expect(validateTaxId("GB_VAT", "000000047").valid).toBe(false);
    expect(validateTaxId("GB_VAT", "GB980780685")).toEqual({ valid: false, reason: "checksum" });
    expect(validateTaxId("GB_VAT", "GD001").valid).toBe(true);
    expect(validateTaxId("GB_VAT", "GB12345").valid).toBe(false);
  });

  it("TAXID-003 UAE TRN and Saudi VAT numbers", () => {
    expect(validateTaxId("AE_TRN", "100-1234-5670-0003")).toEqual({
      valid: true,
      normalized: "100123456700003",
    });
    expect(validateTaxId("AE_TRN", "12345").valid).toBe(false);
    expect(validateTaxId("SA_VAT", "300000000000003").valid).toBe(true);
    expect(validateTaxId("SA_VAT", "100000000000003").valid).toBe(false);
  });

  it("TAXID-004 US EIN and EU VAT formats", () => {
    expect(validateTaxId("US_EIN", "12-3456789")).toEqual({ valid: true, normalized: "12-3456789" });
    expect(validateTaxId("US_EIN", "00-3456789").valid).toBe(false);
    expect(validateTaxId("EU_VAT", "DE 123456789")).toEqual({ valid: true, normalized: "DE123456789" });
    expect(validateTaxId("EU_VAT", "US123456789").valid).toBe(false);
  });

  it("TAXID-005 PAN and free-form IDs", () => {
    expect(validateTaxId("IN_PAN", "aapfu0939f").valid).toBe(true);
    expect(validateTaxId("OTHER", "M2-1234567-8")).toEqual({ valid: true, normalized: "M2-1234567-8" });
    expect(validateTaxId("OTHER", " ").valid).toBe(false);
  });
});

describe("addresses and phones (ADDR-001..003, PHONE-001)", () => {
  it("ADDR-001 India needs a GST state and a 6-digit PIN", () => {
    expect(
      validateAddress({
        country: "IN",
        line1: "1 MG Road",
        city: "Bengaluru",
        regionCode: "29",
        postalCode: "560001",
      }),
    ).toEqual([]);
    const issues = validateAddress({
      country: "IN",
      line1: "1 MG Road",
      city: "Bengaluru",
      postalCode: "SW1A 1AA",
    });
    expect(issues.map((i) => i.field).sort()).toEqual(["postalCode", "regionCode"]);
    expect(regionName("IN", "29")).toBe("Karnataka");
  });

  it("ADDR-002 UAE has emirates and no postcode; UK needs a postcode and no region", () => {
    expect(
      validateAddress({ country: "AE", line1: "Office 1203, Tower A", city: "Dubai", regionCode: "DU" }),
    ).toEqual([]);
    expect(validateAddress({ country: "AE", line1: "x", city: "Dubai", regionCode: "XX" })[0]?.field).toBe(
      "regionCode",
    );
    expect(
      validateAddress({ country: "GB", line1: "10 Downing St", city: "London", postalCode: "SW1A 2AA" }),
    ).toEqual([]);
    expect(validateAddress({ country: "GB", line1: "10 Downing St", city: "London" })[0]?.field).toBe(
      "postalCode",
    );
  });

  it("ADDR-003 US needs a state and ZIP; other countries are permissive", () => {
    expect(
      validateAddress({
        country: "US",
        line1: "1 Market St",
        city: "San Francisco",
        regionCode: "CA",
        postalCode: "94105-1234",
      }),
    ).toEqual([]);
    expect(
      validateAddress({
        country: "US",
        line1: "1 Market St",
        city: "SF",
        regionCode: "CA",
        postalCode: "9410",
      })[0]?.field,
    ).toBe("postalCode");
    expect(
      validateAddress({ country: "SG", line1: "1 Raffles Pl", city: "Singapore", postalCode: "048616" }),
    ).toEqual([]);
    expect(validateAddress({ country: "QQ", line1: "x", city: "y" })[0]?.field).toBe("country");
  });

  it("PHONE-001 normalizes to E.164 with the default country, rejects invalid numbers", () => {
    expect(normalizePhone("98450 12345", "IN")).toMatchObject({ valid: true, e164: "+919845012345" });
    expect(normalizePhone("+971 50 123 4567")).toMatchObject({ valid: true, e164: "+971501234567" });
    expect(normalizePhone("020 7946 0958", "GB")).toMatchObject({ valid: true, e164: "+442079460958" });
    expect(normalizePhone("(415) 555-2671", "US")).toMatchObject({ valid: true, e164: "+14155552671" });
    expect(normalizePhone("12345", "US")).toEqual({ valid: false });
  });
});

describe("locale formatting (FMT-001..002)", () => {
  it("FMT-001 money follows locale and currency precision without floats", () => {
    expect(formatMoney("1234567.50", "INR", "en-IN")).toBe("₹12,34,567.50");
    expect(formatMoney("1234567.50", "USD", "en-US")).toBe("$1,234,567.50");
    expect(formatMoney("1234567.50", "GBP", "en-GB")).toBe("£1,234,567.50");
    expect(formatMoney("1234.5", "KWD", "en-US")).toMatch(/^KWD\s1,234\.500$/);
    expect(formatMoney("1234", "JPY", "en-US")).toBe("¥1,234");
    // A value beyond float precision keeps its digits.
    expect(formatMoney("90071992547409.99", "USD", "en-US")).toBe("$90,071,992,547,409.99");
  });

  it("FMT-002 dates follow locale; today is computed in the org timezone", () => {
    expect(formatDate("2026-12-05", "en-GB")).toBe("5 Dec 2026");
    expect(formatDate("2026-12-05", "en-US")).toBe("Dec 5, 2026");
    const instant = new Date("2026-12-15T21:30:00Z");
    expect(todayIn("Asia/Dubai", instant)).toBe("2026-12-16");
    expect(todayIn("America/New_York", instant)).toBe("2026-12-15");
  });
});
