import { createRequire } from "node:module";
import { Decimal, GST_STATES } from "@veyra-sales/money";
import PDFDocument from "pdfkit";
import { formatIndian, renderDocumentPdf, type PdfSnapshot } from "../../sales/index.js";
import type { BillingSettings } from "./billing-common.js";

/**
 * Billing PDFs. Invoices carry the CGST Rule 46 particulars [Verify with a CA]: supplier name,
 * address and GSTIN; a unique serial number; date; recipient name, address and GSTIN; HSN/SAC;
 * description; quantity and unit; value; taxable value after discount; rate and amount of each tax;
 * place of supply with state; whether tax is payable on reverse charge; and a signature line.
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
      supplier: { registered?: boolean };
    };
  const registered = inv.supplier.registered !== false;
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
    title: registered ? "TAX INVOICE" : "INVOICE",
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
    showReverseCharge: registered,
    reverseCharge: inv.reverse_charge,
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
    supply_type: string;
    place_of_supply: string | null;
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
    place_of_supply: cn.place_of_supply,
    supply_type: cn.supply_type,
    supplier: cn.supplier,
    customer: cn.customer,
    subtotal: cn.taxable_total,
    discount_total: "0.00",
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
  });
}

const require = createRequire(import.meta.url);
const FONT = {
  regular: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff"),
  bold: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff"),
};

export interface StatementData {
  organization: { display_name: string; legal_name: string | null };
  customer: { name: string; legal_name: string | null; gstin: string | null; address: Json | null };
  from: string;
  to: string;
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
export function renderStatementPdf(s: StatementData, settings: BillingSettings): Promise<Buffer> {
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
    .text(`${s.from} to ${s.to}`, left, 62, { width, align: "right" });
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
      [a.city, a.state_code ? GST_STATES[a.state_code as string]?.name : null, a.postal_code]
        .filter(Boolean)
        .join(", "),
    ])
      if (l) doc.text(String(l));
  }
  if (s.customer.gstin) doc.text(`GSTIN: ${s.customer.gstin}`);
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
  const amt = (v: string) => (new Decimal(v).isZero() ? "" : formatIndian(v));
  head();
  row([s.from, "", "Opening balance", "", "", formatIndian(s.opening_balance)], true);
  for (const e of s.entries)
    row([e.date, e.reference ?? "", e.description, amt(e.debit), amt(e.credit), formatIndian(e.balance)]);
  row(
    [
      s.to,
      "",
      "Closing balance",
      formatIndian(s.total_debits),
      formatIndian(s.total_credits),
      formatIndian(s.closing_balance),
    ],
    true,
  );
  y += 12;
  doc.font("regular").fontSize(9).fillColor("#111111");
  doc.text(`Outstanding invoices: INR ${formatIndian(s.outstanding_invoices)}`, left, y);
  doc.text(`Unapplied payments and credits: INR ${formatIndian(s.unapplied_credits)}`);
  doc.font("bold").text(`Net balance due: INR ${formatIndian(s.closing_balance)}`);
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
