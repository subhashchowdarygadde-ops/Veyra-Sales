import type { Currency } from "./currency.js";
import { Decimal, MoneyError, formatFixed, roundMoney, toDecimal, type DecimalInput } from "./decimal.js";
import type { DocumentResult, TaxAmount } from "./document.js";

/**
 * Credit note calculation. A credit note reverses part (or all) of the taxable value of invoice
 * lines, at the tax rates and components of the original invoice (same place of supply, same
 * supply type). Spec: docs/finance/calculation-rules-and-gst.md §8a.
 *
 * Exactness rule: when a line credits everything that is still creditable on the original line,
 * its tax is the original tax minus the tax already credited, component by component. So a set of
 * credit notes that together credit a whole invoice always reverses exactly the invoice's tax, even
 * for tax-inclusive invoices where tax was back-calculated with a rounding residual.
 */
export interface CreditLineInput {
  /** Taxable value to credit on this line (exclusive of tax). */
  taxable: DecimalInput;
  /** The original invoice line. */
  source: { taxable: DecimalInput; taxes: TaxAmount[] };
  /** What earlier issued credit notes already credited on the same invoice line. */
  alreadyCredited: { taxable: DecimalInput; taxes: TaxAmount[] };
}

export interface CreditNoteInput {
  currency: Currency;
  lines: CreditLineInput[];
  roundOffToWhole?: boolean;
}

const ZERO = new Decimal(0);
const HUNDRED = new Decimal(100);
const key = (t: { type: string; rate: DecimalInput }) => `${t.type}@${new Decimal(t.rate).toString()}`;

export function calculateCreditNote(input: CreditNoteInput): DocumentResult {
  const mu = input.currency.minorUnits;
  if (input.lines.length === 0) throw new MoneyError("no_lines", "A credit note needs at least one line");
  const lines = input.lines.map((line, i) => {
    const field = `lines[${i}].taxable`;
    const taxable = toDecimal(line.taxable, field);
    if (!taxable.greaterThan(0)) throw new MoneyError("non_positive_amount", `${field} must be > 0`);
    if (!roundMoney(taxable, mu).equals(taxable))
      throw new MoneyError("amount_precision", `${field} has more decimals than the currency allows`);
    const sourceTaxable = toDecimal(line.source.taxable, `lines[${i}].source.taxable`);
    const creditedTaxable = toDecimal(line.alreadyCredited.taxable, `lines[${i}].alreadyCredited.taxable`);
    const remaining = sourceTaxable.minus(creditedTaxable);
    if (taxable.greaterThan(remaining))
      throw new MoneyError(
        "exceeds_creditable",
        `${field} exceeds what can still be credited on this line (${formatFixed(remaining, mu)})`,
      );
    const credited = new Map(line.alreadyCredited.taxes.map((t) => [key(t), toDecimal(t.amount)]));
    const final = taxable.equals(remaining);
    const taxes = line.source.taxes.map((t) => {
      const rate = toDecimal(t.rate);
      const left = toDecimal(t.amount).minus(credited.get(key(t)) ?? ZERO);
      const proportional = roundMoney(taxable.times(rate).dividedBy(HUNDRED), mu);
      const amount = final ? left : Decimal.min(proportional, left);
      return { type: t.type, rate, amount: Decimal.max(amount, ZERO) };
    });
    const taxTotal = taxes.reduce((a, t) => a.plus(t.amount), ZERO);
    return { taxable, taxes, taxTotal, total: taxable.plus(taxTotal) };
  });

  const taxableTotal = lines.reduce((a, l) => a.plus(l.taxable), ZERO);
  const byComponent = new Map<string, { type: TaxAmount["type"]; rate: Decimal; amount: Decimal }>();
  for (const l of lines)
    for (const t of l.taxes) {
      const k = key(t);
      const e = byComponent.get(k);
      if (e) e.amount = e.amount.plus(t.amount);
      else byComponent.set(k, { ...t });
    }
  const taxTotals = [...byComponent.values()];
  const taxTotal = taxTotals.reduce((a, t) => a.plus(t.amount), ZERO);
  const preRound = taxableTotal.plus(taxTotal);
  const roundOff = input.roundOffToWhole
    ? preRound.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).minus(preRound)
    : ZERO;
  const f = (d: Decimal) => formatFixed(d, mu);
  return {
    currency: input.currency.code,
    lines: lines.map((l) => ({
      gross: f(l.taxable),
      lineDiscount: f(ZERO),
      documentDiscount: f(ZERO),
      taxable: f(l.taxable),
      taxes: l.taxes.map((t) => ({ type: t.type, rate: t.rate.toString(), amount: f(t.amount) })),
      taxTotal: f(l.taxTotal),
      total: f(l.total),
    })),
    subtotal: f(taxableTotal),
    discountTotal: f(ZERO),
    taxableTotal: f(taxableTotal),
    taxTotals: taxTotals.map((t) => ({ type: t.type, rate: t.rate.toString(), amount: f(t.amount) })),
    taxTotal: f(taxTotal),
    roundOff: f(roundOff),
    grandTotal: f(preRound.plus(roundOff)),
  };
}
