/**
 * Display formatting. Amounts arrive from the API as decimal strings and are formatted as strings:
 * they are never converted to JavaScript numbers, so no rounding error can appear on screen.
 */
const SYMBOL: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };

/** Indian digit grouping: 12,34,56,789.00 */
function groupIndian(int: string): string {
  if (int.length <= 3) return int;
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${last3}`;
}

export function formatMoney(value: string | null | undefined, currency = "INR"): string {
  if (value === null || value === undefined || value === "") return "—";
  const negative = value.startsWith("-");
  const [int = "0", frac = ""] = value.replace(/^-/, "").split(".");
  const grouped = currency === "INR" ? groupIndian(int) : int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${SYMBOL[currency] ?? `${currency} `}${grouped}.${frac.padEnd(2, "0").slice(0, 2)}`;
}

/** Compact amount for dense places like board columns: ₹4.5L, ₹1.2Cr. Display only. */
export function formatMoneyShort(value: string, currency = "INR"): string {
  if (currency !== "INR") return formatMoney(value, currency);
  const int = value.split(".")[0]!.replace("-", "");
  const digits = int.length;
  const scaled = (div: number, unit: string) => {
    const whole = int.slice(0, digits - div);
    const dec = int.slice(digits - div, digits - div + 1);
    return `₹${whole}${dec && dec !== "0" ? `.${dec}` : ""}${unit}`;
  };
  if (digits > 7) return scaled(7, "Cr");
  if (digits > 5) return scaled(5, "L");
  return formatMoney(value, currency);
}

export const formatDate = (iso: string | null | undefined) =>
  iso
    ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";

export const formatDateTime = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

export const fullName = (p: { first_name: string; last_name?: string | null }) =>
  [p.first_name, p.last_name].filter(Boolean).join(" ");

/** Value for <input type="datetime-local"> from an ISO instant, in the browser's timezone. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** ISO instant from a datetime-local value (interpreted in the browser's timezone). */
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);

export const humanize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
