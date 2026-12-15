import { Decimal, MoneyError, toDecimal, type DecimalInput } from "./decimal.js";

/**
 * Invoice balance and payment-status derivation. Spec: docs/finance/calculation-rules-and-gst.md §8–9.
 *
 * balance_due = grand_total − Σ payment allocations − Σ credit-note applications
 */
export interface BalanceInput {
  grandTotal: DecimalInput;
  allocations: DecimalInput[];
  creditApplications: DecimalInput[];
}

export function computeBalanceDue(input: BalanceInput): Decimal {
  const total = toDecimal(input.grandTotal, "grandTotal");
  const paid = input.allocations.reduce<Decimal>(
    (acc, a) => acc.plus(toDecimal(a, "allocation")),
    new Decimal(0),
  );
  const credited = input.creditApplications.reduce<Decimal>(
    (acc, a) => acc.plus(toDecimal(a, "creditApplication")),
    new Decimal(0),
  );
  const balance = total.minus(paid).minus(credited);
  if (balance.isNegative()) {
    throw new MoneyError("over_settled", "Allocations and credits exceed the invoice total");
  }
  return balance;
}

export type InvoiceStatus = "draft" | "issued" | "partially_paid" | "paid" | "void";

/** Stored status after a settlement change. Draft and void are never changed by settlement. */
export function settlementStatus(
  current: InvoiceStatus,
  grandTotal: DecimalInput,
  balanceDue: Decimal,
): InvoiceStatus {
  if (current === "draft" || current === "void") return current;
  if (balanceDue.isZero()) return "paid";
  if (balanceDue.lessThan(toDecimal(grandTotal))) return "partially_paid";
  return "issued";
}

/**
 * Overdue is derived, never stored. `today` and `dueDate` are calendar dates (YYYY-MM-DD) in the
 * organization's timezone, so plain string comparison is correct.
 */
export function isOverdue(
  status: InvoiceStatus,
  dueDate: string,
  today: string,
  balanceDue: Decimal,
): boolean {
  return (status === "issued" || status === "partially_paid") && dueDate < today && balanceDue.greaterThan(0);
}

export type AgeingBucket = "current" | "1_30" | "31_60" | "61_90" | "90_plus";

/** Ageing bucket by days past due. `daysPastDue <= 0` is current. */
export function ageingBucket(daysPastDue: number): AgeingBucket {
  if (daysPastDue <= 0) return "current";
  if (daysPastDue <= 30) return "1_30";
  if (daysPastDue <= 60) return "31_60";
  if (daysPastDue <= 90) return "61_90";
  return "90_plus";
}
