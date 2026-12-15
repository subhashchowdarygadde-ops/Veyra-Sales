import { describe, expect, it } from "vitest";
import {
  CURRENCIES,
  MoneyError,
  amountInWords,
  calculateDocument,
  convertAmount,
  getCurrency,
  renderDocumentNumber,
  resolveTax,
} from "../src/index.js";

const comps = (r: ReturnType<typeof resolveTax>) => r.components.map((c) => [c.type, c.rate.toString()]);

describe("resolveTax: India GST regime (TAX-IN-001..003)", () => {
  it("TAX-IN-001 intra-state splits GST into CGST + SGST and adds cess", () => {
    const r = resolveTax({
      regime: "in_gst",
      categoryKind: "taxable",
      rates: [
        { code: "GST", rate: "28" },
        { code: "CESS", rate: "12" },
      ],
      supplierStateCode: "27",
      placeOfSupplyStateCode: "27",
      supplyType: "regular",
    });
    expect(comps(r)).toEqual([
      ["CGST", "14"],
      ["SGST", "14"],
      ["CESS", "12"],
    ]);
    expect(r.interState).toBe(false);
  });

  it("TAX-IN-002 inter-state gives IGST; export under LUT gives no tax and a note", () => {
    const base = {
      regime: "in_gst" as const,
      categoryKind: "taxable" as const,
      rates: [{ code: "GST", rate: "18" }],
      supplierStateCode: "29",
      placeOfSupplyStateCode: "27",
    };
    expect(comps(resolveTax({ ...base, supplyType: "regular" }))).toEqual([["IGST", "18"]]);
    const lut = resolveTax({ ...base, placeOfSupplyStateCode: "97", supplyType: "export_lut" });
    expect(lut.components).toEqual([]);
    expect(lut.notes).toEqual(["export_under_lut"]);
  });

  it("TAX-IN-003 non-taxable categories carry no tax; VAT codes are rejected", () => {
    const r = resolveTax({
      regime: "in_gst",
      categoryKind: "exempt",
      rates: [{ code: "GST", rate: "18" }],
      supplierStateCode: "29",
      placeOfSupplyStateCode: "29",
      supplyType: "regular",
    });
    expect(r.components).toEqual([]);
    expect(() =>
      resolveTax({
        regime: "in_gst",
        categoryKind: "taxable",
        rates: [{ code: "VAT", rate: "5" }],
        supplierStateCode: "29",
        placeOfSupplyStateCode: "29",
        supplyType: "regular",
      }),
    ).toThrow(MoneyError);
  });
});

describe("resolveTax: VAT regime (TAX-VAT-001..004)", () => {
  const vat20 = [{ code: "VAT", rate: "20" }];

  it("TAX-VAT-001 standard supply charges the configured rate", () => {
    expect(
      comps(resolveTax({ regime: "vat", categoryKind: "taxable", rates: vat20, treatment: "standard" })),
    ).toEqual([["VAT", "20"]]);
  });

  it("TAX-VAT-002 zero-rated category or supply shows VAT at 0 %", () => {
    expect(
      comps(resolveTax({ regime: "vat", categoryKind: "zero_rated", rates: vat20, treatment: "standard" })),
    ).toEqual([["VAT", "0"]]);
    const r = resolveTax({ regime: "vat", categoryKind: "taxable", rates: vat20, treatment: "zero_rated" });
    expect(comps(r)).toEqual([["VAT", "0"]]);
    expect(r.notes).toEqual(["zero_rated_supply"]);
  });

  it("TAX-VAT-003 reverse charge and out-of-scope supplies charge nothing and carry a note", () => {
    const rc = resolveTax({
      regime: "vat",
      categoryKind: "taxable",
      rates: vat20,
      treatment: "reverse_charge",
    });
    expect(rc).toEqual({ components: [], notes: ["reverse_charge"] });
    const oos = resolveTax({
      regime: "vat",
      categoryKind: "taxable",
      rates: vat20,
      treatment: "out_of_scope",
    });
    expect(oos).toEqual({ components: [], notes: ["out_of_scope_supply"] });
  });

  it("TAX-VAT-004 exempt has no tax line; invalid rates are rejected", () => {
    expect(
      resolveTax({ regime: "vat", categoryKind: "exempt", rates: vat20, treatment: "standard" }).components,
    ).toEqual([]);
    expect(() =>
      resolveTax({
        regime: "vat",
        categoryKind: "taxable",
        rates: [{ code: "VAT", rate: "120" }],
        treatment: "standard",
      }),
    ).toThrow(/between 0 and 100/);
    expect(() =>
      resolveTax({ regime: "vat", categoryKind: "taxable", rates: [], treatment: "standard" }),
    ).toThrow(MoneyError);
  });
});

describe("resolveTax: US sales tax and no-tax regimes (TAX-US-001, TAX-NONE-001)", () => {
  it("TAX-US-001 applies jurisdiction components unless exempt", () => {
    const jurisdictionRates = [
      { code: "STATE", rate: "6.25" },
      { code: "CITY", rate: "2" },
    ];
    expect(
      comps(
        resolveTax({
          regime: "us_sales_tax",
          categoryKind: "taxable",
          jurisdictionRates,
          customerExempt: false,
        }),
      ),
    ).toEqual([
      ["STATE", "6.25"],
      ["CITY", "2"],
    ]);
    expect(
      resolveTax({ regime: "us_sales_tax", categoryKind: "taxable", jurisdictionRates, customerExempt: true })
        .components,
    ).toEqual([]);
    expect(
      resolveTax({ regime: "us_sales_tax", categoryKind: "exempt", jurisdictionRates, customerExempt: false })
        .components,
    ).toEqual([]);
  });

  it("TAX-NONE-001 no tax", () => {
    expect(resolveTax({ regime: "none" })).toEqual({ components: [], notes: [] });
  });
});

describe("currencies and multi-currency documents (CUR-001..003)", () => {
  it("CUR-001 minor units follow ISO 4217", () => {
    expect(getCurrency("KWD").minorUnits).toBe(3);
    expect(getCurrency("JPY").minorUnits).toBe(0);
    expect(getCurrency("AED").minorUnits).toBe(2);
    expect(Object.keys(CURRENCIES)).toEqual(
      expect.arrayContaining(["INR", "USD", "GBP", "EUR", "AED", "SAR", "SGD", "MYR"]),
    );
    expect(() => getCurrency("XYZ")).toThrow(/Unsupported currency/);
  });

  it("CUR-002 a 3-decimal currency rounds lines and totals to fils", () => {
    const r = calculateDocument({
      currency: getCurrency("KWD"),
      pricesIncludeTax: false,
      lines: [{ quantity: "3", unitPrice: "1.2345", taxes: [{ type: "VAT", rate: "5" }] }],
    });
    expect(r.lines[0]!.gross).toBe("3.704");
    expect(r.taxTotal).toBe("0.185");
    expect(r.grandTotal).toBe("3.889");
  });

  it("CUR-003 a zero-decimal currency and a UAE VAT document", () => {
    const yen = calculateDocument({
      currency: getCurrency("JPY"),
      pricesIncludeTax: false,
      lines: [{ quantity: "1", unitPrice: "1234.6", taxes: [{ type: "VAT", rate: "10" }] }],
    });
    // 1234.6 rounds to 1235; 10 % is 123.5, rounded half-up to 124.
    expect([yen.subtotal, yen.taxTotal, yen.grandTotal]).toEqual(["1235", "124", "1359"]);
    const aed = calculateDocument({
      currency: getCurrency("AED"),
      pricesIncludeTax: true,
      lines: [{ quantity: "1", unitPrice: "105.00", taxes: [{ type: "VAT", rate: "5" }] }],
    });
    expect([aed.taxableTotal, aed.taxTotal, aed.grandTotal]).toEqual(["100.00", "5.00", "105.00"]);
  });

  it("CUR-004 converts a tax total into the reporting currency", () => {
    expect(convertAmount("200.00", "3.6725", 2)).toBe("734.50");
    expect(() => convertAmount("1.00", "0", 2)).toThrow(/greater than 0/);
  });
});

describe("amount in words (WORDS-001)", () => {
  it("uses Indian or international grouping and the currency's unit names", () => {
    expect(amountInWords("1180000.50", "INR", "indian")).toBe(
      "Rupees Eleven Lakh Eighty Thousand and Fifty Paise Only",
    );
    expect(amountInWords("1180000.50", "USD")).toBe(
      "Dollars One Million One Hundred Eighty Thousand and Fifty Cents Only",
    );
    expect(amountInWords("12.345", "KWD")).toBe("Dinars Twelve and Three Hundred Forty-Five Fils Only");
    expect(amountInWords("0", "AED")).toBe("Dirhams Zero Only");
    expect(amountInWords("250000000", "INR", "indian")).toBe("Rupees Twenty Five Crore Only");
    // Same wording as the Phase 3 India PDFs.
    expect(amountInWords("12345678.05", "INR", "indian")).toBe(
      "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Five Paise Only",
    );
  });
});

describe("renderDocumentNumber (NUM-010..012)", () => {
  const base = { prefix: "INV", date: "2026-12-15", sequence: 7, padding: 5 };
  it("NUM-010 renders the default pattern for April and calendar years", () => {
    expect(
      renderDocumentNumber({ ...base, pattern: "{PREFIX}/{FY}/{SEQ}", fyStartMonth: 4, maxLength: 16 }),
    ).toBe("INV/26-27/00007");
    expect(
      renderDocumentNumber({ ...base, pattern: "{PREFIX}-{YYYY}-{SEQ}", fyStartMonth: 1, maxLength: 30 }),
    ).toBe("INV-2026-00007");
    expect(
      renderDocumentNumber({ ...base, pattern: "{PREFIX}{YY}{MM}{SEQ}", fyStartMonth: 1, maxLength: 30 }),
    ).toBe("INV261200007");
  });

  it("NUM-011 enforces the pack's maximum length", () => {
    expect(() =>
      renderDocumentNumber({
        ...base,
        pattern: "{PREFIX}-{YYYY}-{MM}-{SEQ}",
        fyStartMonth: 4,
        maxLength: 16,
      }),
    ).toThrow(/exceeds 16/);
  });

  it("NUM-012 rejects unknown tokens and patterns without a sequence", () => {
    expect(() =>
      renderDocumentNumber({ ...base, pattern: "{PREFIX}-{DAY}-{SEQ}", fyStartMonth: 4, maxLength: 30 }),
    ).toThrow(/Unknown token/);
    expect(() =>
      renderDocumentNumber({ ...base, pattern: "{PREFIX}-{YYYY}", fyStartMonth: 4, maxLength: 30 }),
    ).toThrow(/must contain/);
  });
});
