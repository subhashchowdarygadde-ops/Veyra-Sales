import { createRequire } from "node:module";
import { formatAmount, getCountryPack, regionName } from "@veyra-sales/country-packs";
import { Decimal } from "@veyra-sales/money";
import PDFDocument from "pdfkit";
import { renderDocumentPdf, type PdfSnapshot } from "../../sales/index.js";
import type { BillingSettings } from "./billing-common.js";

/**
 * Billing PDFs. The title and particulars follow the seller's country pack:
 * - India GST: the CGST Rule 46 particulars [Verify with a CA]: supplier name, address and GSTIN;
 *   a unique serial number; date; recipient name, address and GSTIN; HSN/SAC; description; quantity
 *   and unit; value; taxable value after discount; rate and amount of each tax; place of supply with
 *   state; whether tax is payable on reverse charge; and a signature line. "Bill of Supply" when
 *   the seller is not registered.
 * - UK VAT (HMRC VAT Notice 700 §16.3 [Verify]) and UAE VAT (Executive Regulation Art. 59
 *   [Verify]): seller VAT number or TRN, customer number where registered, rate and VAT per rate,
 *   and the VAT total in GBP / AED when the invoice is in another currency.
 * - US: an invoice with sales tax by jurisdiction; no federal invoice format applies.
 */
type Json = Record<string, unknown>;

const branding = (s: BillingSettings) => ({
  accent_color: s.accent_color,
  logo_data_url: s.logo_data_url,
  footer_text: s.footer_text,
});

export function renderInvoicePdf(data: { invoice: Json; settings: BillingSettings }) {
  const inv = data.invoice as Json &
    PdfSnapshot & {
      number: string;
      status: string;
      effective_status: string;
      due_date: string;
      issued_at: Date | string;
      amount_paid: string;
      credits_applied: string;
      balance_due: string;
      reverse_charge: boolean;
      customer_po_number: string | null;
      supplier: { registered?: boolean; country?: string; gstin?: string | null; tax_id?: string | null };
    };
  // Snapshots from before the global model have no `registered` flag; a GSTIN meant registered.
  const registered = inv.supplier.registered ?? Boolean(inv.supplier.tax_id ?? inv.supplier.gstin);
  const pack = getCountryPack(inv.supplier.country ?? "IN");
  const title = (
    inv.tax_regime === "none"
      ? "Invoice"
      : registered
        ? pack.invoice.titleRegistered
        : pack.invoice.titleUnregistered
  ).toUpperCase();
  const meta: [string, string][] = [
    ["Invoice no.", inv.number],
    ["Invoice date", inv.issue_date],
    ["Due date", inv.due_date],
  ];
  if (inv.customer_po_number) meta.push(["Customer PO", inv.customer_po_number]);
  const stamp =
    inv.status === "paid"
      ? { text: "PAID", color: "#1a7f37" }
      : inv.status === "void"
        ? { text: "VOID", color: "#b42318" }
        : inv.effective_status === "overdue"
          ? { text: "OVERDUE", color: "#b42318" }
          : null;
  const summary: [string, string, boolean?][] = [];
  if (!new Decimal(inv.amount_paid).isZero()) summary.push(["Amount paid", inv.amount_paid]);
  if (!new Decimal(inv.credits_applied).isZero()) summary.push(["Credits applied", inv.credits_applied]);
  if (summary.length || inv.status !== "draft") summary.push(["Balance due", inv.balance_due, true]);
  return renderDocumentPdf({
    title,
    meta,
    stamp,
    issueDate: inv.issued_at ?? new Date(),
    number: inv.number ?? "DRAFT",
    footer: `${inv.number ?? "Draft"} · computer-generated invoice`,
    data: inv,
    branding: branding(data.settings),
    summary,
    sections: [
      ["Payment instructions", data.settings.payment_instructions],
      ["Terms and conditions", inv.terms],
      ["Notes", inv.notes],
    ],
    signature: true,
    // India GST asks every tax invoice to say whether tax is payable on reverse charge.
    showReverseCharge: registered && inv.tax_regime === "in_gst",
    reverseCharge: inv.reverse_charge,
    amountInWords: data.settings.show_amount_in_words,
  });
}

export function renderCreditNotePdf(data: { creditNote: Json; settings: BillingSettings }) {
  const cn = data.creditNote as Json & {
    number: string;
    status: string;
    issue_date: string;
    invoice_number: string;
    invoice_date: string;
    reason: string;
    reason_note: string | null;
    issued_at: Date | string | null;
    supplier: Json;
    customer: Json;
    currency: string;
    exchange_rate: string | null;
    tax_regime: string;
    tax_treatment: string;
    place_of_supply_region: string | null;
    place_of_supply_country: string | null;
    taxable_total: string;
    tax_totals: { type: string; rate: string; amount: string }[];
    tax_total: string;
    round_off: string;
    grand_total: string;
    items: PdfSnapshot["items"];
  };
  const snapshot: PdfSnapshot = {
    issue_date: cn.issue_date,
    prices_include_tax: false,
    currency: cn.currency,
    exchange_rate: cn.exchange_rate,
    tax_regime: cn.tax_regime,
    tax_treatment: cn.tax_treatment,
    place_of_supply_region: cn.place_of_supply_region,
    place_of_supply_country: cn.place_of_supply_country,
    supplier: cn.supplier,
    customer: cn.customer,
    subtotal: cn.taxable_total,
    discount_total: "0",
    taxable_total: cn.taxable_total,
    tax_totals: cn.tax_totals,
    tax_total: cn.tax_total,
    round_off: cn.round_off,
    grand_total: cn.grand_total,
    terms: null,
    notes: null,
    items: cn.items,
  };
  return renderDocumentPdf({
    title: "CREDIT NOTE",
    meta: [
      ["Credit note no.", cn.number ?? "DRAFT"],
      ["Date", cn.issue_date],
      ["Against invoice", `${cn.invoice_number} dated ${cn.invoice_date}`],
    ],
    stamp: cn.status === "void" ? { text: "VOID", color: "#b42318" } : null,
    issueDate: cn.issued_at ?? new Date(),
    number: cn.number ?? "DRAFT",
    footer: `${cn.number ?? "Draft"} · computer-generated credit note`,
    data: snapshot,
    branding: branding(data.settings),
    sections: [["Reason", `${cn.reason.replace(/_/g, " ")}${cn.reason_note ? `: ${cn.reason_note}` : ""}`]],
    signature: true,
    amountInWords: data.settings.show_amount_in_words,
  });
}

const require = createRequire(import.meta.url);
const FONT = {
  regular: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff"),
  bold: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff"),
};

export interface StatementData {
  organization: { display_name: string; legal_name: string | null; country: string; locale: string };
  customer: {
    name: string;
    legal_name: string | null;
    tax_id: string | null;
    tax_id_type: string | null;
    address: Json | null;
  };
  from: string;
  to: string;
  currency: string;
  opening_balance: string;
  closing_balance: string;
  total_debits: string;
  total_credits: string;
  outstanding_invoices: string;
  unapplied_credits: string;
  entries: {
    date: string;
    reference: string;
    description: string;
    debit: string;
    credit: string;
    balance: string;
  }[];
}

/** Customer statement: opening balance, transactions with running balance, closing balance. */
export function renderStatementPdf(
  s: StatementData,
  settings: Pick<BillingSettings, "accent_color" | "footer_text">,
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 40, bottom: 50, left: 40, right: 40 },
    bufferPages: true,
  });
  doc.registerFont("regular", FONT.regular);
  doc.registerFont("bold", FONT.bold);
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const left = 40;
  const width = doc.page.width - 80;
  const accent = settings.accent_color;
  doc
    .font("bold")
    .fontSize(15)
    .fillColor("#111111")
    .text(s.organization.legal_name ?? s.organization.display_name, left, 40);
  doc
    .font("bold")
    .fontSize(16)
    .fillColor(accent)
    .text("STATEMENT OF ACCOUNT", left, 40, { width, align: "right" });
  doc
    .font("regular")
    .fontSize(9)
    .fillColor("#555555")
    .text(`${s.from} to ${s.to} · amounts in ${s.currency}`, left, 62, { width, align: "right" });
  let y = 90;
  doc.font("bold").fontSize(9).fillColor("#555555").text("CUSTOMER", left, y);
  doc
    .font("bold")
    .fontSize(11)
    .fillColor("#111111")
    .text(s.customer.legal_name ?? s.customer.name, left, y + 12);
  doc.font("regular").fontSize(9).fillColor("#555555");
  const a = s.customer.address;
  if (a) {
    for (const l of [
      a.line1,
      a.line2,
      [
        a.city,
        (a.region_name as string | null) ??
          regionName(String(a.country ?? s.organization.country), a.region_code as string),
        a.postal_code,
      ]
        .filter(Boolean)
        .join(", "),
    ])
      if (l) doc.text(String(l));
  }
  if (s.customer.tax_id) doc.text(`Tax ID: ${s.customer.tax_id}`);
  y = doc.y + 14;
  const cols = [
    { k: "Date", w: 62, a: "left" as const },
    { k: "Reference", w: 92, a: "left" as const },
    { k: "Details", w: 170, a: "left" as const },
    { k: "Debit", w: 70, a: "right" as const },
    { k: "Credit", w: 70, a: "right" as const },
    { k: "Balance", w: width - 464, a: "right" as const },
  ];
  const head = () => {
    doc.rect(left, y, width, 18).fill("#f2f4f7");
    doc.rect(left, y, 3, 18).fill(accent);
    let x = left;
    doc.font("bold").fontSize(8).fillColor("#333333");
    for (const c of cols) {
      doc.text(c.k, x + 4, y + 5, { width: c.w - 8, align: c.a });
      x += c.w;
    }
    y += 22;
  };
  const row = (cells: string[], bold = false) => {
    doc.font(bold ? "bold" : "regular").fontSize(8.5);
    const h = Math.max(doc.heightOfString(cells[2] ?? "", { width: cols[2]!.w - 8 }), 10) + 5;
    if (y + h > doc.page.height - 70) {
      doc.addPage();
      y = 40;
      head();
    }
    let x = left;
    doc.fillColor("#111111");
    cells.forEach((cell, i) => {
      doc.text(cell, x + 4, y, { width: cols[i]!.w - 8, align: cols[i]!.a });
      x += cols[i]!.w;
    });
    y += h;
  };
  const money = (v: string) => formatAmount(v, s.currency, s.organization.locale);
  const amt = (v: string) => (new Decimal(v).isZero() ? "" : money(v));
  head();
  row([s.from, "", "Opening balance", "", "", money(s.opening_balance)], true);
  for (const e of s.entries)
    row([e.date, e.reference ?? "", e.description, amt(e.debit), amt(e.credit), money(e.balance)]);
  row(
    [s.to, "", "Closing balance", money(s.total_debits), money(s.total_credits), money(s.closing_balance)],
    true,
  );
  y += 12;
  doc.font("regular").fontSize(9).fillColor("#111111");
  doc.text(`Outstanding invoices: ${s.currency} ${money(s.outstanding_invoices)}`, left, y);
  doc.text(`Unapplied payments and credits: ${s.currency} ${money(s.unapplied_credits)}`);
  doc.font("bold").text(`Net balance due: ${s.currency} ${money(s.closing_balance)}`);
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font("regular").fontSize(7.5).fillColor("#888888");
    doc.text(settings.footer_text ?? "Computer-generated statement", left, doc.page.height - 36, {
      width: width - 60,
      lineBreak: false,
    });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, left, doc.page.height - 36, {
      width,
      align: "right",
    });
  }
  doc.end();
  return done;
}

const METHOD_LABEL: Record<string, string> = {
  bank_transfer: "Bank transfer",
  upi: "UPI",
  cash: "Cash",
  cheque: "Cheque",
  card: "Card",
  other: "Other",
};

/** Payment receipt: what was received, how, and which invoices it settled. */
export function renderReceiptPdf(r: {
  receipt: {
    number: string;
    payment_date: string;
    amount: string;
    currency: string;
    method: string;
    reference: string | null;
    gateway_provider: string | null;
    amount_refunded: string;
    unallocated: string;
    allocations: { invoice_number: string; issue_date: string; amount: string }[];
  };
  customer: { name: string; legal_name: string | null; tax_id: string | null };
  organization: { display_name: string; legal_name: string | null; locale: string };
  settings: Pick<BillingSettings, "accent_color" | "footer_text">;
}): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margins: { top: 40, bottom: 50, left: 40, right: 40 } });
  doc.registerFont("regular", FONT.regular);
  doc.registerFont("bold", FONT.bold);
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const p = r.receipt;
  const left = 40;
  const width = doc.page.width - 80;
  const accent = r.settings.accent_color;
  const money = (v: string) => `${p.currency} ${formatAmount(v, p.currency, r.organization.locale)}`;
  doc
    .font("bold")
    .fontSize(15)
    .fillColor("#111111")
    .text(r.organization.legal_name ?? r.organization.display_name, left, 40);
  doc
    .font("bold")
    .fontSize(16)
    .fillColor(accent)
    .text("PAYMENT RECEIPT", left, 40, { width, align: "right" });
  doc
    .font("regular")
    .fontSize(9)
    .fillColor("#555555")
    .text(`${p.number} · ${p.payment_date}`, left, 62, { width, align: "right" });
  let y = 96;
  doc.font("bold").fontSize(9).fillColor("#555555").text("RECEIVED FROM", left, y);
  doc
    .font("bold")
    .fontSize(11)
    .fillColor("#111111")
    .text(r.customer.legal_name ?? r.customer.name, left, y + 12);
  if (r.customer.tax_id)
    doc.font("regular").fontSize(9).fillColor("#555555").text(`Tax ID: ${r.customer.tax_id}`);
  y = doc.y + 16;
  const method =
    (METHOD_LABEL[p.method] ?? p.method) +
    (p.gateway_provider ? ` (online, ${p.gateway_provider === "razorpay" ? "Razorpay" : "Stripe"})` : "");
  const facts: [string, string][] = [
    ["Amount received", money(p.amount)],
    ["Payment date", p.payment_date],
    ["Method", method],
    ...(p.reference ? ([["Reference", p.reference]] as [string, string][]) : []),
  ];
  for (const [k, v] of facts) {
    doc.font("regular").fontSize(10).fillColor("#555555").text(k, left, y, { width: 150 });
    doc
      .font("bold")
      .fontSize(10)
      .fillColor("#111111")
      .text(v, left + 150, y, { width: width - 150 });
    y += 18;
  }
  y += 10;
  doc.rect(left, y, width, 18).fill("#f2f4f7");
  doc.rect(left, y, 3, 18).fill(accent);
  doc.font("bold").fontSize(8).fillColor("#333333");
  doc.text("Applied to invoice", left + 8, y + 5, { width: 200 });
  doc.text("Invoice date", left + 220, y + 5, { width: 120 });
  doc.text("Amount", left + 340, y + 5, { width: width - 344, align: "right" });
  y += 24;
  doc.font("regular").fontSize(9).fillColor("#111111");
  for (const a of p.allocations) {
    doc.text(a.invoice_number, left + 8, y, { width: 200 });
    doc.text(a.issue_date, left + 220, y, { width: 120 });
    doc.text(money(a.amount), left + 340, y, { width: width - 344, align: "right" });
    y += 16;
  }
  if (!p.allocations.length) {
    doc.fillColor("#555555").text("Not yet applied to an invoice", left + 8, y);
    y += 16;
  }
  y += 8;
  if (new Decimal(p.unallocated).greaterThan(0))
    doc.fillColor("#111111").text(`Held on account: ${money(p.unallocated)}`, left, y);
  if (new Decimal(p.amount_refunded).greaterThan(0))
    doc.fillColor("#111111").text(`Refunded: ${money(p.amount_refunded)}`, left);
  doc.font("regular").fontSize(7.5).fillColor("#888888");
  doc.text(r.settings.footer_text ?? "Computer-generated receipt", left, doc.page.height - 36, {
    width,
    lineBreak: false,
  });
  doc.end();
  return done;
}
