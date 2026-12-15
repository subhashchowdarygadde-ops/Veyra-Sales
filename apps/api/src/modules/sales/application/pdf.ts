import { createRequire } from "node:module";
import { COUNTRIES, formatAmount, getCountryPack, regionName } from "@veyra-sales/country-packs";
import {
  Decimal,
  GST_STATES,
  amountInWords as amountInWordsFor,
  convertAmount,
  getCurrency,
} from "@veyra-sales/money";
import PDFDocument from "pdfkit";
import { FOREIGN_COUNTRY_CODE } from "./document-builder.js";

/**
 * Sales and billing PDFs, rendered from the stored snapshot (never live records), so a PDF
 * downloaded today and one downloaded next year are identical for the same document.
 * Labels follow the seller's country pack (GSTIN or TRN or VAT number, HSN/SAC, GST or VAT);
 * amounts use the document currency's precision and the seller's locale for digit grouping.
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
  version: PdfSnapshot & { version: number; valid_until: string; created_at: Date };
}

/** The stored snapshot of any sales or billing document. */
export interface PdfSnapshot {
  issue_date: string;
  prices_include_tax: boolean;
  currency: string;
  exchange_rate: string | null;
  tax_regime: string;
  tax_treatment: string;
  place_of_supply_region: string | null;
  place_of_supply_country: string | null;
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
  items: {
    position: number;
    name: string;
    description: string | null;
    item_code: string | null;
    unit: string;
    quantity: string;
    unit_price: string;
    gross: string;
    line_discount: string;
    document_discount: string;
    taxable: string;
    tax_rates: { code: string; rate: string }[];
    tax_total: string;
    total: string;
  }[];
}

/** Indian digit grouping (12,34,567.89) on a decimal string; no floats involved. */
export function formatIndian(value: string, places = 2): string {
  const d = new Decimal(value);
  const [int, frac] = d.abs().toFixed(places).split(".");
  const last3 = int!.slice(-3);
  const rest = int!.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${d.isNegative() ? "-" : ""}${rest ? `${rest},` : ""}${last3}${frac ? `.${frac}` : ""}`;
}

/** India GST wording, kept for callers of the Phase 3 API: "Rupees … Only". */
export function amountInWords(value: string): string {
  return amountInWordsFor(value, "INR", "indian");
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

export function countryName(code: string | null | undefined): string | null {
  if (!code) return null;
  return COUNTRIES.find((c) => c.code === code)?.name ?? code;
}

function addressLines(a: Json | null | undefined, homeCountry: string): string[] {
  if (!a) return [];
  const country = str(a.country) ?? homeCountry;
  // Snapshots from before the global model carry state_code (GST state) instead of region_code.
  const region = str(a.region_name) ?? regionName(country, str(a.region_code) ?? str(a.state_code));
  return [
    str(a.line1),
    str(a.line2),
    [str(a.city), region, str(a.postal_code)].filter(Boolean).join(", "),
    country !== homeCountry ? countryName(country) : null,
  ].filter((l): l is string => Boolean(l));
}

/** Notes that the tax treatment requires on the document (wording per regime). */
export function treatmentNotes(regime: string, treatment: string): string[] {
  const notes: Record<string, Record<string, string>> = {
    in_gst: {
      export_lut: "Supply meant for export under bond or letter of undertaking without payment of IGST",
      export_with_payment: "Supply meant for export on payment of IGST",
      sez_lut: "Supply to SEZ unit or developer under bond or letter of undertaking without payment of IGST",
      sez_with_payment: "Supply to SEZ unit or developer on payment of IGST",
    },
    vat: {
      reverse_charge: "Reverse charge: the customer must account for the VAT on this supply",
      zero_rated: "Zero-rated supply",
      out_of_scope: "Supply outside the scope of VAT",
    },
    us_sales_tax: { exempt: "Exempt from sales tax" },
  };
  const note = notes[regime]?.[treatment];
  return note ? [note] : [];
}

/** Place of supply as printed: the GST state for India, otherwise the country (and region). */
function placeOfSupply(v: PdfSnapshot, homeCountry: string): string | null {
  if (v.tax_regime === "none") return null;
  const region = v.place_of_supply_region;
  if (v.tax_regime === "in_gst") {
    if (region === FOREIGN_COUNTRY_CODE || (v.place_of_supply_country && v.place_of_supply_country !== "IN"))
      return `Outside India${v.place_of_supply_country && v.place_of_supply_country !== "IN" ? ` (${countryName(v.place_of_supply_country)})` : ""}`;
    return region ? `${GST_STATES[region]?.name ?? ""} (${region})` : "-";
  }
  const country = v.place_of_supply_country ?? homeCountry;
  const regionLabel = region ? regionName(country, region) : null;
  return [regionLabel, countryName(country)].filter(Boolean).join(", ");
}

/** What every sales and billing PDF shows. Values come from the stored snapshot. */
export interface PdfDocumentSpec {
  title: string;
  /** Rows under the title, e.g. ["Invoice no.", "INV/26-27/00001"]. */
  meta: [string, string][];
  stamp?: { text: string; color: string } | null;
  issueDate: Date | string;
  number: string;
  footer: string;
  data: PdfSnapshot;
  branding?: PdfBranding | null;
  /** Extra boxes after the totals (amount paid, balance due, payment instructions). */
  summary?: [string, string, boolean?][];
  sections?: [string, string | null][];
  signature?: boolean;
  showReverseCharge?: boolean;
  reverseCharge?: boolean;
  /** Print the total in words (billing setting; the country pack decides the wording). */
  amountInWords?: boolean;
}

export interface PdfBranding {
  accent_color?: string | null;
  logo_data_url?: string | null;
  footer_text?: string | null;
}

export function renderQuotationPdf(data: PdfQuotation): Promise<Buffer> {
  const { quotation: q, version: v } = data;
  const stamp =
    q.effective_status !== "sent" && q.effective_status !== "draft"
      ? {
          text: q.effective_status.toUpperCase(),
          color: q.effective_status === "accepted" ? "#1a7f37" : "#b42318",
        }
      : null;
  return renderDocumentPdf({
    title: "QUOTATION",
    meta: [
      ["Number", q.number],
      ["Version", String(v.version)],
      ["Date", v.issue_date],
      ["Valid until", v.valid_until],
    ],
    stamp,
    issueDate: v.created_at,
    number: q.number,
    footer: `${q.number} · version ${v.version} · computer-generated quotation, no signature required`,
    data: v,
    sections: [
      ["Terms and conditions", v.terms],
      ["Notes", v.notes],
    ],
  });
}

function logoImage(dataUrl: string | null | undefined): Buffer | null {
  const m = dataUrl ? /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl) : null;
  return m ? Buffer.from(m[2]!, "base64") : null;
}

export function renderDocumentPdf(spec: PdfDocumentSpec): Promise<Buffer> {
  const v = spec.data;
  const accent = spec.branding?.accent_color ?? "#111111";
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 40, bottom: 50, left: 40, right: 40 },
    bufferPages: true,
    info: {
      Title: `${spec.title} ${spec.number}`,
      Creator: "VEYRA Sales",
      CreationDate: new Date(spec.issueDate),
    },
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
  const home = str(supplier.country) ?? "IN";
  const pack = getCountryPack(home);
  const locale = str(supplier.locale) ?? pack.locale;
  const currency = v.currency;
  const minor = getCurrency(currency).minorUnits;
  const money = (value: string) => formatAmount(value, currency, locale);
  const taxIdLine = (party: Json, fallback: string | null) => {
    const id = str(party.tax_id) ?? str(party.gstin);
    if (id) return `${str(party.tax_id_label) ?? "Tax ID"}: ${id}`;
    return fallback;
  };
  const unregistered =
    v.tax_regime === "in_gst"
      ? "Not registered under GST"
      : v.tax_regime === "vat"
        ? "Not registered for VAT"
        : null;

  // ---- header
  let headerTop = 40;
  const logo = logoImage(spec.branding?.logo_data_url);
  if (logo) {
    try {
      doc.image(logo, left, 40, { fit: [120, 40] });
      headerTop = 86;
    } catch {
      // An unreadable logo must never block a financial document.
    }
  }
  doc
    .font("bold")
    .fontSize(16)
    .fillColor("#111111")
    .text(String(supplier.legal_name ?? supplier.name), left, headerTop, { width: width * 0.6 });
  doc.font("regular").fontSize(9).fillColor(gray);
  for (const l of addressLines(supplier.address as Json, home)) doc.text(l, { width: width * 0.6 });
  const supplierTaxId = taxIdLine(supplier, unregistered);
  if (supplierTaxId) doc.text(supplierTaxId, { width: width * 0.6 });
  doc.font("bold").fontSize(18).fillColor(accent).text(spec.title, left, 40, { width, align: "right" });
  doc.font("regular").fontSize(9).fillColor(gray);
  let y = 64;
  for (const [k, val] of spec.meta) {
    doc.text(`${k}: ${val}`, left, y, { width, align: "right" });
    y += 12;
  }
  if (spec.stamp) {
    doc.font("bold").fillColor(spec.stamp.color).text(spec.stamp.text, left, y, { width, align: "right" });
    y += 12;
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
  for (const l of addressLines(customer.address as Json, home)) doc.text(l, { width: width / 2 - 10 });
  const customerTaxId = taxIdLine(customer, null);
  if (customerTaxId) doc.text(customerTaxId, { width: width / 2 - 10 });
  const contact = customer.contact as Json | null;
  if (contact)
    doc.text(`Attn: ${[contact.name, contact.email, contact.phone].filter(Boolean).join(" · ")}`, {
      width: width / 2 - 10,
    });
  const leftBottom = doc.y;
  const posName = placeOfSupply(v, home);
  doc.y = y;
  if (posName) {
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
  }
  doc.font("regular").fontSize(9).fillColor(gray);
  doc.text(`Currency: ${currency}`, left + width / 2, doc.y + (posName ? 0 : 12));
  for (const note of treatmentNotes(v.tax_regime, v.tax_treatment)) doc.text(note, { width: width / 2 });
  if (v.prices_include_tax) doc.fontSize(9).fillColor(gray).text("Prices include tax");
  if (spec.showReverseCharge)
    doc
      .fontSize(9)
      .fillColor(gray)
      .text(`Tax payable on reverse charge: ${spec.reverseCharge ? "Yes" : "No"}`);
  if (customer.shipping_address) {
    doc
      .font("bold")
      .fontSize(9)
      .fillColor(gray)
      .text("SHIP TO", left + width / 2, doc.y + 6);
    doc.font("regular");
    for (const l of addressLines(customer.shipping_address as Json, home))
      doc.text(l, left + width / 2, doc.y, { width: width / 2 });
  }
  y = Math.max(leftBottom, doc.y) + 16;

  // ---- items
  // The code column shows when the country uses one (India HSN/SAC) or any line has a code.
  const showCode = Boolean(pack.itemCodeLabel) || v.items.some((it) => it.item_code);
  const showTax = v.tax_regime !== "none";
  const cols = [
    { key: "#", w: 22, align: "left" as const },
    { key: "Item", w: 175 + (showCode ? 0 : 50) + (showTax ? 0 : 36), align: "left" as const },
    ...(showCode ? [{ key: pack.itemCodeLabel ?? "Code", w: 50, align: "left" as const }] : []),
    { key: "Qty", w: 48, align: "right" as const },
    { key: "Rate", w: 62, align: "right" as const },
    { key: "Discount", w: 52, align: "right" as const },
    ...(showTax ? [{ key: pack.taxLabel, w: 36, align: "right" as const }] : []),
    { key: "Taxable", w: 70, align: "right" as const },
  ];
  const header = () => {
    doc.rect(left, y, width, 18).fill("#f2f4f7");
    doc.rect(left, y, 3, 18).fill(accent);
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
    const discount = new Decimal(it.line_discount).plus(it.document_discount);
    const rate = (it.tax_rates ?? []).reduce((sum, r) => sum.plus(r.rate), new Decimal(0));
    const cells = [
      String(it.position),
      name,
      ...(showCode ? [it.item_code ?? ""] : []),
      `${qty(it.quantity)} ${it.unit}`,
      formatAmount(
        new Decimal(it.unit_price).toDecimalPlaces(Math.max(minor, 2)).toString(),
        currency,
        locale,
      ),
      discount.isZero() ? "-" : money(discount.toFixed(minor)),
      ...(showTax ? [it.tax_rates?.length ? `${rate.toString()}%` : "-"] : []),
      money(it.taxable),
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
    const shown = strong && currency !== "INR" ? `${currency} ${money(value)}` : money(value);
    const valueRight = labelX + 250;
    doc.text(shown, labelX + 140, y, { width: 110, align: "right" });
    if (strong && currency === "INR") {
      // The rupee sign comes from the latin-ext subset; place it just left of the amount.
      const amountWidth = doc.widthOfString(shown);
      doc.font("symbols");
      const signWidth = doc.widthOfString("₹ ");
      doc.text("₹", valueRight - amountWidth - signWidth, y, { lineBreak: false });
    }
    y += strong ? 18 : 13;
  }
  // Where the seller's country states tax in its own currency (UK: total VAT in sterling,
  // HMRC VAT Notice 700 §16.3; UAE: VAT in AED, Executive Regulation Art. 59), show the tax total
  // converted at the document's exchange rate.
  const reporting = pack.invoice.taxReportingCurrency;
  if (reporting && reporting !== currency && v.exchange_rate && showTax) {
    const converted = convertAmount(v.tax_total, v.exchange_rate, getCurrency(reporting).minorUnits);
    doc
      .font("regular")
      .fontSize(8.5)
      .fillColor(gray)
      .text(
        `${pack.taxLabel} in ${reporting} at 1 ${currency} = ${new Decimal(v.exchange_rate).toString()} ${reporting}: ${reporting} ${formatAmount(converted, reporting, locale)}`,
        left,
        y + 2,
        { width },
      );
    y = doc.y + 2;
  }
  if (spec.amountInWords ?? true) {
    doc
      .font("regular")
      .fontSize(8.5)
      .fillColor(gray)
      .text(
        amountInWordsFor(v.grand_total, currency, pack.invoice.amountInWords ?? "international"),
        left,
        y + 2,
        {
          width,
        },
      );
  }
  y = doc.y + 14;

  if (spec.summary?.length) {
    for (const [label, value, strong] of spec.summary) {
      doc
        .font(strong ? "bold" : "regular")
        .fontSize(strong ? 10.5 : 9)
        .fillColor(strong ? accent : "#111111");
      doc.text(label, labelX, y, { width: 140 });
      doc.text(money(value), labelX + 140, y, { width: 110, align: "right" });
      y += strong ? 16 : 13;
    }
    y += 8;
  }

  // ---- terms, notes, payment instructions
  for (const [title, body] of spec.sections ?? []) {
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

  if (spec.signature) {
    if (y > doc.page.height - 120) {
      doc.addPage();
      y = 40;
    }
    y += 24;
    doc
      .font("regular")
      .fontSize(9)
      .fillColor("#111111")
      .text(`For ${String(supplier.legal_name ?? supplier.name)}`, left, y, { width, align: "right" });
    doc
      .fontSize(8.5)
      .fillColor(gray)
      .text("Authorised signatory", left, y + 34, { width, align: "right" });
  }

  // ---- footer on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - 36;
    doc.page.margins.bottom = 0;
    doc.font("regular").fontSize(7.5).fillColor("#888888");
    const footer = spec.branding?.footer_text ? `${spec.branding.footer_text} · ${spec.footer}` : spec.footer;
    doc.text(footer, left, fy, { width: width - 60, lineBreak: false, ellipsis: true });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, left, fy, { width, align: "right" });
  }
  doc.end();
  return done;
}
