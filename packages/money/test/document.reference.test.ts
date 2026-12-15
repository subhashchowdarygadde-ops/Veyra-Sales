import { describe, expect, it } from "vitest";
import { calculateDocument, getCurrency } from "../src/index.js";

/**
 * Independent verification (FIN-010): an integer-only (BigInt paise) re-implementation of the
 * tax-exclusive calculation, written without decimal.js, compared against the engine on
 * thousands of seeded random documents.
 */

const HALF_UP = (n: bigint, d: bigint): bigint => (2n * n + d) / (2n * d); // n, d >= 0

function toScaled(value: string, scale: number): bigint {
  const [int, frac = ""] = value.split(".");
  return BigInt(int! + frac.padEnd(scale, "0").slice(0, scale));
}

function fmt(paise: bigint): string {
  const s = paise.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

function referenceCalc(lines: { qty: string; price: string; discPct: string; rates: string[] }[]) {
  let taxableTotal = 0n;
  let taxTotal = 0n;
  for (const l of lines) {
    // qty (4dp) × price (4dp) = 8dp -> paise: divide by 10^6
    const gross = HALF_UP(toScaled(l.qty, 4) * toScaled(l.price, 4), 1_000_000n);
    const disc = HALF_UP(gross * toScaled(l.discPct, 2), 10_000n);
    const taxable = gross - disc;
    taxableTotal += taxable;
    for (const r of l.rates) taxTotal += HALF_UP(taxable * toScaled(r, 2), 10_000n);
  }
  return {
    taxableTotal: fmt(taxableTotal),
    taxTotal: fmt(taxTotal),
    grandTotal: fmt(taxableTotal + taxTotal),
  };
}

// Small deterministic PRNG (mulberry32) so failures are reproducible.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const decimalString = (rand: () => number, maxInt: number, dp: number) => {
  const int = Math.floor(rand() * maxInt);
  const frac = Math.floor(rand() * 10 ** dp)
    .toString()
    .padStart(dp, "0");
  return dp === 0 ? String(int) : `${int}.${frac}`;
};

describe("calculateDocument vs integer reference implementation", () => {
  it("matches on 3,000 random tax-exclusive documents", () => {
    const rand = rng(20261214);
    const rateSets = [["9", "9"], ["18"], ["2.5", "2.5"], ["28", "12"], [], ["0.25"]];
    for (let n = 0; n < 3000; n++) {
      const lines = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => ({
        qty: (Number(decimalString(rand, 500, 4)) === 0 ? "1" : decimalString(rand, 500, 4)).replace(
          /^0\.0000$/,
          "1",
        ),
        price: decimalString(rand, 100_000, 4),
        discPct: rand() < 0.5 ? "0" : decimalString(rand, 100, 2),
        rates: rateSets[Math.floor(rand() * rateSets.length)]!,
      }));
      const expected = referenceCalc(lines);
      const actual = calculateDocument({
        currency: getCurrency("INR"),
        pricesIncludeTax: false,
        lines: lines.map((l) => ({
          quantity: l.qty,
          unitPrice: l.price,
          discount: l.discPct === "0" ? null : { type: "percent" as const, value: l.discPct },
          taxes: l.rates.map((rate) => ({ type: "IGST" as const, rate })),
        })),
      });
      expect(
        { taxableTotal: actual.taxableTotal, taxTotal: actual.taxTotal, grandTotal: actual.grandTotal },
        `document #${n}`,
      ).toEqual(expected);
    }
  });
});
