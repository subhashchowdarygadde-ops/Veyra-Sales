import { Decimal, MoneyError } from "./decimal.js";

/**
 * Split `total` across `weights` pro-rata so that the parts sum to `total` exactly at the
 * given precision. Uses the largest-remainder method; ties go to the earliest index, which
 * keeps the result deterministic.
 *
 * Used for document-level fixed discounts spread across lines.
 */
export function allocateProRata(total: Decimal, weights: Decimal[], minorUnits: number): Decimal[] {
  if (weights.length === 0) {
    if (!total.isZero()) throw new MoneyError("allocation_without_targets", "Cannot allocate to zero lines");
    return [];
  }
  if (weights.some((w) => w.isNegative())) {
    throw new MoneyError("negative_weight", "Allocation weights must not be negative");
  }
  const unit = new Decimal(1).dividedBy(new Decimal(10).pow(minorUnits));
  const totalUnits = total.dividedBy(unit);
  if (!totalUnits.isInteger()) {
    throw new MoneyError(
      "allocation_precision",
      `Total ${total.toString()} has more than ${minorUnits} decimals`,
    );
  }
  const weightSum = weights.reduce((acc, w) => acc.plus(w), new Decimal(0));
  if (weightSum.isZero()) {
    if (!total.isZero())
      throw new MoneyError("allocation_zero_weight", "Cannot allocate across zero-value lines");
    return weights.map(() => new Decimal(0));
  }

  const exact = weights.map((w) => totalUnits.times(w).dividedBy(weightSum));
  const floors = exact.map((e) => e.floor());
  let remaining = totalUnits.minus(floors.reduce((a, f) => a.plus(f), new Decimal(0))).toNumber();
  const order = exact
    .map((e, index) => ({ index, remainder: e.minus(e.floor()) }))
    .sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);

  const units = [...floors];
  for (const { index } of order) {
    if (remaining <= 0) break;
    units[index] = units[index]!.plus(1);
    remaining -= 1;
  }
  return units.map((u) => u.times(unit));
}
