import { createRequire } from "node:module";
import { Decimal, GST_STATES } from "@veyra-sales/money";
import PDFDocument from "pdfkit";
import { FOREIGN_COUNTRY_CODE } from "./document-builder.js";

/**
 * Quotation PDF, rendered from the stored version snapshot (never live records), so a PDF
 * downloaded today and one downloaded next year are identical for the same version.
 * Fonts: Noto Sans (SIL Open Font License) from @fontsource; the latin-ext subset carries "₹".
 */
const require = createRequire(import.meta.url);
const FONT = {
  regular: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff"),
  bold: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff"),
  symbols: require.resolve("@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff"),
};

type Json = Record<string, unknown>;

export interface PdfQuotation {
  quotation: { number: string; status: string; effective_status: string };
  version: {
    version: number;
    issue_date: string;
    valid_until: string;
    prices_include_tax: boolean;
    place_of_supply: string | null;
    supply_type: string;
    supplier: Json;
    customer: Json;
    subtotal: string;
    discount_total: string;
    taxable_total: string;
    tax_totals: { type: string; rate: string; amount: string }[];
    tax_total: string;
    round_off: string;
    grand_total: string;
    terms: string | null;
    notes: string | null;
    created_at: Date;
    items: {
      position: number;
      name: string;
      description: string | null;
      hsn_sac: string | null;
      unit: string;
      quantity: string;
      unit_price: string;
      gross: string;
      line_discount: string;
      document_discount: string;
      taxable: string;
      gst_rate: string;
      tax_total: string;
      total: string;
    }[];
  };
}

/** Indian digit grouping (12,34,567.89) on a decimal string; no floats involved. */
export function formatIndian(value: string, places = 2): string {
  const d = new Decimal(value);
  const [int, frac] = d.abs().toFixed(places).split(".");
  const last3 = int!.slice(-3);
  const rest = int!.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${d.isNegative() ? "-" : ""}${rest ? `${rest},` : ""}${last3}${frac ? `.${frac}` : ""}`;
}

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

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const tens = r < 20 ? ONES[r]! : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` ${ONES[r % 10]}` : ""}`;
  return [h ? `${ONES[h]} Hundred` : "", tens].filter(Boolean).join(" ");
}

/** "Rupees One Lakh Twenty Thousand and Fifty Paise Only" (Indian numbering: lakh, crore). */
export function amountInWords(value: string): string {
  const [rupeesStr, paiseStr] = new Decimal(value).abs().toFixed(2).split(".");
  let n = BigInt(rupeesStr!);
  const parts: string[] = [];
  const crore = n / 10000000n;
  n %= 10000000n;
  if (crore > 0n)
    parts.push(
      `${crore > 999n ? amountInWords(crore.toString()).replace(/^Rupees | Only$/g, "") : below1000(Number(crore))} Crore`,
    );
  const lakh = Number(n / 100000n);
  n %= 100000n;
  if (lakh) parts.push(`${below1000(lakh)} Lakh`);
  const thousand = Number(n / 1000n);
  n %= 1000n;
  if (thousand) parts.push(`${below1000(thousand)} Thousand`);
  if (n > 0n) parts.push(below1000(Number(n)));
  const paise = Number(paiseStr);
  const rupees = parts.length ? parts.join(" ") : "Zero";
  return `Rupees ${rupees}${paise ? ` and ${below1000(paise)} Paise` : ""} Only`;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

function addressLines(a: Json | null | undefined): string[] {
  if (!a) return [];
  const state = str(a.state_code) ? GST_STATES[a.state_code as string]?.name : null;
  return [
    str(a.line1),
    str(a.line2),
    [str(a.city), state, str(a.postal_code)].filter(Boolean).join(", "),
  ].filter((l): l is string => Boolean(l));
}

export function renderQuotationPdf(data: PdfQuotation): Promise<Buffer> {
  const { quotation: q, version: v } = data;
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 40, bottom: 50, left: 40, right: 40 },
    bufferPages: true,
    info: { Title: `Quotation ${q.number}`, Creator: "VEYRA Sales", CreationDate: new Date(v.created_at) },
  });
  doc.registerFont("regular", FONT.regular);
  doc.registerFont("bold", FONT.bold);
  doc.registerFont("symbols", FONT.symbols);
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const left = 40;
  const right = doc.page.width - 40;
  const width = right - left;
  const supplier = v.supplier;
  const customer = v.customer;
  const gray = "#555555";

  // ---- header
  doc
    .font("bold")
    .fontSize(16)
    .fillColor("#111111")
    .text(String(supplier.legal_name ?? supplier.name), left, 40, { width: width * 0.6 });
  doc.font("regular").fontSize(9).fillColor(gray);
  for (const l of addressLines(supplier.address as Json)) doc.text(l, { width: width * 0.6 });
  doc.text(supplier.gstin ? `GSTIN: ${supplier.gstin}` : "Not registered under GST", { width: width * 0.6 });
  doc.font("bold").fontSize(18).fillColor("#111111").text("QUOTATION", left, 40, { width, align: "right" });
  doc.font("regular").fontSize(9).fillColor(gray);
  const meta: [string, string][] = [
    ["Number", q.number],
    ["Version", String(v.version)],
    ["Date", v.issue_date],
    ["Valid until", v.valid_until],
  ];
  let y = 64;
  for (const [k, val] of meta) {
    doc.text(`${k}: ${val}`, left, y, { width, align: "right" });
    y += 12;
  }
  if (q.effective_status !== "sent" && q.effective_status !== "draft") {
    doc
      .font("bold")
      .fillColor(q.effective_status === "accepted" ? "#1a7f37" : "#b42318")
      .text(q.effective_status.toUpperCase(), left, y, { width, align: "right" });
  }
  y = Math.max(doc.y, y) + 18;

  // ---- parties
  doc.moveTo(left, y).lineTo(right, y).strokeColor("#dddddd").stroke();
  y += 10;
  doc.font("bold").fontSize(9).fillColor(gray).text("BILL TO", left, y);
  doc
    .font("bold")
    .fontSize(11)
    .fillColor("#111111")
    .text(String(customer.legal_name ?? customer.name), left, y + 12, { width: width / 2 - 10 });
  doc.font("regular").fontSize(9).fillColor(gray);
  for (const l of addressLines(customer.address as Json)) doc.text(l, { width: width / 2 - 10 });
  if (customer.gstin) doc.text(`GSTIN: ${customer.gstin}`, { width: width / 2 - 10 });
  const contact = customer.contact as Json | null;
  if (contact)
    doc.text(`Attn: ${[contact.name, contact.email, contact.phone].filter(Boolean).join(" · ")}`, {
      width: width / 2 - 10,
    });
  const leftBottom = doc.y;
  const pos = v.place_of_supply;
  const posName =
    pos === FOREIGN_COUNTRY_CODE ? "Outside India" : pos ? `${GST_STATES[pos]?.name ?? ""} (${pos})` : "-";
  doc
    .font("bold")
    .fontSize(9)
    .fillColor(gray)
    .text("PLACE OF SUPPLY", left + width / 2, y);
  doc
    .font("regular")
    .fontSize(10)
    .fillColor("#111111")
    .text(posName, left + width / 2, y + 12);
  if (v.supply_type !== "regular")
    doc
      .fontSize(9)
      .fillColor(gray)
      .text(`Supply type: ${v.supply_type.replace(/_/g, " ")}`);
  if (v.prices_include_tax) doc.fontSize(9).fillColor(gray).text("Prices include tax");
  if (customer.shipping_address) {
    doc
      .font("bold")
      .fontSize(9)
      .fillColor(gray)
      .text("SHIP TO", left + width / 2, doc.y + 6);
    doc.font("regular");
    for (const l of addressLines(customer.shipping_address as Json))
      doc.text(l, left + width / 2, doc.y, { width: width / 2 });
  }
  y = Math.max(leftBottom, doc.y) + 16;

  // ---- items
  const cols = [
    { key: "#", w: 22, align: "left" as const },
    { key: "Item", w: 175, align: "left" as const },
    { key: "HSN/SAC", w: 50, align: "left" as const },
    { key: "Qty", w: 48, align: "right" as const },
    { key: "Rate", w: 62, align: "right" as const },
    { key: "Discount", w: 52, align: "right" as const },
    { key: "GST", w: 36, align: "right" as const },
    { key: "Taxable", w: 70, align: "right" as const },
  ];
  const header = () => {
    doc.rect(left, y, width, 18).fill("#f2f4f7");
    let x = left;
    doc.font("bold").fontSize(8).fillColor("#333333");
    for (const c of cols) {
      doc.text(c.key, x + 3, y + 5, { width: c.w - 6, align: c.align });
      x += c.w;
    }
    y += 22;
  };
  header();
  const qty = (s: string) => new Decimal(s).toDecimalPlaces(4).toString();
  for (const it of v.items) {
    const name = it.description ? `${it.name}\n${it.description}` : it.name;
    doc.font("regular").fontSize(8.5);
    const h = Math.max(doc.heightOfString(name, { width: cols[1]!.w - 6 }), 10) + 6;
    if (y + h > doc.page.height - 160) {
      doc.addPage();
      y = 40;
      header();
    }
    const cells = [
      String(it.position),
      name,
      it.hsn_sac ?? "",
      `${qty(it.quantity)} ${it.unit}`,
      formatIndian(it.unit_price, 2),
      new Decimal(it.line_discount).plus(it.document_discount).isZero()
        ? "-"
        : formatIndian(new Decimal(it.line_discount).plus(it.document_discount).toFixed(2)),
      `${new Decimal(it.gst_rate).toString()}%`,
      formatIndian(it.taxable),
    ];
    let x = left;
    doc.fillColor("#111111");
    cells.forEach((cell, i) => {
      const c = cols[i]!;
      doc.text(cell, x + 3, y, { width: c.w - 6, align: c.align });
      x += c.w;
    });
    y += h;
    doc
      .moveTo(left, y - 3)
      .lineTo(right, y - 3)
      .strokeColor("#eeeeee")
      .stroke();
  }

  // ---- totals
  if (y > doc.page.height - 220) {
    doc.addPage();
    y = 40;
  }
  y += 6;
  const totals: [string, string, boolean?][] = [["Subtotal", v.subtotal]];
  if (!new Decimal(v.discount_total).isZero()) totals.push(["Discount", `-${v.discount_total}`]);
  totals.push(["Taxable value", v.taxable_total]);
  for (const t of v.tax_totals) totals.push([`${t.type} @ ${new Decimal(t.rate).toString()}%`, t.amount]);
  if (!new Decimal(v.round_off).isZero()) totals.push(["Round off", v.round_off]);
  totals.push(["Total", v.grand_total, true]);
  const labelX = left + width - 250;
  for (const [label, value, strong] of totals) {
    doc
      .font(strong ? "bold" : "regular")
      .fontSize(strong ? 11 : 9)
      .fillColor("#111111");
    doc.text(label, labelX, y, { width: 140 });
    const shown = formatIndian(value);
    const valueRight = labelX + 250;
    doc.text(shown, labelX + 140, y, { width: 110, align: "right" });
    if (strong) {
      // The rupee sign comes from the latin-ext subset; place it just left of the amount.
      const amountWidth = doc.widthOfString(shown);
      doc.font("symbols");
      const signWidth = doc.widthOfString("₹ ");
      doc.text("₹", valueRight - amountWidth - signWidth, y, { lineBreak: false });
    }
    y += strong ? 18 : 13;
  }
  doc
    .font("regular")
    .fontSize(8.5)
    .fillColor(gray)
    .text(amountInWords(v.grand_total), left, y + 2, { width });
  y = doc.y + 14;

  // ---- terms and notes
  for (const [title, body] of [
    ["Terms and conditions", v.terms],
    ["Notes", v.notes],
  ] as const) {
    if (!body) continue;
    if (y > doc.page.height - 120) {
      doc.addPage();
      y = 40;
    }
    doc.font("bold").fontSize(9).fillColor("#111111").text(title, left, y);
    doc
      .font("regular")
      .fontSize(8.5)
      .fillColor(gray)
      .text(body, left, doc.y + 2, { width });
    y = doc.y + 12;
  }

  // ---- footer on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - 36;
    doc.page.margins.bottom = 0;
    doc.font("regular").fontSize(7.5).fillColor("#888888");
    doc.text(
      `${q.number} · version ${v.version} · computer-generated quotation, no signature required`,
      left,
      fy,
      { width: width - 60 },
    );
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, left, fy, { width, align: "right" });
  }
  doc.end();
  return done;
}
