import { describe, expect, it } from "vitest";
import {
  Decimal,
  ageingBucket,
  allocateProRata,
  computeBalanceDue,
  financialYearOf,
  formatDocumentNumber,
  gstinCheckCharacter,
  isOverdue,
  resolveGstComponents,
  settlementStatus,
  validateGstin,
  MoneyError,
} from "../src/index.js";

const d = (s: string) => new Decimal(s);

describe("resolveGstComponents (GST-001..006)", () => {
  it("splits intra-state supply into CGST + SGST", () => {
    const r = resolveGstComponents({
      supplierStateCode: "29",
      placeOfSupplyStateCode: "29",
      supplyType: "regular",
      gstRate: "18",
    });
    expect(r.interState).toBe(false);
    expect(r.components.map((c) => [c.type, c.rate.toString()])).toEqual([
      ["CGST", "9"],
      ["SGST", "9"],
    ]);
  });
  it("uses IGST for inter-state supply", () => {
    const r = resolveGstComponents({
      supplierStateCode: "29",
      placeOfSupplyStateCode: "07",
      supplyType: "regular",
      gstRate: "5",
    });
    expect(r.interState).toBe(true);
    expect(r.components.map((c) => [c.type, c.rate.toString()])).toEqual([["IGST", "5"]]);
  });
  it("uses UTGST inside a union territory without legislature", () => {
    const r = resolveGstComponents({
      supplierStateCode: "04",
      placeOfSupplyStateCode: "04",
      supplyType: "regular",
      gstRate: "18",
    });
    expect(r.components.map((c) => c.type)).toEqual(["CGST", "UTGST"]);
  });
  it("uses SGST in Delhi and Puducherry (UTs with legislature)", () => {
    for (const code of ["07", "34"]) {
      const r = resolveGstComponents({
        supplierStateCode: code,
        placeOfSupplyStateCode: code,
        supplyType: "regular",
        gstRate: "18",
      });
      expect(r.components.map((c) => c.type)).toEqual(["CGST", "SGST"]);
    }
  });
  it("treats SEZ with payment as IGST even within the same state, and LUT as zero tax", () => {
    const withPay = resolveGstComponents({
      supplierStateCode: "29",
      placeOfSupplyStateCode: "29",
      supplyType: "sez_with_payment",
      gstRate: "18",
    });
    expect(withPay.components.map((c) => c.type)).toEqual(["IGST"]);
    const lut = resolveGstComponents({
      supplierStateCode: "29",
      placeOfSupplyStateCode: "97",
      supplyType: "export_lut",
      gstRate: "18",
    });
    expect(lut).toEqual({ interState: true, components: [] });
  });
  it("rejects unknown state codes and negative rates", () => {
    expect(() =>
      resolveGstComponents({
        supplierStateCode: "99",
        placeOfSupplyStateCode: "29",
        supplyType: "regular",
        gstRate: "18",
      }),
    ).toThrow(MoneyError);
    expect(() =>
      resolveGstComponents({
        supplierStateCode: "29",
        placeOfSupplyStateCode: "29",
        supplyType: "regular",
        gstRate: "-1",
      }),
    ).toThrow(MoneyError);
  });
});

describe("validateGstin (GST-010)", () => {
  it("accepts a structurally valid GSTIN and returns its state code", () => {
    // Build a valid GSTIN from a PAN-shaped body using the published mod-36 algorithm.
    const body = "29ABCDE1234F1Z";
    const gstin = body + gstinCheckCharacter(body);
    expect(validateGstin(gstin)).toEqual({ valid: true, stateCode: "29" });
    expect(validateGstin(gstin.toLowerCase())).toEqual({ valid: true, stateCode: "29" });
  });
  it("accepts the widely published sample GSTIN 27AAPFU0939F1ZV", () => {
    expect(validateGstin("27AAPFU0939F1ZV")).toEqual({ valid: true, stateCode: "27" });
  });
  it("rejects bad format, state code and checksum", () => {
    expect(validateGstin("27AAPFU0939F1Z")).toEqual({ valid: false, reason: "format" });
    expect(validateGstin("99AAPFU0939F1ZV")).toEqual({ valid: false, reason: "state_code" });
    expect(validateGstin("27AAPFU0939F1ZA")).toEqual({ valid: false, reason: "checksum" });
  });
});

describe("allocateProRata (FIN-020)", () => {
  it("allocates exactly with largest remainder and deterministic ties", () => {
    expect(allocateProRata(d("0.02"), [d("1"), d("1"), d("1")], 2).map(String)).toEqual([
      "0.01",
      "0.01",
      "0",
    ]);
    expect(allocateProRata(d("10.00"), [d("1"), d("2"), d("3")], 2).map(String)).toEqual([
      "1.67",
      "3.33",
      "5",
    ]);
  });
  it("sums to the total for awkward weights", () => {
    const parts = allocateProRata(d("999.99"), [d("0.01"), d("12345.67"), d("7"), d("0.33")], 2);
    expect(parts.reduce((a, p) => a.plus(p), d("0")).toFixed(2)).toBe("999.99");
  });
});

describe("balances and status (FIN-030..033)", () => {
  it("computes balance due from allocations and credits", () => {
    const balance = computeBalanceDue({
      grandTotal: "1180.00",
      allocations: ["500.00", "180.00"],
      creditApplications: ["100.00"],
    });
    expect(balance.toFixed(2)).toBe("400.00");
  });
  it("refuses over-settlement", () => {
    expect(() =>
      computeBalanceDue({ grandTotal: "100.00", allocations: ["100.01"], creditApplications: [] }),
    ).toThrow(MoneyError);
  });
  it("derives stored status from balance", () => {
    expect(settlementStatus("issued", "100.00", d("100.00"))).toBe("issued");
    expect(settlementStatus("issued", "100.00", d("40.00"))).toBe("partially_paid");
    expect(settlementStatus("partially_paid", "100.00", d("0"))).toBe("paid");
    expect(settlementStatus("draft", "100.00", d("0"))).toBe("draft");
    expect(settlementStatus("void", "100.00", d("0"))).toBe("void");
  });
  it("treats a partially paid invoice past due as overdue while keeping its balance", () => {
    expect(isOverdue("partially_paid", "2026-12-01", "2026-12-14", d("40.00"))).toBe(true);
    expect(isOverdue("issued", "2026-12-14", "2026-12-14", d("40.00"))).toBe(false);
    expect(isOverdue("paid", "2026-12-01", "2026-12-14", d("0"))).toBe(false);
  });
  it("buckets ageing", () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(ageingBucket)).toEqual([
      "current",
      "1_30",
      "1_30",
      "31_60",
      "31_60",
      "61_90",
      "61_90",
      "90_plus",
    ]);
  });
});

describe("numbering (NUM-001..003)", () => {
  it("computes Indian financial years", () => {
    expect(financialYearOf("2026-12-14")).toBe("2026-27");
    expect(financialYearOf("2027-03-31")).toBe("2026-27");
    expect(financialYearOf("2027-04-01")).toBe("2027-28");
    expect(financialYearOf("2099-06-01")).toBe("2099-00");
    expect(financialYearOf("2026-06-01", 1)).toBe("2026");
  });
  it("formats numbers within 16 characters of allowed characters", () => {
    expect(formatDocumentNumber("INV/26-27/", 42, 5)).toBe("INV/26-27/00042");
    expect(() => formatDocumentNumber("INVOICE/2026-27/", 1, 5)).toThrow(MoneyError);
    expect(() => formatDocumentNumber("INV#", 1, 3)).toThrow(MoneyError);
  });
});
