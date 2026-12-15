import { describe, expect, it } from "vitest";
import { calculateDocument, getCurrency, resolveGstComponents, MoneyError } from "../src/index.js";

const INR = getCurrency("INR");
const intra18 = resolveGstComponents({
  supplierStateCode: "29",
  placeOfSupplyStateCode: "29",
  supplyType: "regular",
  gstRate: "18",
}).components;
const inter18 = resolveGstComponents({
  supplierStateCode: "29",
  placeOfSupplyStateCode: "27",
  supplyType: "regular",
  gstRate: "18",
}).components;

// Expected values below were computed by hand; the working is in the comments.
describe("calculateDocument: tax-exclusive", () => {
  it("intra-state with line discount, fractional quantity and round-off (FIN-001)", () => {
    const result = calculateDocument({
      currency: INR,
      pricesIncludeTax: false,
      roundOffToWhole: true,
      lines: [
        // 2 × 1500.00 = 3000.00; 10 % = 300.00; taxable 2700.00; 9 % = 243.00 each
        { quantity: "2", unitPrice: "1500.00", discount: { type: "percent", value: "10" }, taxes: intra18 },
        // 1.5 × 999.99 = 1499.985 -> 1499.99; 9 % = 134.9991 -> 135.00 each
        { quantity: "1.5", unitPrice: "999.99", taxes: intra18 },
      ],
    });
    expect(result.lines[0]).toMatchObject({
      gross: "3000.00",
      lineDiscount: "300.00",
      taxable: "2700.00",
      taxTotal: "486.00",
      total: "3186.00",
    });
    expect(result.lines[1]).toMatchObject({
      gross: "1499.99",
      taxable: "1499.99",
      taxTotal: "270.00",
      total: "1769.99",
    });
    expect(result.subtotal).toBe("4499.99");
    expect(result.discountTotal).toBe("300.00");
    expect(result.taxableTotal).toBe("4199.99");
    expect(result.taxTotals).toEqual([
      { type: "CGST", rate: "9", amount: "378.00" },
      { type: "SGST", rate: "9", amount: "378.00" },
    ]);
    expect(result.taxTotal).toBe("756.00");
    // 4955.99 -> 4956.00, round-off +0.01
    expect(result.roundOff).toBe("0.01");
    expect(result.grandTotal).toBe("4956.00");
  });

  it("inter-state IGST with a fixed document discount allocated by largest remainder (FIN-002)", () => {
    const result = calculateDocument({
      currency: INR,
      pricesIncludeTax: false,
      documentDiscount: { type: "amount", value: "100.00" },
      lines: [
        { quantity: "1", unitPrice: "3000.00", taxes: inter18 },
        { quantity: "1", unitPrice: "1000.00", taxes: inter18 },
        { quantity: "1", unitPrice: "500.00", taxes: inter18 },
      ],
    });
    // 100.00 over 3000/1000/500: 66.666.., 22.222.., 11.111.. -> 66.67, 22.22, 11.11
    expect(result.lines.map((l) => l.documentDiscount)).toEqual(["66.67", "22.22", "11.11"]);
    // taxable 2933.33, 977.78, 488.89; IGST 527.9994->528.00, 176.0004->176.00, 88.0002->88.00
    expect(result.lines.map((l) => l.taxable)).toEqual(["2933.33", "977.78", "488.89"]);
    expect(result.lines.map((l) => l.taxTotal)).toEqual(["528.00", "176.00", "88.00"]);
    expect(result.discountTotal).toBe("100.00");
    expect(result.taxableTotal).toBe("4400.00");
    expect(result.taxTotals).toEqual([{ type: "IGST", rate: "18", amount: "792.00" }]);
    expect(result.roundOff).toBe("0.00");
    expect(result.grandTotal).toBe("5192.00");
  });

  it("percent document discount stacks after line discount (FIN-003)", () => {
    const result = calculateDocument({
      currency: INR,
      pricesIncludeTax: false,
      documentDiscount: { type: "percent", value: "5" },
      // 10 × 250.00 = 2500.00; line 20 % = 500.00 -> 2000.00; doc 5 % = 100.00 -> 1900.00; IGST 342.00
      lines: [
        { quantity: "10", unitPrice: "250.00", discount: { type: "percent", value: "20" }, taxes: inter18 },
      ],
    });
    expect(result.lines[0]).toMatchObject({
      lineDiscount: "500.00",
      documentDiscount: "100.00",
      taxable: "1900.00",
      taxTotal: "342.00",
    });
    expect(result.grandTotal).toBe("2242.00");
  });

  it("supports zero-tax lines and cess (FIN-004)", () => {
    const cess = resolveGstComponents({
      supplierStateCode: "29",
      placeOfSupplyStateCode: "33",
      supplyType: "regular",
      gstRate: "28",
      cessRate: "12",
    }).components;
    const result = calculateDocument({
      currency: INR,
      pricesIncludeTax: false,
      lines: [
        // 1000.00: IGST 280.00, CESS 120.00
        { quantity: "1", unitPrice: "1000.00", taxes: cess },
        { quantity: "3", unitPrice: "10.00", taxes: [] },
      ],
    });
    expect(result.taxTotals).toEqual([
      { type: "IGST", rate: "28", amount: "280.00" },
      { type: "CESS", rate: "12", amount: "120.00" },
    ]);
    expect(result.grandTotal).toBe("1430.00");
  });
});

describe("calculateDocument: tax-inclusive", () => {
  it("back-calculates an exact taxable value (FIN-005)", () => {
    const result = calculateDocument({
      currency: INR,
      pricesIncludeTax: true,
      lines: [{ quantity: "1", unitPrice: "1180.00", taxes: intra18 }],
    });
    expect(result.lines[0]).toMatchObject({ taxable: "1000.00", taxTotal: "180.00", total: "1180.00" });
  });

  it("absorbs a rounding residual so the line still equals the inclusive price (FIN-006)", () => {
    // 100.00 / 1.18 = 84.7457.. -> 84.75; 9 % of 84.75 = 7.6275 -> 7.63 twice = 100.01; residual -0.01
    // goes to the first largest component (CGST).
    const result = calculateDocument({
      currency: INR,
      pricesIncludeTax: true,
      lines: [{ quantity: "1", unitPrice: "100.00", taxes: intra18 }],
    });
    expect(result.lines[0]!.taxable).toBe("84.75");
    expect(result.lines[0]!.taxes).toEqual([
      { type: "CGST", rate: "9", amount: "7.62" },
      { type: "SGST", rate: "9", amount: "7.63" },
    ]);
    expect(result.lines[0]!.total).toBe("100.00");
    expect(result.grandTotal).toBe("100.00");
  });
});

describe("calculateDocument: validation", () => {
  const line = { quantity: "1", unitPrice: "10.00", taxes: [] };
  const expectCode = (fn: () => unknown, code: string) => {
    try {
      fn();
      throw new Error("expected a MoneyError");
    } catch (e) {
      expect(e).toBeInstanceOf(MoneyError);
      expect((e as MoneyError).code).toBe(code);
    }
  };
  it("rejects floats, empty documents and invalid discounts (FIN-007)", () => {
    expectCode(() => calculateDocument({ currency: INR, pricesIncludeTax: false, lines: [] }), "no_lines");
    expectCode(
      () =>
        calculateDocument({
          currency: INR,
          pricesIncludeTax: false,
          lines: [{ ...line, unitPrice: 10.5 as unknown as string }],
        }),
      "invalid_decimal",
    );
    expectCode(
      () =>
        calculateDocument({ currency: INR, pricesIncludeTax: false, lines: [{ ...line, quantity: "0" }] }),
      "non_positive_quantity",
    );
    expectCode(
      () =>
        calculateDocument({
          currency: INR,
          pricesIncludeTax: false,
          lines: [{ ...line, discount: { type: "percent", value: "101" } }],
        }),
      "discount_over_100",
    );
    expectCode(
      () =>
        calculateDocument({
          currency: INR,
          pricesIncludeTax: false,
          lines: [{ ...line, discount: { type: "amount", value: "10.01" } }],
        }),
      "discount_exceeds_amount",
    );
    expectCode(
      () =>
        calculateDocument({
          currency: INR,
          pricesIncludeTax: false,
          lines: [{ ...line, discount: { type: "amount", value: "1.001" } }],
        }),
      "discount_precision",
    );
  });
});
