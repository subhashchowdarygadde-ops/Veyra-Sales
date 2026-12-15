import { allocateProRata } from "./allocation.js";
import type { Currency } from "./currency.js";
import { Decimal, MoneyError, formatFixed, roundMoney, toDecimal, type DecimalInput } from "./decimal.js";
import type { TaxComponentRate, TaxComponentType } from "./gst.js";

/**
 * Document calculation engine for quotations, sales orders, invoices, credit and debit notes.
 * The calculation order and rounding rules are specified in
 * docs/finance/calculation-rules-and-gst.md. Change that document together with this file.
 */

export interface Discount {
  type: "percent" | "amount";
  value: DecimalInput;
}

export interface LineInput {
  quantity: DecimalInput;
  unitPrice: DecimalInput;
  discount?: Discount | null;
  /** Resolved tax components for this line (see resolveGstComponents). Empty = no tax. */
  taxes: TaxComponentRate[];
}

export interface DocumentInput {
  currency: Currency;
  /** When true, unit prices include tax and taxable value is back-calculated. */
  pricesIncludeTax: boolean;
  lines: LineInput[];
  /** Document-level discount, applied before tax. */
  documentDiscount?: Discount | null;
  /** Round the grand total to a whole currency unit, recording the difference as round-off. */
  roundOffToWhole?: boolean;
}

export interface TaxAmount {
  type: TaxComponentType;
  rate: string;
  amount: string;
}

export interface LineResult {
  /** quantity × unit price, rounded. For tax-inclusive documents this amount includes tax. */
  gross: string;
  lineDiscount: string;
  documentDiscount: string;
  taxable: string;
  taxes: TaxAmount[];
  taxTotal: string;
  /** taxable + taxes. */
  total: string;
}

export interface DocumentResult {
  currency: string;
  lines: LineResult[];
  /** Σ gross. */
  subtotal: string;
  /** Σ (line discount + allocated document discount). */
  discountTotal: string;
  taxableTotal: string;
  taxTotals: TaxAmount[];
  taxTotal: string;
  roundOff: string;
  grandTotal: string;
}

const ZERO = new Decimal(0);
const HUNDRED = new Decimal(100);

function sum(values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), ZERO);
}

function discountAmount(
  base: Decimal,
  discount: Discount | null | undefined,
  mu: number,
  field: string,
): Decimal {
  if (!discount) return ZERO;
  const value = toDecimal(discount.value, `${field}.value`);
  if (value.isNegative()) throw new MoneyError("negative_discount", `${field} must not be negative`);
  if (discount.type === "percent") {
    if (value.greaterThan(HUNDRED)) throw new MoneyError("discount_over_100", `${field} cannot exceed 100%`);
    return roundMoney(base.times(value).dividedBy(HUNDRED), mu);
  }
  const amount = roundMoney(value, mu);
  if (!amount.equals(value)) {
    throw new MoneyError("discount_precision", `${field} has more decimals than the currency allows`);
  }
  if (amount.greaterThan(base))
    throw new MoneyError("discount_exceeds_amount", `${field} exceeds the amount`);
  return amount;
}

export function calculateDocument(input: DocumentInput): DocumentResult {
  const mu = input.currency.minorUnits;
  if (input.lines.length === 0) throw new MoneyError("no_lines", "A document needs at least one line");

  // Steps 1–3: gross, line discount, net.
  const prepared = input.lines.map((line, i) => {
    const quantity = toDecimal(line.quantity, `lines[${i}].quantity`);
    const unitPrice = toDecimal(line.unitPrice, `lines[${i}].unitPrice`);
    if (!quantity.greaterThan(0))
      throw new MoneyError("non_positive_quantity", `lines[${i}].quantity must be > 0`);
    if (unitPrice.isNegative())
      throw new MoneyError("negative_price", `lines[${i}].unitPrice must not be negative`);
    const rates = line.taxes.map((t, j) => {
      const rate = toDecimal(t.rate, `lines[${i}].taxes[${j}].rate`);
      if (rate.isNegative())
        throw new MoneyError("negative_rate", `lines[${i}].taxes[${j}].rate must not be negative`);
      return { type: t.type, rate };
    });
    const gross = roundMoney(quantity.times(unitPrice), mu);
    const lineDiscount = discountAmount(gross, line.discount, mu, `lines[${i}].discount`);
    return { gross, lineDiscount, net: gross.minus(lineDiscount), rates };
  });

  // Steps 4–5: document discount, allocated to lines.
  const nets = prepared.map((p) => p.net);
  let docDiscounts: Decimal[];
  const dd = input.documentDiscount;
  if (!dd) {
    docDiscounts = nets.map(() => ZERO);
  } else if (dd.type === "percent") {
    docDiscounts = nets.map((net, i) => discountAmount(net, dd, mu, `documentDiscount(line ${i})`));
  } else {
    const total = discountAmount(sum(nets), dd, mu, "documentDiscount");
    docDiscounts = allocateProRata(total, nets, mu);
  }

  // Step 6: taxable value and tax per component.
  const lines = prepared.map((p, i) => {
    const afterDiscounts = p.net.minus(docDiscounts[i]!);
    const rateSum = sum(p.rates.map((r) => r.rate));
    let taxable: Decimal;
    let taxes: { type: TaxComponentType; rate: Decimal; amount: Decimal }[];

    if (!input.pricesIncludeTax) {
      taxable = afterDiscounts;
      taxes = p.rates.map((r) => ({
        ...r,
        amount: roundMoney(taxable.times(r.rate).dividedBy(HUNDRED), mu),
      }));
    } else {
      // Tax-inclusive: back-calculate taxable value, then absorb any rounding residual in the
      // largest tax component so that taxable + taxes equals the inclusive amount exactly.
      taxable = roundMoney(afterDiscounts.dividedBy(HUNDRED.plus(rateSum).dividedBy(HUNDRED)), mu);
      taxes = p.rates.map((r) => ({
        ...r,
        amount: roundMoney(taxable.times(r.rate).dividedBy(HUNDRED), mu),
      }));
      const residual = afterDiscounts.minus(taxable).minus(sum(taxes.map((t) => t.amount)));
      if (!residual.isZero()) {
        if (taxes.length === 0) {
          taxable = taxable.plus(residual);
        } else {
          let largest = 0;
          taxes.forEach((t, j) => {
            if (t.amount.greaterThan(taxes[largest]!.amount)) largest = j;
          });
          taxes[largest]!.amount = taxes[largest]!.amount.plus(residual);
        }
      }
    }
    const taxTotal = sum(taxes.map((t) => t.amount));
    return { ...p, docDiscount: docDiscounts[i]!, taxable, taxes, taxTotal, total: taxable.plus(taxTotal) };
  });

  // Steps 7–10: document totals.
  const subtotal = sum(lines.map((l) => l.gross));
  const discountTotal = sum(lines.map((l) => l.lineDiscount.plus(l.docDiscount)));
  const taxableTotal = sum(lines.map((l) => l.taxable));

  const byComponent = new Map<string, { type: TaxComponentType; rate: Decimal; amount: Decimal }>();
  for (const line of lines) {
    for (const t of line.taxes) {
      const key = `${t.type}@${t.rate.toString()}`;
      const existing = byComponent.get(key);
      if (existing) existing.amount = existing.amount.plus(t.amount);
      else byComponent.set(key, { type: t.type, rate: t.rate, amount: t.amount });
    }
  }
  const taxTotals = [...byComponent.values()];
  const taxTotal = sum(taxTotals.map((t) => t.amount));
  const preRound = taxableTotal.plus(taxTotal);
  const roundOff = input.roundOffToWhole
    ? preRound.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).minus(preRound)
    : ZERO;

  const f = (d: Decimal) => formatFixed(d, mu);
  const fRate = (d: Decimal) => d.toString();
  return {
    currency: input.currency.code,
    lines: lines.map((l) => ({
      gross: f(l.gross),
      lineDiscount: f(l.lineDiscount),
      documentDiscount: f(l.docDiscount),
      taxable: f(l.taxable),
      taxes: l.taxes.map((t) => ({ type: t.type, rate: fRate(t.rate), amount: f(t.amount) })),
      taxTotal: f(l.taxTotal),
      total: f(l.total),
    })),
    subtotal: f(subtotal),
    discountTotal: f(discountTotal),
    taxableTotal: f(taxableTotal),
    taxTotals: taxTotals.map((t) => ({ type: t.type, rate: fRate(t.rate), amount: f(t.amount) })),
    taxTotal: f(taxTotal),
    roundOff: f(roundOff),
    grandTotal: f(preRound.plus(roundOff)),
  };
}
