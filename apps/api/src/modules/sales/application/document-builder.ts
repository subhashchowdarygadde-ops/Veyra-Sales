import {
  GST_STATES,
  MoneyError,
  calculateDocument,
  getCurrency,
  resolveGstComponents,
  type DocumentResult,
  type SupplyType,
  type TaxComponentRate,
} from "@veyra-sales/money";
import type { Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { decimal4, loadProduct, priceFor, resolveTaxCategory } from "../../catalogue/index.js";

/**
 * Builds the content of a sales document (quotation version or sales order) from what the user
 * entered: resolves products, customer prices, tax rates in force on the issue date, supplier and
 * customer snapshots, place of supply and supply type, then runs the money engine.
 *
 * Rules: docs/finance/calculation-rules-and-gst.md (§ sales documents). Everything the document
 * shows is snapshotted, so later changes to products, rates or the customer never alter it.
 */
export type DocSupplyType = "regular" | "sez_with_payment" | "sez_lut" | "export_with_payment" | "export_lut";

export interface Discount {
  type: "percent" | "amount";
  value: string;
}

export interface LineDraft {
  product_id?: string | null;
  name?: string;
  description?: string | null;
  hsn_sac?: string | null;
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
  supply_type?: DocSupplyType;
  place_of_supply?: string | null;
  document_discount?: Discount | null;
  round_off: boolean;
}

export interface ResolvedLine {
  position: number;
  product_id: string | null;
  name: string;
  description: string | null;
  hsn_sac: string | null;
  unit: string;
  quantity: string;
  unit_price: string;
  discount: Discount | null;
  tax_category_id: string | null;
  tax_category_name: string | null;
  gst_rate: string;
  cess_rate: string;
  price_source: "manual" | "price_list" | "selling_price";
  discount_allowed: boolean;
}

export interface Party {
  name: string;
  legal_name: string | null;
  gstin: string | null;
  state_code: string | null;
  address: Record<string, string | null> | null;
}

export interface SupplierSnapshot extends Party {
  registered: boolean;
  trade_name: string | null;
}

export interface CustomerSnapshot extends Party {
  company_id: string;
  gst_treatment: string;
  country: string;
  shipping_address: Record<string, string | null> | null;
  contact: { id: string; name: string; email: string | null; phone: string | null } | null;
}

export interface BuiltDocument {
  supplier: SupplierSnapshot;
  customer: CustomerSnapshot;
  supply_type: DocSupplyType;
  place_of_supply: string;
  lines: ResolvedLine[];
  totals: DocumentResult;
}

/** e-invoice convention for a recipient outside India. [Verify] with the e-invoice schema in use. */
export const FOREIGN_COUNTRY_CODE = "96";

const ADDRESS_COLS = "line1, line2, city, state_code, postal_code, country";

async function supplierSnapshot(tx: Tx): Promise<SupplierSnapshot> {
  const { rows } = await tx.query(
    `SELECT o.legal_name, o.display_name, g.gstin, g.state_code, g.trade_name, g.legal_name AS gst_legal_name,
            g.address_line1, g.address_line2, g.city, g.postal_code
       FROM organizations o
       LEFT JOIN LATERAL (
         SELECT * FROM gst_registrations g WHERE g.status = 'active' ORDER BY g.is_default DESC, g.created_at LIMIT 1
       ) g ON TRUE
      WHERE o.id = app_current_org()`,
  );
  const o = rows[0]!;
  return {
    name: o.display_name,
    legal_name: o.gst_legal_name ?? o.legal_name,
    trade_name: o.trade_name ?? null,
    gstin: o.gstin ?? null,
    state_code: o.state_code ?? null,
    registered: Boolean(o.gstin),
    address: o.gstin
      ? {
          line1: o.address_line1,
          line2: o.address_line2,
          city: o.city,
          postal_code: o.postal_code,
          state_code: o.state_code,
          country: "IN",
        }
      : null,
  };
}

async function customerSnapshot(
  tx: Tx,
  companyId: string,
  contactId: string | null | undefined,
): Promise<CustomerSnapshot> {
  const { rows } = await tx.query(
    `SELECT c.id, c.name, c.legal_name, c.gstin, c.gst_treatment, c.state_code, c.country, c.archived_at,
            (SELECT row_to_json(a) FROM (SELECT ${ADDRESS_COLS} FROM addresses
               WHERE company_id = c.id AND kind = 'billing' ORDER BY is_default DESC, created_at LIMIT 1) a) AS billing,
            (SELECT row_to_json(a) FROM (SELECT ${ADDRESS_COLS} FROM addresses
               WHERE company_id = c.id AND kind = 'shipping' ORDER BY is_default DESC, created_at LIMIT 1) a) AS shipping
       FROM companies c WHERE c.id = $1`,
    [companyId],
  );
  const c = rows[0];
  if (!c)
    throw validation("Customer not found", [
      { field: "company_id", code: "not_found", message: "Choose a customer" },
    ]);
  if (c.archived_at)
    throw validation("Customer is archived", [
      { field: "company_id", code: "archived", message: "Restore the company first" },
    ]);
  let contact: CustomerSnapshot["contact"] = null;
  if (contactId) {
    const { rows: ct } = await tx.query(
      `SELECT id, trim(first_name || ' ' || coalesce(last_name, '')) AS name, email, phone, company_id
         FROM contacts WHERE id = $1 AND archived_at IS NULL`,
      [contactId],
    );
    if (!ct[0] || (ct[0].company_id && ct[0].company_id !== companyId))
      throw validation("Contact not found for this customer", [
        { field: "contact_id", code: "not_found", message: "Choose a contact of this customer" },
      ]);
    contact = { id: ct[0].id, name: ct[0].name, email: ct[0].email, phone: ct[0].phone };
  }
  return {
    company_id: c.id,
    name: c.name,
    legal_name: c.legal_name,
    gstin: c.gstin,
    gst_treatment: c.gst_treatment,
    state_code: c.state_code,
    country: c.country,
    address: c.billing,
    shipping_address: c.shipping,
    contact,
  };
}

function defaultSupplyType(customer: CustomerSnapshot): DocSupplyType {
  if (customer.gst_treatment === "sez") return "sez_with_payment";
  if (customer.gst_treatment === "overseas") return "export_with_payment";
  return "regular";
}

/**
 * Place of supply (state code) for B2B goods and services, simplified:
 * customer GSTIN state, then shipping address, billing address, the company's state, and finally
 * the supplier's state. Overseas customers get 96 (foreign country). Users may override it on the
 * document. [Verify] special place-of-supply rules (e.g. immovable property, events) are not derived.
 */
function placeOfSupply(customer: CustomerSnapshot, supplier: SupplierSnapshot): string | null {
  if (customer.gst_treatment === "overseas") return FOREIGN_COUNTRY_CODE;
  return (
    customer.gstin?.slice(0, 2) ??
    customer.shipping_address?.state_code ??
    customer.address?.state_code ??
    customer.state_code ??
    supplier.state_code ??
    null
  );
}

async function resolveLine(
  tx: Tx,
  draft: LineDraft,
  index: number,
  header: HeaderDraft,
): Promise<ResolvedLine> {
  const field = (f: string) => `items.${index}.${f}`;
  let product: Record<string, string | boolean | null> | null = null;
  let price: { unit_price: string; source: "price_list" | "selling_price" } | null = null;
  if (draft.product_id) {
    try {
      product = await loadProduct(tx, draft.product_id);
    } catch {
      throw validation("Product not found", [
        { field: field("product_id"), code: "not_found", message: "Choose a product" },
      ]);
    }
    if (!product!.is_active)
      throw validation(`${product!.name} is inactive`, [
        { field: field("product_id"), code: "inactive", message: "Inactive products cannot be added" },
      ]);
    if (draft.unit_price === undefined) price = await priceFor(tx, header.company_id, draft.product_id);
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
    throw validation("Enter a unit price", [
      { field: field("unit_price"), code: "required", message: "Enter a unit price" },
    ]);
  const taxCategoryId = draft.tax_category_id ?? (product?.tax_category_id as string | undefined);
  if (!taxCategoryId)
    throw validation("Choose a tax category", [
      { field: field("tax_category_id"), code: "required", message: "Choose a tax category" },
    ]);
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
    hsn_sac: draft.hsn_sac !== undefined ? draft.hsn_sac : ((product?.hsn_sac as string | null) ?? null),
    unit: draft.unit ?? (product?.unit as string | undefined) ?? "NOS",
    quantity: decimal4(draft.quantity, field("quantity"), { positive: true }),
    unit_price: decimal4(unitPrice, field("unit_price")),
    discount: draft.discount ?? null,
    tax_category_id: tax.tax_category_id,
    tax_category_name: tax.tax_category_name,
    gst_rate: tax.kind === "taxable" ? tax.gst_rate : "0",
    cess_rate: tax.kind === "taxable" ? tax.cess_rate : "0",
    price_source: draft.unit_price !== undefined ? "manual" : (price?.source ?? "manual"),
    discount_allowed: product ? Boolean(product.discount_allowed) : true,
  };
}

export async function buildDocument(
  tx: Tx,
  header: HeaderDraft,
  drafts: LineDraft[],
): Promise<BuiltDocument> {
  if (!drafts.length)
    throw validation("Add at least one line", [
      { field: "items", code: "required", message: "Add at least one product or service" },
    ]);
  const supplier = await supplierSnapshot(tx);
  const customer = await customerSnapshot(tx, header.company_id, header.contact_id);
  const supplyType = header.supply_type ?? defaultSupplyType(customer);
  if (supplyType.startsWith("sez_") && customer.gst_treatment !== "sez")
    throw validation("SEZ supply needs an SEZ customer", [
      {
        field: "supply_type",
        code: "invalid_supply_type",
        message: "Set the customer's GST treatment to SEZ",
      },
    ]);
  if (supplyType.startsWith("export_") && customer.gst_treatment !== "overseas")
    throw validation("Export supply needs an overseas customer", [
      {
        field: "supply_type",
        code: "invalid_supply_type",
        message: "Set the customer's GST treatment to overseas",
      },
    ]);
  const pos = header.place_of_supply ?? placeOfSupply(customer, supplier);
  if (!pos || !(GST_STATES[pos] || pos === FOREIGN_COUNTRY_CODE))
    throw validation("Place of supply is unknown", [
      {
        field: "place_of_supply",
        code: "required",
        message: "Add the customer's state or choose the place of supply",
      },
    ]);

  const lines: ResolvedLine[] = [];
  for (const [i, d] of drafts.entries()) lines.push(await resolveLine(tx, d, i, header));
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

  const taxesFor = (line: ResolvedLine): TaxComponentRate[] => {
    // An unregistered supplier cannot charge GST; non-taxable categories carry none.
    if (!supplier.registered || (line.gst_rate === "0" && line.cess_rate === "0")) return [];
    const place = pos === FOREIGN_COUNTRY_CODE ? supplier.state_code! : pos;
    return resolveGstComponents({
      supplierStateCode: supplier.state_code!,
      placeOfSupplyStateCode: place,
      supplyType: supplyType as SupplyType,
      gstRate: line.gst_rate,
      cessRate: line.cess_rate,
    }).components;
  };

  let totals: DocumentResult;
  try {
    totals = calculateDocument({
      currency: getCurrency("INR"),
      pricesIncludeTax: header.prices_include_tax,
      lines: lines.map((l) => ({
        quantity: l.quantity,
        unitPrice: l.unit_price,
        discount: l.discount,
        taxes: taxesFor(l),
      })),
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
  return { supplier, customer, supply_type: supplyType, place_of_supply: pos, lines, totals };
}

/** Header columns shared by quotation_versions and sales_orders. */
export function totalsColumns(doc: BuiltDocument) {
  return {
    supply_type: doc.supply_type,
    place_of_supply: doc.place_of_supply,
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
         position, product_id, name, description, hsn_sac, unit, quantity, unit_price, discount_type, discount_value,
         tax_category_id, tax_category_name, gst_rate, cess_rate, gross, line_discount, document_discount, taxable, taxes,
         tax_total, total, source_item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
      [
        newId(),
        orgId,
        ...parents,
        l.position,
        l.product_id,
        l.name,
        l.description,
        l.hsn_sac,
        l.unit,
        l.quantity,
        l.unit_price,
        l.discount?.type ?? null,
        l.discount?.value ?? null,
        l.tax_category_id,
        l.tax_category_name,
        l.gst_rate,
        l.cess_rate,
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
    `SELECT id, position, product_id, name, description, hsn_sac, unit, quantity::text, unit_price::text, discount_type,
            discount_value::text, tax_category_id, tax_category_name, gst_rate::text, cess_rate::text, gross::text,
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
    hsn_sac: it.hsn_sac,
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
