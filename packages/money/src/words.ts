import { getCurrency } from "./currency.js";
import { Decimal, MoneyError, toDecimal, type DecimalInput } from "./decimal.js";

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowThousand(n: number, hyphen = true): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
    n %= 100;
  }
  if (n >= 20) {
    parts.push(
      n % 10 ? `${TENS[Math.floor(n / 10)]}${hyphen ? "-" : " "}${ONES[n % 10]}` : TENS[Math.floor(n / 10)]!,
    );
  } else if (n > 0) {
    parts.push(ONES[n]!);
  }
  return parts.join(" ");
}

/** International grouping: thousand, million, billion, trillion. */
function international(n: bigint): string {
  if (n === 0n) return "Zero";
  const scales = ["", "Thousand", "Million", "Billion", "Trillion", "Quadrillion"];
  const parts: string[] = [];
  let i = 0;
  while (n > 0n) {
    const chunk = Number(n % 1000n);
    if (chunk) parts.unshift(`${belowThousand(chunk)}${scales[i] ? ` ${scales[i]}` : ""}`);
    n /= 1000n;
    i++;
    if (i >= scales.length && n > 0n) throw new MoneyError("amount_too_large", "Amount too large for words");
  }
  return parts.join(" ");
}

/** Indian grouping: thousand, lakh, crore (crores repeat for larger values); no hyphens, as on Indian invoices. */
function indian(n: bigint): string {
  if (n === 0n) return "Zero";
  const parts: string[] = [];
  const crore = n / 10000000n;
  let rest = Number(n % 10000000n);
  if (crore > 0n) parts.push(`${indian(crore)} Crore`);
  const lakh = Math.floor(rest / 100000);
  rest %= 100000;
  if (lakh) parts.push(`${belowThousand(lakh, false)} Lakh`);
  const thousand = Math.floor(rest / 1000);
  rest %= 1000;
  if (thousand) parts.push(`${belowThousand(thousand, false)} Thousand`);
  if (rest) parts.push(belowThousand(rest, false));
  return parts.join(" ");
}

/**
 * Amount in words in English, e.g. "Dirhams One Thousand Two Hundred and Fifty Fils Only".
 * India: "Rupees Twelve Lakh Fifty Thousand and Five Paise Only" (the wording used since Phase 3).
 * `system` "indian" uses lakh and crore (India pack); "international" uses million and billion.
 */
export function amountInWords(
  amount: DecimalInput,
  currencyCode: string,
  system: "indian" | "international" = "international",
): string {
  const currency = getCurrency(currencyCode);
  const value = toDecimal(amount, "amount").toDecimalPlaces(currency.minorUnits, Decimal.ROUND_HALF_UP);
  if (value.isNegative())
    throw new MoneyError("negative_amount", "Amount in words needs a non-negative amount");
  const [whole, fraction = ""] = value.toFixed(currency.minorUnits).split(".");
  const say = system === "indian" ? indian : international;
  let text = `${currency.major} ${say(BigInt(whole!))}`;
  const minor = fraction ? BigInt(fraction) : 0n;
  if (minor > 0n && currency.minor) text += ` and ${say(minor)} ${currency.minor}`;
  return `${text} Only`;
}
