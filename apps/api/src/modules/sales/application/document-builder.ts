import { TAX_ID_TYPES, getCountryPack, regionName, type TaxIdType } from "@veyra-sales/country-packs";
import {
  GST_STATES,
  MoneyError,
  calculateDocument,
  getCurrency,
  isSupportedCurrency,
  resolveTax,
  toDecimal,
  type ConfiguredRate,
  type DocumentResult,
  type SupplyType,
  type TaxCategoryKind,
  type TaxComponentRate,
  type TaxNote,
  type TaxRegimeId,
  type VatTreatment,
} from "@veyra-sales/money";
import type { Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import {
  decimal4,
  loadProduct,
  priceFor,
  resolveSalesTaxRate,
  resolveTaxCategory,
} from "../../catalogue/index.js";

/**
 * Builds the content of a sales document (quotation version, sales order, invoice) from what the
 * user entered: resolves products, customer prices, tax rates in force on the issue date, supplier
 * and customer snapshots, currency, tax treatment and place of supply, then runs the money engine.
 *
 * Tax follows the seller organization's regime (docs/finance/calculation-rules-and-gst.md §2b):
 * India GST, VAT, US sales tax or none. Everything the document shows is snapshotted, so later
 * changes to products, rates or the customer never alter it.
 */
export type GstSupplyType = "regular" | "sez_with_payment" | "sez_lut" | "export_with_payment" | "export_lut";
/** India GST supply type, VAT treatment, US exemption, or "none" for sellers outside the tax system. */
export type TaxTreatment = GstSupplyType | VatTreatment | "exempt" | "none";
/** @deprecated name kept for callers; use TaxTreatment. */
export type DocSupplyType = TaxTreatment;

export const TREATMENTS: Record<TaxRegimeId, readonly TaxTreatment[]> = {
  in_gst: ["regular", "sez_with_payment", "sez_lut", "export_with_payment", "export_lut"],
  vat: ["standard", "zero_rated", "reverse_charge", "out_of_scope"],
  us_sales_tax: ["standard", "exempt"],
  none: ["none"],
};

export interface Discount {
  type: "percent" | "amount";
  value: string;
}

export interface LineDraft {
  product_id?: string | null;
  name?: string;
  description?: string | null;
  item_code?: string | null;
  unit?: string;
  quantity: string;
  unit_price?: string;
  discount?: Discount | null;
  tax_category_id?: string;
}

export interface HeaderDraft {
  company_id: string;
  contact_id?: string | null;
  issue_date: string;
  prices_include_tax: boolean;
  /** Document currency; defaults to the customer's billing currency, then the organization's. */
  currency?: string;
  /** Base-currency units per one document-currency unit. Required for tax documents where the
   *  seller's country states tax in its own currency (UK, UAE) and the document is in another. */
  exchange_rate?: string | null;
  tax_treatment?: TaxTreatment;
  place_of_supply_region?: string | null;
  place_of_supply_country?: string | null;
  /** US sales tax: jurisdiction rate; defaults to the organization's default rate. */
  sales_tax_rate_id?: string | null;
  document_discount?: Discount | null;
  round_off: boolean;
}

export interface ResolvedLine {
  position: number;
  product_id: string | null;
  name: string;
  description: string | null;
  item_code: string | null;
  unit: string;
  quantity: string;
  unit_price: string;
  discount: Discount | null;
  tax_category_id: string | null;
  tax_category_name: string | null;
  tax_kind: TaxCategoryKind;
  /** Configured rate components of the category on the issue date (snapshot). */
  tax_rates: ConfiguredRate[];
  price_source: "manual" | "price_list" | "selling_price";
  discount_allowed: boolean;
}

export interface SnapshotAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  region_code: string | null;
  region_name: string | null;
  postal_code: string | null;
  country: string;
}

export interface Party {
  name: string;
  legal_name: string | null;
  tax_id: string | null;
  tax_id_type: TaxIdType | null;
  tax_id_label: string | null;
  country: string;
  region_code: string | null;
  region_name: string | null;
  address: SnapshotAddress | null;
}

export interface SupplierSnapshot extends Party {
  registered: boolean;
  trade_name: string | null;
  tax_regime: TaxRegimeId;
  base_currency: string;
  locale: string;
}

export interface CustomerSnapshot extends Party {
  company_id: string;
  tax_status: "registered" | "unregistered" | "consumer";
  tax_detail: "composition" | "sez" | null;
  tax_exempt: boolean;
  other_tax_ids: { type: TaxIdType; value: string }[];
  default_currency: string | null;
  shipping_address: SnapshotAddress | null;
  contact: { id: string; name: string; email: string | null; phone: string | null } | null;
}

export interface BuiltDocument {
  supplier: SupplierSnapshot;
  customer: CustomerSnapshot;
  currency: string;
  exchange_rate: string | null;
  tax_regime: TaxRegimeId;
  tax_treatment: TaxTreatment;
  place_of_supply_region: string | null;
  place_of_supply_country: string;
  sales_tax_rate_id: string | null;
  tax_notes: TaxNote[];
  lines: ResolvedLine[];
  totals: DocumentResult;
}

/** e-invoice convention for a recipient outside India. [Verify] with the e-invoice schema in use. */
export const FOREIGN_COUNTRY_CODE = "96";

const ADDRESS_COLS = "line1, line2, city, region_code, region_name, postal_code, country";

function snapshotAddress(a: Record<string, string | null> | null): SnapshotAddress | null {
  if (!a) return null;
  const country = a.country ?? "";
  return {
    line1: a.line1 ?? null,
    line2: a.line2 ?? null,
    city: a.city ?? null,
    region_code: a.region_code ?? null,
    region_name: a.region_name ?? (country ? regionName(country, a.region_code) : null),
    postal_code: a.postal_code ?? null,
    country,
  };
}

function bad(field: string, code: string, message: string) {
  return validation(message, [{ field, code, message }]);
}

async function supplierSnapshot(tx: Tx): Promise<SupplierSnapshot> {
  const { rows } = await tx.query(
    `SELECT o.legal_name, o.display_name, o.country AS org_country, o.tax_regime, o.default_currency, o.locale,
            g.tax_id, g.tax_id_type, g.region_code, g.country, g.trade_name, g.legal_name AS reg_legal_name,
            g.address_line1, g.address_line2, g.city, g.postal_code
       FROM organizations o
       LEFT JOIN LATERAL (
         SELECT * FROM tax_registrations g WHERE g.status = 'active' ORDER BY g.is_default DESC, g.created_at LIMIT 1
       ) g ON TRUE
      WHERE o.id = app_current_org()`,
  );
  const o = rows[0]!;
  const regime = o.tax_regime as TaxRegimeId;
  const country = o.country ?? o.org_country;
  const type = (o.tax_id_type ?? null) as TaxIdType | null;
  return {
    name: o.display_name,
    legal_name: o.reg_legal_name ?? o.legal_name,
    trade_name: o.trade_name ?? null,
    tax_id: o.tax_id ?? null,
    tax_id_type: type,
    tax_id_label: type ? TAX_ID_TYPES[type].label : null,
    country,
    region_code: o.region_code ?? null,
    region_name: regionName(country, o.region_code),
    tax_regime: regime,
    // US sellers may charge sales tax under a permit not entered here; GST and VAT need a registration.
    registered: regime === "us_sales_tax" || (regime !== "none" && Boolean(o.tax_id)),
    base_currency: o.default_currency,
    locale: o.locale,
    address: o.tax_id
      ? snapshotAddress({
          line1: o.address_line1,
          line2: o.address_line2,
          city: o.city,
          postal_code: o.postal_code,
          region_code: o.region_code,
          region_name: null,
          country,
        })
      : null,
  };
}

async function customerSnapshot(
  tx: Tx,
  companyId: string,
  contactId: string | null | undefined,
): Promise<CustomerSnapshot> {
  const { rows } = await tx.query(
    `SELECT c.id, c.name, c.legal_name, c.tax_id, c.tax_id_type, c.tax_status, c.tax_detail, c.tax_exempt, c.other_tax_ids,
            c.default_currency, c.region_code, c.country, c.archived_at,
            (SELECT row_to_json(a) FROM (SELECT ${ADDRESS_COLS} FROM addresses
               WHERE company_id = c.id AND kind = 'billing' ORDER BY is_default DESC, created_at LIMIT 1) a) AS billing,
            (SELECT row_to_json(a) FROM (SELECT ${ADDRESS_COLS} FROM addresses
               WHERE company_id = c.id AND kind = 'shipping' ORDER BY is_default DESC, created_at LIMIT 1) a) AS shipping
       FROM companies c WHERE c.id = $1`,
    [companyId],
  );
  const c = rows[0];
  if (!c) throw bad("company_id", "not_found", "Choose a customer");
  if (c.archived_at) throw bad("company_id", "archived", "Restore the company first");
  let contact: CustomerSnapshot["contact"] = null;
  if (contactId) {
    const { rows: ct } = await tx.query(
      `SELECT id, trim(first_name || ' ' || coalesce(last_name, '')) AS name, email, phone, company_id
         FROM contacts WHERE id = $1 AND archived_at IS NULL`,
      [contactId],
    );
    if (!ct[0] || (ct[0].company_id && ct[0].company_id !== companyId))
      throw bad("contact_id", "not_found", "Choose a contact of this customer");
    contact = { id: ct[0].id, name: ct[0].name, email: ct[0].email, phone: ct[0].phone };
  }
  const type = (c.tax_id_type ?? null) as TaxIdType | null;
  return {
    company_id: c.id,
    name: c.name,
    legal_name: c.legal_name,
    tax_id: c.tax_id,
    tax_id_type: type,
    tax_id_label: type ? TAX_ID_TYPES[type].label : null,
    tax_status: c.tax_status,
    tax_detail: c.tax_detail,
    tax_exempt: c.tax_exempt,
    other_tax_ids: c.other_tax_ids ?? [],
    default_currency: c.default_currency,
    country: c.country,
    region_code: c.region_code,
    region_name: regionName(c.country, c.region_code),
    address: snapshotAddress(c.billing),
    shipping_address: snapshotAddress(c.shipping),
    contact,
  };
}

/** Where the supply is delivered: shipping address, then billing address, then the company. */
function destination(customer: CustomerSnapshot): { country: string; region: string | null } {
  const a = customer.shipping_address ?? customer.address;
  return a?.country
    ? { country: a.country, region: a.region_code }
    : { country: customer.country, region: customer.region_code };
}

function defaultTreatment(
  regime: TaxRegimeId,
  supplier: SupplierSnapshot,
  customer: CustomerSnapshot,
): TaxTreatment {
  const abroad = destination(customer).country !== supplier.country && customer.country !== supplier.country;
  switch (regime) {
    case "in_gst":
      if (customer.tax_detail === "sez") return "sez_with_payment";
      return customer.country !== "IN" ? "export_with_payment" : "regular";
    case "vat":
      // Exports default to zero-rated; the user chooses reverse charge or out of scope where that applies.
      return abroad ? "zero_rated" : "standard";
    case "us_sales_tax":
      return customer.tax_exempt || abroad ? "exempt" : "standard";
    case "none":
      return "none";
  }
}

/**
 * India GST place of supply (state code) for B2B goods and services, simplified:
 * customer GSTIN state, then shipping address, billing address, the company's state, and finally
 * the supplier's state. Customers outside India get 96 (foreign country). Users may override it on
 * the document. [Verify] special place-of-supply rules (e.g. immovable property, events) are not derived.
 */
function gstPlaceOfSupply(customer: CustomerSnapshot, supplier: SupplierSnapshot): string | null {
  if (customer.country !== "IN") return FOREIGN_COUNTRY_CODE;
  const inIndia = (a: SnapshotAddress | null) => (a && a.country === "IN" ? a.region_code : null);
  return (
    (customer.tax_id_type === "IN_GSTIN" ? customer.tax_id!.slice(0, 2) : null) ??
    inIndia(customer.shipping_address) ??
    inIndia(customer.address) ??
    customer.region_code ??
    supplier.region_code ??
    null
  );
}

async function resolveLine(
  tx: Tx,
  draft: LineDraft,
  index: number,
  header: HeaderDraft,
  currency: string,
): Promise<ResolvedLine> {
  const field = (f: string) => `items.${index}.${f}`;
  let product: Record<string, string | boolean | null> | null = null;
  let price: { unit_price: string; source: "price_list" | "selling_price" } | null = null;
  if (draft.product_id) {
    try {
      product = await loadProduct(tx, draft.product_id);
    } catch {
      throw bad(field("product_id"), "not_found", "Choose a product");
    }
    if (!product!.is_active)
      throw validation(`${product!.name} is inactive`, [
        { field: field("product_id"), code: "inactive", message: "Inactive products cannot be added" },
      ]);
    if (draft.unit_price === undefined)
      price = await priceFor(tx, header.company_id, draft.product_id, currency);
    if (draft.discount && !product!.discount_allowed)
      throw validation(`${product!.name} does not allow discounts`, [
        {
          field: field("discount"),
          code: "discount_not_allowed",
          message: "This product is not eligible for discounts",
        },
      ]);
  }
  const name = draft.name ?? (product?.name as string | undefined);
  if (!name)
    throw validation("Enter a description for the line", [
      { field: field("name"), code: "required", message: "Enter a name" },
    ]);
  const unitPrice = draft.unit_price ?? price?.unit_price;
  if (unitPrice === undefined)
    throw validation(
      product ? `Enter a unit price in ${currency} for ${product.name}` : "Enter a unit price",
      [
        {
          field: field("unit_price"),
          code: "required",
          message: product ? `${product.name} has no ${currency} price; enter one` : "Enter a unit price",
        },
      ],
    );
  const taxCategoryId = draft.tax_category_id ?? (product?.tax_category_id as string | undefined);
  if (!taxCategoryId) throw bad(field("tax_category_id"), "required", "Choose a tax category");
  const tax = await resolveTaxCategory(tx, taxCategoryId, header.issue_date).catch((err) => {
    if (err?.details?.[0]) err.details[0].field = field("tax_category_id");
    throw err;
  });
  if (draft.discount) {
    const v = decimal4(draft.discount.value, field("discount.value"));
    draft = { ...draft, discount: { type: draft.discount.type, value: v } };
  }
  return {
    position: index + 1,
    product_id: draft.product_id ?? null,
    name,
    description:
      draft.description !== undefined ? draft.description : ((product?.description as string | null) ?? null),
    item_code:
      draft.item_code !== undefined ? draft.item_code : ((product?.item_code as string | null) ?? null),
    unit: draft.unit ?? (product?.unit as string | undefined) ?? "NOS",
    quantity: decimal4(draft.quantity, field("quantity"), { positive: true }),
    unit_price: decimal4(unitPrice, field("unit_price")),
    discount: draft.discount ?? null,
    tax_category_id: tax.tax_category_id,
    tax_category_name: tax.tax_category_name,
    tax_kind: tax.kind,
    tax_rates: tax.rates,
    price_source: draft.unit_price !== undefined ? "manual" : (price?.source ?? "manual"),
    discount_allowed: product ? Boolean(product.discount_allowed) : true,
  };
}

export interface BuildOptions {
  /** Tax documents (invoices, credit notes) need an exchange rate where the seller's country states
   *  tax in its own currency and the document is in another. */
  taxDocument?: boolean;
}

export async function buildDocument(
  tx: Tx,
  header: HeaderDraft,
  drafts: LineDraft[],
  options: BuildOptions = {},
): Promise<BuiltDocument> {
  if (!drafts.length) throw bad("items", "required", "Add at least one product or service");
  const supplier = await supplierSnapshot(tx);
  const customer = await customerSnapshot(tx, header.company_id, header.contact_id);
  const regime = supplier.tax_regime;
  const pack = getCountryPack(supplier.country);

  // ---- currency and exchange rate
  const currency = header.currency ?? customer.default_currency ?? supplier.base_currency;
  if (!isSupportedCurrency(currency))
    throw bad("currency", "unsupported_currency", `Currency ${currency} is not supported`);
  let exchangeRate: string | null = null;
  if (currency === supplier.base_currency) {
    if (header.exchange_rate && !toDecimal(header.exchange_rate, "exchange_rate").equals(1))
      throw bad("exchange_rate", "not_applicable", "The document is in your base currency");
  } else if (header.exchange_rate) {
    const r = toDecimal(header.exchange_rate, "exchange_rate");
    if (!r.greaterThan(0) || r.decimalPlaces() > 10)
      throw bad("exchange_rate", "invalid", "Enter a positive exchange rate with at most 10 decimals");
    exchangeRate = r.toString();
  } else if (
    options.taxDocument &&
    pack.invoice.taxReportingCurrency === supplier.base_currency &&
    regime !== "none"
  ) {
    throw bad(
      "exchange_rate",
      "required",
      `Enter the ${currency} to ${supplier.base_currency} exchange rate: tax must also be stated in ${supplier.base_currency}`,
    );
  }

  // ---- tax treatment and place of supply
  const treatment = header.tax_treatment ?? defaultTreatment(regime, supplier, customer);
  if (!TREATMENTS[regime].includes(treatment))
    throw bad("tax_treatment", "invalid_supply_type", `Choose one of: ${TREATMENTS[regime].join(", ")}`);
  let posRegion: string | null;
  let posCountry: string;
  if (regime === "in_gst") {
    if (treatment.startsWith("sez_") && customer.tax_detail !== "sez")
      throw bad("tax_treatment", "invalid_supply_type", "Set the customer's GST treatment to SEZ");
    if (treatment.startsWith("export_") && customer.country === "IN")
      throw bad("tax_treatment", "invalid_supply_type", "Export supply needs a customer outside India");
    posRegion = header.place_of_supply_region ?? gstPlaceOfSupply(customer, supplier);
    if (!posRegion || !(GST_STATES[posRegion] || posRegion === FOREIGN_COUNTRY_CODE))
      throw bad(
        "place_of_supply_region",
        "required",
        "Add the customer's state or choose the place of supply",
      );
    posCountry = posRegion === FOREIGN_COUNTRY_CODE ? customer.country : "IN";
  } else {
    const dest = destination(customer);
    posCountry = header.place_of_supply_country ?? dest.country;
    posRegion = header.place_of_supply_region ?? (regime === "us_sales_tax" ? dest.region : null);
  }

  // ---- US sales tax jurisdiction
  let salesTax: Awaited<ReturnType<typeof resolveSalesTaxRate>> = null;
  if (regime === "us_sales_tax" && treatment === "standard")
    salesTax = await resolveSalesTaxRate(tx, header.sales_tax_rate_id);
  else if (header.sales_tax_rate_id)
    throw bad("sales_tax_rate_id", "not_applicable", "A sales tax rate applies to taxable US sales only");

  const lines: ResolvedLine[] = [];
  for (const [i, d] of drafts.entries()) {
    const line = await resolveLine(tx, d, i, header, currency);
    // India GST: HSN (4, 6 or 8 digits) or SAC (6 digits) on tax invoices, CGST Rule 46(g).
    if (regime === "in_gst" && line.item_code && !/^[0-9]{4,8}$/.test(line.item_code))
      throw bad(`items.${i}.item_code`, "invalid_hsn_sac", "HSN/SAC codes are 4 to 8 digits");
    lines.push(line);
  }
  if (header.document_discount) {
    const blocked = lines.find((l) => !l.discount_allowed);
    if (blocked)
      throw validation(`${blocked.name} does not allow discounts`, [
        {
          field: "document_discount",
          code: "discount_not_allowed",
          message: "Remove the document discount or the lines that are not eligible for discounts",
        },
      ]);
  }

  const notes = new Set<TaxNote>();
  const taxesFor = (line: ResolvedLine): TaxComponentRate[] => {
    if (!supplier.registered) return [];
    switch (regime) {
      case "in_gst": {
        // A 0 % GST line carries no components (unchanged from the India-only engine).
        if (line.tax_rates.every((r) => toDecimal(r.rate).isZero())) return [];
        const r = resolveTax({
          regime,
          categoryKind: line.tax_kind,
          rates: line.tax_rates,
          supplierStateCode: supplier.region_code!,
          placeOfSupplyStateCode: posRegion === FOREIGN_COUNTRY_CODE ? supplier.region_code! : posRegion!,
          supplyType: treatment as SupplyType,
        });
        r.notes.forEach((n) => notes.add(n));
        return r.components;
      }
      case "vat": {
        if (line.tax_kind !== "exempt" && line.tax_kind !== "out_of_scope" && !line.tax_rates.length)
          return [];
        const r = resolveTax({
          regime,
          categoryKind: line.tax_kind,
          rates: line.tax_rates,
          treatment: treatment as VatTreatment,
        });
        r.notes.forEach((n) => notes.add(n));
        return r.components;
      }
      case "us_sales_tax":
        return resolveTax({
          regime,
          categoryKind: line.tax_kind,
          jurisdictionRates: salesTax?.components ?? [],
          customerExempt: treatment === "exempt",
        }).components;
      case "none":
        return [];
    }
  };

  let totals: DocumentResult;
  try {
    const lineInputs = lines.map((l) => ({
      quantity: l.quantity,
      unitPrice: l.unit_price,
      discount: l.discount,
      taxes: taxesFor(l),
    }));
    totals = calculateDocument({
      currency: getCurrency(currency),
      pricesIncludeTax: header.prices_include_tax,
      lines: lineInputs,
      documentDiscount: header.document_discount ?? null,
      roundOffToWhole: header.round_off,
    });
  } catch (err) {
    if (err instanceof MoneyError) {
      const m = /^lines\[(\d+)\]\.(\w+)/.exec(err.message);
      throw validation(err.message, [
        {
          field: m ? `items.${m[1]}.${m[2] === "unitPrice" ? "unit_price" : m[2]}` : "document_discount",
          code: err.code,
          message: err.message,
        },
      ]);
    }
    throw err;
  }
  return {
    supplier,
    customer,
    currency,
    exchange_rate: exchangeRate,
    tax_regime: regime,
    tax_treatment: treatment,
    place_of_supply_region: posRegion,
    place_of_supply_country: posCountry,
    sales_tax_rate_id: salesTax?.id ?? null,
    tax_notes: [...notes],
    lines,
    totals,
  };
}

/** Header columns shared by quotation_versions and sales_orders. */
export function totalsColumns(doc: BuiltDocument) {
  return {
    currency: doc.currency,
    exchange_rate: doc.exchange_rate,
    tax_regime: doc.tax_regime,
    tax_treatment: doc.tax_treatment,
    place_of_supply_region: doc.place_of_supply_region,
    place_of_supply_country: doc.place_of_supply_country,
    sales_tax_rate_id: doc.sales_tax_rate_id,
    supplier: JSON.stringify(doc.supplier),
    customer: JSON.stringify(doc.customer),
    subtotal: doc.totals.subtotal,
    discount_total: doc.totals.discountTotal,
    taxable_total: doc.totals.taxableTotal,
    tax_totals: JSON.stringify(doc.totals.taxTotals),
    tax_total: doc.totals.taxTotal,
    round_off: doc.totals.roundOff,
    grand_total: doc.totals.grandTotal,
  };
}

export type ItemParent =
  | { quotation_version_id: string }
  | { sales_order_id: string }
  | { invoice_id: string }
  | { credit_note_id: string };

const PARENT_COLUMNS = ["quotation_version_id", "sales_order_id", "invoice_id", "credit_note_id"] as const;

function parentOf(parent: ItemParent): [(typeof PARENT_COLUMNS)[number], string] {
  for (const col of PARENT_COLUMNS) if (col in parent) return [col, (parent as Record<string, string>)[col]!];
  throw new Error("Unknown item parent");
}

export async function insertItems(
  tx: Tx,
  orgId: string,
  parent: ItemParent,
  lines: (ResolvedLine & { source_item_id?: string | null })[],
  results: DocumentResult["lines"],
) {
  const [col, parentId] = parentOf(parent);
  const parents = PARENT_COLUMNS.map((c) => (c === col ? parentId : null));
  for (const [i, l] of lines.entries()) {
    const r = results[i]!;
    await tx.query(
      `INSERT INTO document_items (id, organization_id, quotation_version_id, sales_order_id, invoice_id, credit_note_id,
         position, product_id, name, description, item_code, unit, quantity, unit_price, discount_type, discount_value,
         tax_category_id, tax_category_name, tax_rates, gross, line_discount, document_discount, taxable, taxes,
         tax_total, total, source_item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)`,
      [
        newId(),
        orgId,
        ...parents,
        l.position,
        l.product_id,
        l.name,
        l.description,
        l.item_code,
        l.unit,
        l.quantity,
        l.unit_price,
        l.discount?.type ?? null,
        l.discount?.value ?? null,
        l.tax_category_id,
        l.tax_category_name,
        JSON.stringify(l.tax_rates),
        r.gross,
        r.lineDiscount,
        r.documentDiscount,
        r.taxable,
        JSON.stringify(r.taxes),
        r.taxTotal,
        r.total,
        l.source_item_id ?? null,
      ],
    );
  }
}

/** Items of a document, in order, as stored (the snapshot). */
export async function loadItems(tx: Tx, parent: ItemParent) {
  const [col, id] = parentOf(parent);
  const { rows } = await tx.query(
    `SELECT id, position, product_id, name, description, item_code, unit, quantity::text, unit_price::text, discount_type,
            discount_value::text, tax_category_id, tax_category_name, tax_rates, gross::text,
            line_discount::text, document_discount::text, taxable::text, taxes, tax_total::text, total::text, source_item_id
       FROM document_items WHERE ${col} = $1 ORDER BY position`,
    [id],
  );
  return rows;
}

/** Re-shape stored items into drafts (used when revising or copying a document). */
export function itemsToDrafts(items: Awaited<ReturnType<typeof loadItems>>): LineDraft[] {
  return items.map((it) => ({
    product_id: it.product_id,
    name: it.name,
    description: it.description,
    item_code: it.item_code,
    unit: it.unit,
    quantity: it.quantity,
    unit_price: it.unit_price,
    discount: it.discount_type ? { type: it.discount_type, value: it.discount_value } : null,
    tax_category_id: it.tax_category_id ?? undefined,
  }));
}

export function assertFound<T>(row: T | undefined, what: string): T {
  if (!row) throw notFound(what);
  return row;
}

/** Tax and currency fields a user may set on any sales document. */
export interface TaxHeaderInput {
  currency?: string;
  exchange_rate?: string | null;
  tax_treatment?: TaxTreatment;
  place_of_supply_region?: string | null;
  place_of_supply_country?: string | null;
  sales_tax_rate_id?: string | null;
}

export const TAX_HEADER_KEYS = [
  "currency",
  "exchange_rate",
  "tax_treatment",
  "place_of_supply_region",
  "place_of_supply_country",
  "sales_tax_rate_id",
] as const;

/** Stored document columns that hold the tax header (select list for a table aliased `a`). */
export function taxHeaderColumns(a: string): string {
  return `${a}.currency, ${a}.exchange_rate::text AS exchange_rate, ${a}.tax_regime, ${a}.tax_treatment,
  ${a}.place_of_supply_region, ${a}.place_of_supply_country, ${a}.sales_tax_rate_id`;
}

/**
 * Header for rebuilding a stored document (edit, revise, copy): the stored values, with the
 * patch on top. A different customer re-derives currency, treatment and place of supply unless
 * the patch sets them.
 */
export function mergeTaxHeader(
  stored: Record<string, unknown>,
  patch: TaxHeaderInput,
  customerChanged: boolean,
): TaxHeaderInput {
  const out: TaxHeaderInput = {};
  for (const k of TAX_HEADER_KEYS) {
    const v = k in patch ? patch[k] : customerChanged ? undefined : stored[k];
    if (v !== undefined && v !== null) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** Values for the tax header columns, in TAX_HEADER_INSERT order. */
export const TAX_HEADER_INSERT =
  "currency, exchange_rate, tax_regime, tax_treatment, place_of_supply_region, place_of_supply_country, sales_tax_rate_id";
export function taxHeaderValues(doc: BuiltDocument): unknown[] {
  return [
    doc.currency,
    doc.exchange_rate,
    doc.tax_regime,
    doc.tax_treatment,
    doc.place_of_supply_region,
    doc.place_of_supply_country,
    doc.sales_tax_rate_id,
  ];
}
