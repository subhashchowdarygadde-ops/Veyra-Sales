import { describe, expect, it } from "vitest";
import {
  Decimal,
  MoneyError,
  calculateCreditNote,
  calculateDocument,
  getCurrency,
  resolveGstComponents,
  type TaxAmount,
} from "../src/index.js";

const INR = getCurrency("INR");
const intra18 = resolveGstComponents({
  supplierStateCode: "29",
  placeOfSupplyStateCode: "29",
  supplyType: "regular",
  gstRate: "18",
}).components;
const none: { taxable: string; taxes: TaxAmount[] } = { taxable: "0", taxes: [] };

describe("calculateCreditNote (FIN-040..043)", () => {
  it("FIN-040 credits part of a line at the original rates", () => {
    // Original line: taxable 10000.00, CGST 9% 900.00, SGST 9% 900.00.
    // Credit 2500.00 -> 9% = 225.00 each; total 2950.00.
    const r = calculateCreditNote({
      currency: INR,
      lines: [
        {
          taxable: "2500.00",
          source: {
            taxable: "10000.00",
            taxes: [
              { type: "CGST", rate: "9", amount: "900.00" },
              { type: "SGST", rate: "9", amount: "900.00" },
            ],
          },
          alreadyCredited: none,
        },
      ],
    });
    expect(r.taxableTotal).toBe("2500.00");
    expect(r.taxTotals).toEqual([
      { type: "CGST", rate: "9", amount: "225.00" },
      { type: "SGST", rate: "9", amount: "225.00" },
    ]);
    expect(r.grandTotal).toBe("2950.00");
  });

  it("FIN-041 successive credit notes reverse exactly the tax of a tax-inclusive invoice", () => {
    // Tax-inclusive invoice line: 3 × 99.99 = 299.97 at 18% intra-state. The engine back-calculates
    // taxable 254.21 and absorbs the residual in one component, so tax != round(taxable × rate).
    const invoice = calculateDocument({
      currency: INR,
      pricesIncludeTax: true,
      lines: [{ quantity: "3", unitPrice: "99.99", taxes: intra18 }],
    });
    const src = invoice.lines[0]!;
    expect(new Decimal(src.taxable).plus(src.taxTotal).toFixed(2)).toBe("299.97");
    const first = calculateCreditNote({
      currency: INR,
      lines: [{ taxable: "100.00", source: src, alreadyCredited: none }],
    });
    const rest = new Decimal(src.taxable).minus("100.00").toFixed(2);
    const second = calculateCreditNote({
      currency: INR,
      lines: [
        {
          taxable: rest,
          source: src,
          alreadyCredited: { taxable: "100.00", taxes: first.lines[0]!.taxes },
        },
      ],
    });
    // Together the two notes credit the invoice line exactly.
    expect(new Decimal(first.grandTotal).plus(second.grandTotal).toFixed(2)).toBe("299.97");
    for (const t of src.taxes) {
      const credited = [first, second]
        .map((n) => n.lines[0]!.taxes.find((x) => x.type === t.type)!.amount)
        .reduce((a, b) => a.plus(b), new Decimal(0));
      expect(credited.toFixed(2)).toBe(t.amount);
    }
  });

  it("FIN-042 a full credit with round-off matches the rounded invoice total", () => {
    const invoice = calculateDocument({
      currency: INR,
      pricesIncludeTax: false,
      roundOffToWhole: true,
      lines: [
        { quantity: "1.5", unitPrice: "999.99", taxes: intra18 },
        { quantity: "2", unitPrice: "333.33", taxes: intra18 },
      ],
    });
    const note = calculateCreditNote({
      currency: INR,
      roundOffToWhole: true,
      lines: invoice.lines.map((l) => ({ taxable: l.taxable, source: l, alreadyCredited: none })),
    });
    expect(note.grandTotal).toBe(invoice.grandTotal);
    expect(note.taxTotals).toEqual(invoice.taxTotals);
    expect(note.roundOff).toBe(invoice.roundOff);
  });

  it("FIN-043 refuses to credit more than is left on a line, zero amounts or sub-paise amounts", () => {
    const source = { taxable: "1000.00", taxes: [{ type: "IGST" as const, rate: "18", amount: "180.00" }] };
    const run = (taxable: string, already = none) =>
      calculateCreditNote({ currency: INR, lines: [{ taxable, source, alreadyCredited: already }] });
    expect(() => run("1000.01")).toThrow(MoneyError);
    expect(() =>
      run("600.00", { taxable: "500.00", taxes: [{ type: "IGST", rate: "18", amount: "90.00" }] }),
    ).toThrow(/still be credited/);
    expect(() => run("0")).toThrow(MoneyError);
    expect(() => run("10.005")).toThrow(MoneyError);
    expect(
      run("500.00", { taxable: "500.00", taxes: [{ type: "IGST", rate: "18", amount: "90.00" }] }).grandTotal,
    ).toBe("590.00");
  });
});
